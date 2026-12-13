import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {mkdtemp,writeFile,readFile,rm,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {observeBundle} from '../build/source-bundle.js';
import {preparePcbCenters} from '../build/source-pcb-centers.js';
import {validatePcbCenterResult} from '../build/pcb-center-result.js';
import {planRelativePlacement} from '../build/pcb-relative.js';
import {inspectBoardObstacles} from '../build/pcb-obstacles.js';
import {planRoutes} from '../build/pcb-route-plan.js';
import {applyPcbNetMapping,observeTargetPcbNets,parsePcbNetMapping} from '../build/pcb-net-mapping.js';
const row=(type,id,data)=>JSON.stringify({type,...(id?{id,ticket:1}:{})})+'||'+JSON.stringify(data)+'|\n';
const head=(type,id)=>row('DOCHEAD',null,{docType:type,uuid:id,client:'fixture'});
const profile={schema_version:1,convention:'top-origin-plus-ccw-local',evidence:'synthetic test convention, not a host measurement'};
function project({component={},pad={},canvas={originX:0,originY:0},extra='',baseCopper=true}={}){
 const defaultCopper=baseCopper
  ? row('LINE','l',{netName:'GND',startX:96.5434,startY:197.8766,endX:90,endY:197.8766,layerId:1,width:1})+
    row('POUR','pour',{netName:'GND',layerId:1,path:[[0,0,'L',100,100]]})
  : '';
 return observeBundle('source.epru',Buffer.from(
  head('BOARD','b')+row('META','m',{title:'Board'})+
  head('FOOTPRINT','f')+row('CANVAS','canvas',canvas)+
  row('PAD','p',{num:'01',centerX:2.1234,centerY:-3.4567,layerId:1,...pad})+
  head('PCB','pcb')+row('META','m',{title:'Board',board:'b',parent:''})+
  row('COMPONENT','a',{x:100.0001,y:200,angle:-90,layerId:1,...component})+
  row('ATTR','fp',{parentId:'a',key:'Footprint',value:'f'})+
  row('PAD_NET',JSON.stringify(['PAD_NET','a','01','p']),{padNet:'GND'})+
  defaultCopper+extra));
}
test('PCB center transport preserves exact decimal integers and explicit profile without mutating observations',()=>{
 const p=project(),before=JSON.stringify(p),r=preparePcbCenters(p,'pcb',['a'],profile);
 assert.equal(JSON.stringify(p),before);assert.equal(r.request.unit,'pcb-mil-1e-4');
 assert.deepEqual(r.request.pads,[{id:'["a","p"]',net:'GND',origin:[1000001,2000000],local:[21234,-34567],rotation:270,mirror_x:false,layer:1}]);
 assert.equal(r.request.endpoints.length,2);assert.equal(r.summary.supported_pad_centers,1);
 assert.ok(r.module.net_context[0].atoms.some(a=>a.atom.type==='POUR'));
 assert.equal(r.assessment.coordinate_convention,'caller-candidate-not-host-verified');
 r.profile.evidence='changed';assert.notEqual(profile.evidence,'changed');
});
test('sub-grid/invalid coordinates never round into apparent hits',()=>{
 for(const x of [1.00001,0.30000000000000004,100001,null,'2']){
  const r=preparePcbCenters(project({pad:{centerX:x}}),'pcb',['a'],profile);
  assert.equal(r.request.pads.length,0);assert.ok(r.unsupported.some(x=>x.issues.includes('unsupported-local-coordinate')));
 }
 assert.equal(preparePcbCenters(project({pad:{centerX:1e-4}}),'pcb',['a'],profile).request.pads[0].local[0],1);
});
test('bottom, non-cardinal, unknown instance override and uncertain origins remain unsupported',()=>{
 for(const options of [{component:{layerId:2}},{component:{angle:45}},{component:{mirror:false}},
  {component:{pinSwap:true}},{component:{pinSwapInfo:{p:'q'}}},{canvas:{originX:1,originY:0}},
  {pad:{layerId:12}},{extra:row('ATTR','override',{parentId:'a-p',key:'x',value:10})}]){
  const r=preparePcbCenters(project(options),'pcb',['a'],profile);
  assert.equal(r.request.pads.length,0);assert.ok(r.unsupported.length>0);
 }
});
test('profile requires explicit bounded supported convention and explanatory evidence',()=>{
 for(const p of [null,{}, {...profile,evidence:''},{...profile,convention:'bottom-auto'}, {...profile,extra:true}])
  assert.throws(()=>preparePcbCenters(project(),'pcb',['a'],p),/convention/);
});
test('actual C++ consumes source transport and reports exact center evidence without shape or electrical claims',()=>{
 const r=preparePcbCenters(project(),'pcb',['a'],profile);
 const exe=fileURLToPath(new URL('../../../.runtime/pcb-transform-kernel/build/eda_pcb_transform_cli.exe',import.meta.url));
 const run=spawnSync(exe,[],{input:JSON.stringify(r.request),encoding:'utf8',timeout:15000,windowsHide:true});
 assert.equal(run.status,0,run.stderr);const result=JSON.parse(run.stdout);
 assert.deepEqual(result.rows[0].point,[965434,1978766]);
 assert.equal(result.rows[0].same_net_exact[0].endpoint_id,'["l",0]');
 assert.equal(result.electrical_connectivity,'not-verified');assert.equal(result.pad_shape,'not-transformed');
 assert.equal(validatePcbCenterResult(result,r.request).hits,1);
 for(const edit of [o=>o.rows.pop(),o=>o.rows[0].id='wrong',o=>o.rows[0].same_net_exact=[],
  o=>o.rows[0].same_net_exact.push(o.rows[0].same_net_exact[0]),o=>o.rows[0].same_net_exact[0].distance_squared=1,
  o=>o.rows[0].same_net_exact[0].endpoint_id='absent',o=>o.electrical_connectivity='verified']){
  const bad=structuredClone(result);edit(bad);assert.throws(()=>validatePcbCenterResult(bad,r.request));
 }
});

test('relative placement rotates around the chosen instance and checks every center',()=>{
 const kernel=fileURLToPath(new URL('../../../.runtime/pcb-transform-kernel/build/eda_pcb_transform_cli.exe',import.meta.url));
 const run=request=>JSON.parse(spawnSync(kernel,[],{input:JSON.stringify(request),encoding:'utf8',windowsHide:true}).stdout);
 const prepare=(component={},x=110.0001,pad={})=>preparePcbCenters(project({pad,component:{locked:false,...component},extra:
  row('COMPONENT','b',{x,y:200,angle:-90,layerId:1,locked:false})+
  row('ATTR','fp2',{parentId:'b',key:'Footprint',value:'f'})+
  row('PAD_NET',JSON.stringify(['PAD_NET','b','01','p']),{padNet:'GND'})}),'pcb',['a','b'],profile);
 const target={anchor:'b',origin:[0,0],turn:90,bounds:[-200000,-200000,200000,200000]};
 const prep=prepare(),r=planRelativePlacement(prep,target,run);
 assert.deepEqual(r.placements.map(p=>p.target_origin),[[0,-100000],[0,0]]);
 assert.deepEqual(r.pads.map(p=>p.target_center),[[21234,-134567],[21234,-34567]]);
 assert.equal(r.routing,'not-transferred');
 const pad={padAngle:90,hole:null,specialPad:[],padType:'NORMAL',relativeAngle:90,padOffsetX:17,
  defaultPad:{padType:'RECT',width:8,height:2,radius:0}};
 const copper=prepare({},110.0001,pad);
 assert.equal(planRelativePlacement(copper,{...target,gap:20000},run).clearance.state,'no-observed-conflicts');
 const conflict=planRelativePlacement(copper,{...target,gap:20001},run).clearance;
 assert.equal(conflict.pairs[0].scope,'between-instances');assert.equal(conflict.pairs[0].reason,'below-gap');
 assert.deepEqual(planRelativePlacement(copper,{...target,gap:0,bounds:[-200000,-140000,200000,200000]},run).clearance.outside,['["a","p"]']);
 for(const edit of [{hole:{}},{specialPad:[{}]},{padAngle:30},{defaultPad:{...pad.defaultPad,radius:2}}])
  assert.throws(()=>planRelativePlacement(prepare({},110.0001,{...pad,...edit}),{...target,gap:0},run),/Unsupported PCB copper/);
 assert.throws(()=>planRelativePlacement(copper,{...target,gap:-1},run),/Invalid PCB target/);
 assert.throws(()=>planRelativePlacement(prepare({locked:true}),target,run),/Locked/);
 assert.throws(()=>planRelativePlacement(prepare({},100.0001),target,run),/Coincident/);
 assert.throws(()=>planRelativePlacement(prep,{...target,bounds:[-200000,-100000,200000,200000]},run),/outside/);
 assert.throws(()=>planRelativePlacement(prep,{...target,anchor:'missing'},run),/Anchor/);
 for(const edit of [{turn:45},{origin:[0,0.5]},{bounds:[0,0,0,1]},{unknown:true}])
  assert.throws(()=>planRelativePlacement(prep,{...target,...edit},run),/Invalid PCB target/);
});

test('route planner only migrates a closed two-terminal top-layer line chain',()=>{
 const kernel=fileURLToPath(new URL('../../../.runtime/pcb-transform-kernel/build/eda_pcb_transform_cli.exe',import.meta.url));
 const run=request=>JSON.parse(spawnSync(kernel,[],{input:JSON.stringify(request),encoding:'utf8',windowsHide:true}).stdout);
 const extra=row('COMPONENT','b',{x:110,y:200,angle:0,layerId:1,locked:false})+
  row('ATTR','fp2',{parentId:'b',key:'Footprint',value:'f'})+
  row('PAD_NET',JSON.stringify(['PAD_NET','b','01','p']),{padNet:'GND'})+
  row('LINE','route',{netName:'GND',startX:96.5434,startY:197.8766,endX:112.1234,endY:196.5433,layerId:1,width:1,locked:false});
 const routePad={padAngle:0,hole:null,specialPad:[],padType:'NORMAL',relativeAngle:0,padOffsetX:0,
  defaultPad:{padType:'OVAL',width:2,height:2}};
 const source=project({component:{locked:false},pad:routePad,baseCopper:false,extra});
 const prep=preparePcbCenters(source,'pcb',['a','b'],profile);
 const target={anchor:'b',origin:[0,0],turn:90,bounds:[-2000000,-2000000,2000000,2000000],gap:1000};
 const placement=planRelativePlacement(prep,target,run),result=run(prep.request),routes=planRoutes(prep,placement,result,run);
 const net=routes.nets.find(n=>n.name==='GND');
 assert.equal(net.reason,null);assert.equal(net.segments.length,1);assert.equal(net.segments[0].width,10000);
 assert.deepEqual(net.segments[0].target.start,[21234,-134566]);assert.deepEqual(net.segments[0].target.end,[34567,21234]);
 assert.equal(routes.host_write,'not-run');assert.equal(routes.target_net_mapping,'not-assigned');
 const blockedSource=project({component:{locked:false},pad:routePad,baseCopper:false,extra:
  extra+row('COMPONENT','c',{x:120,y:200,angle:0,layerId:1,locked:false})+
  row('ATTR','fp3',{parentId:'c',key:'Footprint',value:'f'})+
  row('PAD_NET',JSON.stringify(['PAD_NET','c','01','p']),{padNet:'GND'})});
 const blockedPrep=preparePcbCenters(blockedSource,'pcb',['a','b'],profile);
 const blockedPlacement=planRelativePlacement(blockedPrep,target,run);
 const blocked=planRoutes(blockedPrep,blockedPlacement,run(blockedPrep.request),run);
 assert.equal(blocked.nets.find(n=>n.name==='GND')?.reason,'external-pads');
 const blockedMapping=applyPcbNetMapping(blocked,[]);
 assert.equal(blockedMapping.target_net_mapping,'incomplete');
 assert.equal(blockedMapping.net_mapping.reason,'no-route-candidates');
});

test('PCB net mapping is explicit, unique and incomplete until every candidate is covered',()=>{
 const plan={schema_version:1,unit:'pcb-mil-1e-4',nets:[
  {name:'GND',reason:null,segments:[],regenerate:[]},
  {name:'VCC',reason:'external-pads',segments:[],regenerate:[]}
 ],target_net_mapping:'not-assigned',clearance:'not-checked',host_write:'not-run',connectivity:'not-verified'};
 assert.deepEqual(applyPcbNetMapping(plan,null).net_mapping,{state:'not-provided',mappings:[]});
 const mapping=parsePcbNetMapping({schema_version:1,mappings:[{source:'GND',target:'GND_OUT',basis:'human-reviewed target net identity'}]});
 assert.equal(applyPcbNetMapping(plan,mapping).target_net_mapping,'incomplete');
 assert.equal(applyPcbNetMapping(plan,mapping).net_mapping.reason,'target-board-not-observed');
 const target=[{pcb_uuid:'target-pcb',path:'pcb/Target.epcb2',source_sha256:'a'.repeat(64),line:7,id:'["NET","GND_OUT"]',name:'GND_OUT'}];
 const accepted=applyPcbNetMapping(plan,mapping,target);
 assert.equal(accepted.target_net_mapping,'candidate');
 assert.equal(accepted.net_mapping.mappings[0].target_net_evidence.line,7);
 assert.match(accepted.net_mapping.claim,/connectivity.*not verified/);
 assert.equal(applyPcbNetMapping(plan,mapping,[]).net_mapping.unresolved[0].reason,'target-net-not-declared');
 assert.equal(applyPcbNetMapping(plan,mapping,[...target,{...target[0],line:8}]).net_mapping.unresolved[0].reason,'ambiguous-target-net-declaration');
 assert.equal(applyPcbNetMapping(plan,[]).target_net_mapping,'incomplete');
 assert.equal(applyPcbNetMapping(plan,[]).net_mapping.state,'incomplete');
 const noCandidates={...plan,nets:[{name:'GND',reason:'external-pads',segments:[],regenerate:[]}]};
 const rejectedEmpty=applyPcbNetMapping(noCandidates,[]);
 assert.equal(rejectedEmpty.target_net_mapping,'incomplete');
 assert.equal(rejectedEmpty.net_mapping.state,'incomplete');
 assert.equal(rejectedEmpty.net_mapping.reason,'no-route-candidates');
 assert.deepEqual(rejectedEmpty.net_mapping.extra,[]);
 const rejectedWithExtra=applyPcbNetMapping(noCandidates,[{source:'VCC',target:'VCC_OUT',basis:'explicit'}]);
 assert.equal(rejectedWithExtra.target_net_mapping,'incomplete');
 assert.deepEqual(rejectedWithExtra.net_mapping.extra,['VCC']);
 assert.equal(rejectedWithExtra.net_mapping.reason,'no-route-candidates');
 const emptyPlan=applyPcbNetMapping({...plan,nets:[]},[]);
 assert.equal(emptyPlan.target_net_mapping,'incomplete');
 assert.equal(emptyPlan.net_mapping.reason,'no-route-candidates');
 assert.throws(()=>parsePcbNetMapping({schema_version:1,mappings:[{source:'GND',target:'A',basis:'x'},{source:'GND',target:'B',basis:'x'}]}),/Ambiguous/);
 assert.throws(()=>parsePcbNetMapping({schema_version:1,mappings:[{source:'GND',target:'',basis:'x'}]}),/text/);
});

test('target PCB network inventory trusts only exact active NET declarations on the bound PCB',()=>{
 const mk=(uuid='target-pcb',extra='')=>observeBundle('target.epru',Buffer.from(
  head('BOARD','b')+row('META','bm',{title:'Board'})+head('PCB',uuid)+row('META','m',{title:'Target',board:'b',parent:'',netName:'META_NET'})+
  row('NET',JSON.stringify(['NET','GND_OUT']),{retLine:true})+
  row('LINE','l',{netName:'LINE_NET'})+row('VIA','v',{netName:'VIA_NET'})+
  row('COMPONENT','c',{x:0,y:0,angle:0,layerId:1})+
  row('PAD_NET',JSON.stringify(['PAD_NET','c','1','p']),{padNet:'PAD_NET_ONLY'})+extra));
 const nets=observeTargetPcbNets(mk(),'target-pcb');
 assert.deepEqual(nets.map(n=>n.name),['GND_OUT']);
 assert.deepEqual(Object.keys(nets[0]).sort(),['id','line','name','path','pcb_uuid','source_sha256'].sort());
 for(const name of ['META_NET','LINE_NET','VIA_NET','PAD_NET_ONLY'])
  assert.equal(applyPcbNetMapping({nets:[{name:'GND',reason:null,segments:[],regenerate:[]}]},
   [{source:'GND',target:name,basis:'explicit'}],nets).net_mapping.state,'incomplete');
 const deleted=observeTargetPcbNets(mk('target-pcb',JSON.stringify({type:'NET',id:'["NET","DELETED"]',ticket:1})+'|||\n'),'target-pcb');
 assert.deepEqual(deleted.map(n=>n.name),['GND_OUT']);
 assert.throws(()=>observeTargetPcbNets(mk('target-pcb',row('NET','malformed',{})),'target-pcb'),/identity/);
 assert.throws(()=>observeTargetPcbNets(mk('other'),'target-pcb'),/binding/);
});

test('moving excludes only selected instances; copying preserves colliding IDs and locked obstacles',()=>{
 const kernel=fileURLToPath(new URL('../../../.runtime/pcb-transform-kernel/build/eda_pcb_transform_cli.exe',import.meta.url));
 const run=r=>JSON.parse(spawnSync(kernel,[],{input:JSON.stringify(r),encoding:'utf8',windowsHide:true}).stdout);
 const pad={padAngle:0,hole:null,specialPad:[],padType:'NORMAL',defaultPad:{padType:'OVAL',width:4,height:2}};
 const board=project({pad,component:{locked:false},extra:row('COMPONENT','b',{x:120,y:200,angle:-90,layerId:1,locked:true})+
  row('ATTR','fp2',{parentId:'b',key:'Footprint',value:'f'})});
 const prep=preparePcbCenters(board,'pcb',['a'],profile);
 const plan=x=>planRelativePlacement(prep,{anchor:'a',origin:[x,2000000],turn:0,bounds:[0,0,3000000,3000000],gap:1000},run);
 const original=plan(1000001),move=inspectBoardObstacles(board,'pcb','move',prep,original,run);
 assert.equal(move.state,'incomplete');assert.equal(move.inventory.length,1);assert.equal(move.inventory[0].locked,true);
 assert.equal(move.outline.outside,null);assert.equal(move.pours.definitions[0].status,'missing');
 assert.equal(move.traces.hits[0].relation,'same-name');assert.equal(move.conflicts.length,0);
 assert.equal(inspectBoardObstacles(board,'pcb','copy',prep,original,run).traces.hits[0].relation,'unmapped-copy');
 const line={netName:'VCC',layerId:1,startX:86.5434,startY:187.8766,endX:106.5434,endY:207.8766,width:1,locked:true};
 const target=project({pad,component:{locked:false},extra:row('LINE','diag',line)+row('LINE','bottom',{...line,layerId:2})+
  row('LINE','bad',{...line,width:0})+row('LINE','missing',{...line,width:undefined})});
 const moved=inspectBoardObstacles(target,'pcb','move',preparePcbCenters(target,'pcb',['a'],profile),original,run);
 assert.equal(moved.state,'conflicts');assert.equal(moved.coverage,'partial');
 assert.equal(moved.traces.excluded[0].id,'bottom');assert.deepEqual(moved.traces.missing.map(x=>x.id),['bad','missing']);
 assert.ok(moved.traces.hits.some(h=>h.line_id==='diag'&&h.locked&&h.relation==='different-name'&&h.reason==='contact'));
 assert.equal(inspectBoardObstacles(board,'pcb','move',prep,plan(1200000),run).conflicts[0].fixed_pad,'["fixed","b","p"]');
 const copy=inspectBoardObstacles(board,'pcb','copy',prep,original,run);
 assert.equal(copy.conflicts[0].fixed_pad,'["fixed","a","p"]');
 const other=project({pad:{...pad,hole:{}}});
 assert.throws(()=>inspectBoardObstacles(other,'pcb','move',prep,original,run),/same source/);
 const partial=inspectBoardObstacles(other,'pcb','copy',prep,original,run);
 assert.equal(partial.state,'incomplete');assert.equal(partial.missing.length,1);
});

test('normal vias obstruct even same-net pads; unsupported spans and invalid drills stay visible',()=>{
 const kernel=fileURLToPath(new URL('../../../.runtime/pcb-transform-kernel/build/eda_pcb_transform_cli.exe',import.meta.url));
 const run=r=>JSON.parse(spawnSync(kernel,[],{input:JSON.stringify(r),encoding:'utf8',windowsHide:true}).stdout);
 const pad={padAngle:0,hole:null,specialPad:[],padType:'NORMAL',defaultPad:{padType:'ELLIPSE',width:2,height:2}};
 const via={viaType:'NORMAL',ruleName:'',centerX:96.5434,centerY:197.8766,holeDiameter:3,viaDiameter:4,netName:'GND',locked:true};
 const check=extra=>{
  const board=project({pad,component:{locked:false},extra});
  const prep=preparePcbCenters(board,'pcb',['a'],profile);
  const at=planRelativePlacement(prep,{anchor:'a',origin:[1000001,2000000],turn:0,bounds:[0,0,3000000,3000000],gap:1000},run);
  return inspectBoardObstacles(board,'pcb','move',prep,at,run);
 };
 const result=check(row('VIA','center',via)+row('VIA','near',{...via,centerX:99.6433})+row('VIA','exact',{...via,centerX:99.6434}));
 assert.equal(result.state,'conflicts');assert.equal(result.conflicts.length,0);
 assert.deepEqual(result.vias.hits.map(h=>[h.via_id,h.reason,h.locked,h.target_net]),[['center','contact',true,'GND'],['near','below-gap',true,'GND']]);
 const partial=check(row('VIA','blind',{...via,viaType:'BLIND'})+row('VIA','rule',{...via,ruleName:'custom'})+
  row('VIA','bad',{...via,holeDiameter:4})+row('VIA','absent',{...via,holeDiameter:undefined}));
 assert.equal(partial.state,'incomplete');assert.equal(partial.vias.shapes.length,0);
 assert.deepEqual(partial.vias.missing.map(v=>v.id),['blind','rule','bad','absent']);
});

test('board outline checks pad edges independently of placement bounds and tracks pour cache gaps',()=>{
 const kernel=fileURLToPath(new URL('../../../.runtime/pcb-transform-kernel/build/eda_pcb_transform_cli.exe',import.meta.url));
 const run=r=>JSON.parse(spawnSync(kernel,[],{input:JSON.stringify(r),encoding:'utf8',windowsHide:true}).stdout);
 const pad={padAngle:0,hole:null,specialPad:[],padType:'NORMAL',defaultPad:{padType:'ELLIPSE',width:2,height:2}};
 const check=(left,extra='')=>{
  const board=project({pad,component:{locked:false},extra:row('LAYER','layer',{layerId:11,layerType:'OUTLINE',use:true})+
   row('POLY','outline',{layerId:11,polyType:'BOARD_OUTLINE',path:['R',left,210,50,20,0,0]})+extra});
  const prep=preparePcbCenters(board,'pcb',['a'],profile);
  const at=planRelativePlacement(prep,{anchor:'a',origin:[1000001,2000000],turn:0,bounds:[0,0,3000000,3000000],gap:1000},run);
  return inspectBoardObstacles(board,'pcb','move',prep,at,run);
 };
 const ok=check(95.5434,row('POURED','["POURED","pour"]',{pourFill:[{fill:true,path:[[0,0,'L',1,0,1,1,0,0]]}]})+
  row('POURED','["POURED","absent"]',{pourFill:[]}));
 assert.deepEqual(ok.outline.bounds,[955434,1900000,1455434,2100000]);assert.deepEqual(ok.outline.outside,[]);
 assert.equal(ok.pours.definitions[0].status,'present');assert.equal(ok.pours.issues[0].issue,'invalid-or-orphan-result');
 assert.equal(ok.state,'incomplete');
 assert.equal(ok.pours.boxes.length,0);
 const review=check(95,row('POUR','near',{layerId:1,path:[[96,197,'L',97.0001,197,97,198,96,197]]}));
 assert.equal(review.pours.candidates.length,1);assert.equal(review.pours.boxes[0].size[0],10002);
 assert.equal(review.pours.definitions[1].status,'missing');assert.equal(review.state,'incomplete');
 const outside=check(95.5435);assert.equal(outside.state,'conflicts');assert.deepEqual(outside.outline.outside,['["a","p"]']);
 const multiple=check(96,row('POLY','cutout',{layerId:11,polyType:'BOARD_OUTLINE',path:['CIRCLE',97,198,1]}));
 assert.equal(multiple.outline.bounds,null);assert.equal(multiple.state,'incomplete');
});

test('center CLI protects inputs and refuses duplicate profile keys and existing report',async()=>{
 const dir=await mkdtemp(fileURLToPath(new URL('../../../.runtime/pcb-centers-test-',import.meta.url)));
 try{
  await mkdir(join(dir,'input'));
  // Use original parsed atoms to reconstruct the deliberately partial fixture input.
  const p=project();const bytes=p.observation.documents.map(d=>head(d.doc_type,d.uuid)+d.atoms.map(a=>row(a.type,a.id,a.data)).join('')).join('');
  const input=join(dir,'input','source.epru'),profilePath=join(dir,'profile.json'),output=join(dir,'report.json');
  await writeFile(input,bytes);await writeFile(profilePath,JSON.stringify(profile));
  const kernel=fileURLToPath(new URL('../../../.runtime/pcb-transform-kernel/build/eda_pcb_transform_cli.exe',import.meta.url));
  const args=['build/source-pcb-centers-cli.js','--input',input,'--pcb','pcb','--components','["a"]','--profile',profilePath,'--kernel',kernel,'--output',output];
  const call=()=>spawnSync(process.execPath,args,{encoding:'utf8',timeout:15000,windowsHide:true});
  const first=call();assert.equal(first.status,0,first.stderr);const original=await readFile(output);
  assert.equal(JSON.parse(original).validation.hits,1);assert.notEqual(call().status,0);
  assert.deepEqual(await readFile(output),original);
  const missingTargetArgs=[...args,'--net-map',join(dir,'mapping.json')];
  const missingTarget=spawnSync(process.execPath,missingTargetArgs,{encoding:'utf8',timeout:15000,windowsHide:true});
  assert.notEqual(missingTarget.status,0);assert.match(missingTarget.stderr,/Invalid PCB input or obstacle mode/);
  args[12]=join(dir,'bad.json');
  await writeFile(profilePath,'{"schema_version":1,"schema_version":1,"convention":"top-origin-plus-ccw-local","evidence":"test"}');
  assert.notEqual(call().status,0);await assert.rejects(readFile(join(dir,'bad.json')),e=>e.code==='ENOENT');
  assert.equal(await readFile(input,'utf8'),bytes);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('fixed plated envelopes retain drill provenance, cover offsets and reject invalid geometry',()=>{
 const kernel=fileURLToPath(new URL('../../../.runtime/pcb-transform-kernel/build/eda_pcb_transform_cli.exe',import.meta.url));
 const run=r=>JSON.parse(spawnSync(kernel,[],{input:JSON.stringify(r),encoding:'utf8',windowsHide:true}).stdout);
 const pad={padAngle:0,hole:null,specialPad:[],padType:'NORMAL',defaultPad:{padType:'ELLIPSE',width:2,height:2}};
 const prep=preparePcbCenters(project({pad,component:{locked:false}}),'pcb',['a'],profile);
 const original=planRelativePlacement(prep,{anchor:'a',origin:[1000001,2000000],turn:0,bounds:[0,0,3000000,3000000],gap:0},run);
 const slot={...pad,layerId:12,hole:{holeType:'SLOT',width:6,height:2},relativeAngle:90,plated:true,padOffsetX:0,padOffsetY:0,
  defaultPad:{padType:'OVAL',width:4,height:8}};
 const check=(edit={},component={})=>inspectBoardObstacles(project({pad:{...slot,...edit},component:{footprintPrimitives:true,
  pinSwap:false,pinSwapInfo:{ap:{pinClass:'',differentialPairClass:''}},...component}}),'pcb','copy',prep,original,run);
 assert.equal(check().conflicts[0].basis,'filled-through-envelope');
 const offset=check({hole:{holeType:'ROUND',width:2,height:2},padOffsetX:-0.1,padOffsetY:0.2});
 assert.deepEqual(offset.fixed[0].size,[46000,86000]);assert.equal(offset.through_holes[0].layer,12);
 for(const edit of [{relativeAngle:0},{plated:false},{padOffsetX:2},{layerId:2},{specialPad:[{}]},
  {hole:{holeType:'ROUND',width:2,height:1}},{hole:{holeType:'ROUND',width:0,height:0}}])assert.equal(check(edit).state,'incomplete');
 assert.equal(check({},{pinSwap:true}).state,'incomplete');
 assert.equal(check({},{footprintPrimitives:false}).state,'incomplete');
 assert.equal(check({layerId:1,hole:{holeType:'ROUND',width:0,height:0}}).conflicts[0].basis,'top-pad');
});
