import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {mkdtemp,writeFile,readFile,rm,access} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {observeBundle} from '../build/source-bundle.js';
import {prepareSourceEndpoints} from '../build/source-endpoints.js';
import {bindSourceModuleNetlist} from '../build/source-module-netlist.js';
import {compileModuleConnectivity} from '../build/module-connectivity.js';
import {assembleModuleConnectivity as assemble} from '../build/module-assembly.js';
const row=(type,id,data)=>JSON.stringify({type,...(id?{id}:{}),ticket:1})+'||'+JSON.stringify(data)+'|\n';
const head=(docType,uuid)=>row('DOCHEAD',null,{docType,uuid,client:'fixture'});
import {drawAssembly} from '../build/assembly-drawing.js';
import {compareNativeSchematicToPlan} from '../build/schematic-readback.js';
function candidate(disposition,withPeer=false){
 const bytes=head('SYMBOL','sym')+row('PART','part',{})+row('PIN','pin',{partId:'part',x:0,y:0})+
  row('ATTR','number',{parentId:'pin',key:'Pin Number',value:'1'})+
  head('BOARD','board')+row('META','meta',{title:'B'})+head('SCH','sch')+row('META','meta',{title:'S',board:'board'})+
  head('SCH_PAGE','page')+row('META','meta',{title:'P',schematic:'sch'})+
  row('COMPONENT','a',{partId:'part',x:0,y:0,rotation:0,isMirror:false,attrs:{Symbol:'sym'}})+
  row('ATTR','uid',{parentId:'a',key:'Unique ID',value:'uid-a'})+
  row('ATTR','dev',{parentId:'a',key:'Device',value:'device'});
 const project=observeBundle('synthetic.epru',Buffer.from(bytes));
 const preparation=prepareSourceEndpoints(project,'page');
 const run=spawnSync(fileURLToPath(new URL('../../../.runtime/endpoint-k1-kernel/build/eda_endpoint_cli.exe',import.meta.url)),[],
  {input:JSON.stringify(preparation.request),encoding:'utf8',windowsHide:true,timeout:15000});
 assert.equal(run.status,0,run.stderr);
 const enet=Buffer.from(JSON.stringify({version:'2.0.0',components:{'uid-a':{props:{'Unique ID':'uid-a',Symbol:'sym',Device:'device'},
  pinInfoMap:{'1':{number:'1',name:'P',net:disposition?'':'VCC',props:{}}}},
  ...(withPeer?{'uid-b':{props:{'Unique ID':'uid-b'},pinInfoMap:{'1':{number:'1',name:'Q',net:'VCC',props:{}}}}}:{})},designRule:{},differentialPair:{},netClass:{},equalLengthNetGroup:{}}));
 const source=bindSourceModuleNetlist(project,'page',JSON.parse(run.stdout),['a'],enet);
 return compileModuleConnectivity(source,[{sourceComponentId:'a',id:'part',ref:'U1',deviceUuid:'2'.repeat(32),libraryUuid:'1'.repeat(32),
  evidence:'synthetic target only',pins:[{sourcePinId:source.pin_mappings[0].pin_id,number:'1',name:'P',
   ...(disposition?{disposition,evidence:'explicit synthetic open pin intent'}:{})}]}],{projectId:'target',documentId:'page'});
}
function fixture(withPeer=false){
 const c=candidate(undefined,withPeer),modules=['left','right'].map(id=>({id,candidate:c}));
 const bindings={schema_version:1,components:modules.map((m,i)=>({moduleId:m.id,componentId:'part',id:m.id+'-part',ref:'U'+(i+1),evidence:'explicit synthetic instance'})),
  nets:modules.map(m=>({moduleId:m.id,netId:c.connectivity.nets[0].id,id:m.id+'-supply',name:m.id+'_VCC',evidence:'explicit separate domain'})),joins:[]};
 return {modules,bindings};
}
function layoutFor(bindings){
 return {namespace:'drawing-test',title:'Drawing test',stubLength:50,routes:[],
  symbols:[{id:'sym',title:'Part',body:[[0,0],[10,0],[10,10],[0,10],[0,0]],pins:[{number:'1',name:'P',x:-10,y:0,rotation:0,length:10,electrical_type:'Passive'}]}],
  components:bindings.components.map(({id,ref},i)=>({id,designator:ref,symbol:'sym',value:'Part',x:100,y:100+i*100,rotation:0}))};
}
test('external peers become visible wires without adding marker components',()=>{
 const {modules,bindings}=fixture(true),layout=layoutFor(bindings);
 const {project,plan,boundaries}=drawAssembly(modules,bindings,layout);
 const sheet=project.files['sch/Schematic1/P1.esch2'];
 assert.equal(boundaries.length,2);assert.equal(plan.components.length,2);
 assert.deepEqual(plan.nets.map(n=>n.paths[0][1]),[[40,100],[40,200]]);
 for(const broken of [sheet.replace(/("key":"NET"[^\n]*?"valueVisible":)true/,'$1false'),sheet.replace('"endX":40','"endX":41'),sheet.replace('"value":"left_VCC"','"value":"wrong"')]){
  assert.notEqual(broken,sheet);assert.throws(()=>compareNativeSchematicToPlan(broken,plan));
 }
 const missing=fixture();assert.throws(()=>drawAssembly(missing.modules,missing.bindings,layout),/peer evidence/);
 layout.routes.push({netId:'extra',paths:[]});assert.throws(()=>drawAssembly(modules,bindings,layout),/Unexpected route/);
 layout.routes=[];layout.symbols[0].pins[0].name='wrong';assert.throws(()=>drawAssembly(modules,bindings,layout),/renamed/);
});
test('joined internal pins require a routed connection',()=>{
 const {modules,bindings}=fixture(true),layout=layoutFor(bindings);
 bindings.nets.forEach(n=>{n.id='shared';n.name='VCC';});
 bindings.joins=[{id:'shared',evidence:'explicit join',members:bindings.nets.map(({moduleId,netId})=>({moduleId,netId}))}];
 assert.throws(()=>drawAssembly(modules,bindings,layout),/Missing multi-pin route/);
 layout.routes=[{netId:'shared',paths:[[[90,100],[90,200]]]}];
 const {plan,project}=drawAssembly(modules,bindings,layout);
 assert.equal(plan.nets[0].pins.length,2);
 assert.deepEqual(plan.nets[0].externalLabel,[90,150]);
 const sheet=project.files['sch/Schematic1/P1.esch2'];
 for(const mutation of [{valueVisible:false},{x:91},{y:160},{rotation:90},{align:'RIGHT_MIDDLE'}]){
  const changed=sheet.split('\n').map(line=>{
   if(!line.includes('"key":"NET"'))return line;
   const [head,body]=line.split('||');
   return head+'||'+JSON.stringify({...JSON.parse(body.slice(0,-1)),...mutation})+'|';
  }).join('\n');
  assert.notEqual(changed,sheet);
  assert.throws(()=>compareNativeSchematicToPlan(changed,plan),/multi-pin boundary label/);
 }
 const detour=sheet.replace(/[^\n]*"type":"LINE"[^\n]*\n/,line=>{
  const [head,body]=line.trim().split('||');
  const data=JSON.parse(body.slice(0,-1));
  return [[90,100,50,100],[50,100,50,200],[50,200,90,200]].map(([startX,startY,endX,endY],i)=>
   JSON.stringify({...JSON.parse(head),id:'detour'+i,ticket:JSON.parse(head).ticket+i})+'||'+
   JSON.stringify({...data,startX,startY,endX,endY})+'|\n').join('');
 });
 assert.throws(()=>compareNativeSchematicToPlan(detour,plan),/multi-pin boundary label/);
 const invalid=structuredClone(plan);invalid.nets[0].externalLabel=[91,150];
 assert.throws(()=>compareNativeSchematicToPlan(sheet,invalid),/must be on/);
 const internal=fixture(false);
 assert.equal(drawAssembly(internal.modules,bindings,layout).plan.nets[0].externalLabel,undefined);
 layout.routes[0].paths[0][1][1]=190;assert.throws(()=>drawAssembly(modules,bindings,layout));
});
test('same source reused twice keeps independent identities, networks and original provenance',()=>{
 const {modules,bindings}=fixture(),before=JSON.stringify({modules,bindings});
 const out=assemble(modules,bindings);
 assert.deepEqual(out.summary,{modules:2,components:2,nets:2,connections:2,explicit_joins:0});
 assert.deepEqual(out.connectivity.connections.map(c=>[c.componentId,c.netId]),[['left-part','left-supply'],['right-part','right-supply']]);
 assert.ok(out.generation.blockers.includes('left:host-library-identity-not-resolved'));
 assert.equal(out.generation.host_write,'not-authorized-by-this-result');
 assert.equal(JSON.stringify({modules,bindings}),before);
 out.provenance.modules[0].candidate.provenance.bindings[0].evidence='changed';
 assert.equal(JSON.stringify({modules,bindings}),before);
});
test('same named domains never merge implicitly; explicit complete join preserves both pin memberships',()=>{
 const {modules,bindings}=fixture();
 bindings.nets[1].name=bindings.nets[0].name;
 assert.throws(()=>assemble(modules,bindings),/share a name/);
 bindings.nets[1].id=bindings.nets[0].id;
 assert.throws(()=>assemble(modules,bindings),/join declaration/);
 bindings.joins=[{id:bindings.nets[0].id,evidence:'intent only; electrical compatibility not assessed',members:bindings.nets.map(b=>({moduleId:b.moduleId,netId:b.netId}))}];
 const out=assemble(modules,bindings);
 assert.equal(out.connectivity.nets.length,1);assert.equal(out.connectivity.connections.length,2);
 assert.equal(out.summary.explicit_joins,1);
 assert.ok(out.generation.blockers.includes('assembly-electrical-compatibility-not-verified'));
 for(const change of ['missing','duplicate','unknown','name']){
  const bad=structuredClone(bindings);
  if(change==='missing')bad.joins[0].members.pop();
  if(change==='duplicate')bad.joins[0].members[1]=bad.joins[0].members[0];
  if(change==='unknown')bad.joins[0].members[1].netId='absent';
  if(change==='name')bad.nets[1].name='DIFFERENT';
  assert.throws(()=>assemble(modules,bad));
 }
});
test('coverage, identity, context and binding errors fail without changing candidates',()=>{
 const {modules,bindings}=fixture();
 for(const change of ['missing-part','extra-net','unknown-part','duplicate-ref','duplicate-id','duplicate-binding','extra-field','no-evidence','bad-version','extra-join']){
  const b=structuredClone(bindings);
  if(change==='missing-part')b.components.pop();
  if(change==='extra-net')b.nets.push({...b.nets[0],netId:'extra'});
  if(change==='unknown-part')b.components[0].componentId='absent';
  if(change==='duplicate-ref')b.components[1].ref='U1';
  if(change==='duplicate-id')b.components[1].id=b.components[0].id;
  if(change==='duplicate-binding')b.nets[1]={...b.nets[0]};
  if(change==='extra-field')b.accepted=true;
  if(change==='no-evidence')b.components[0].evidence='';
  if(change==='bad-version')b.schema_version=2;
  if(change==='extra-join')b.joins=[{id:'absent',evidence:'x',members:b.nets.map(n=>({moduleId:n.moduleId,netId:n.netId}))}];
  assert.throws(()=>assemble(modules,b),change);
 }
 const mismatched=structuredClone(modules);mismatched[1].candidate=structuredClone(mismatched[1].candidate);
 mismatched[1].candidate.connectivity.documentId='other';
 assert.throws(()=>assemble(mismatched,bindings),/same target/);
 assert.throws(()=>assemble([modules[0],modules[0]],bindings),/Duplicate module/);
});
test('corrupt source endpoint and duplicate memberships are rejected rather than rewritten',()=>{
 for(const change of ['unknown-pin','unknown-net','duplicate','nc']){
  const {modules,bindings}=fixture();const m=structuredClone(modules);
  const c=m[0].candidate.connectivity;
  if(change==='unknown-pin')c.connections[0].pinNumber='2';
  if(change==='unknown-net')c.connections[0].netId='absent';
  if(change==='duplicate')c.connections.push({...c.connections[0]});
  if(change==='nc')c.components[0].pins[0].noConnected=true;
  assert.throws(()=>assemble(m,bindings));
 }
});
test('compiled NC and intentional unconnected states survive assembly with source evidence',()=>{
 for(const disposition of ['nc','unconnected']){
  const c=candidate(disposition),modules=[{id:'open-module',candidate:c}];
  const bindings={schema_version:1,components:[{moduleId:'open-module',componentId:'part',id:'target-open',ref:'U3',evidence:'explicit instance'}],nets:[],joins:[]};
  const out=assemble(modules,bindings),pin=out.connectivity.components[0].pins[0];
  assert.equal(pin.number,'1');assert.equal(out.connectivity.connections.length,0);
  if(disposition==='nc')assert.equal(pin.noConnected,true);else assert.equal(pin.connectionState,'unconnected');
  assert.equal(out.provenance.modules[0].candidate.provenance.bindings[0].pins[0].evidence,'explicit synthetic open pin intent');
 }
});
const composeAvailable=process.platform==='win32'&&await access('D:/easyeda-agent/bin/easyeda.exe').then(()=>true,()=>false);
test('assembled connectivity is accepted by actual offline CLI with synthetic target geometry',{skip:!composeAvailable},async()=>{
 const {modules,bindings}=fixture();
 bindings.nets.forEach(n=>{n.id='shared';n.name='VCC';});
 bindings.joins=[{id:'shared',evidence:'synthetic explicit join',members:bindings.nets.map(n=>({moduleId:n.moduleId,netId:n.netId}))}];
 const assembled=assemble(modules,bindings),binary='D:/easyeda-agent/bin/easyeda.exe';
 assert.equal(createHash('sha256').update(await readFile(binary)).digest('hex'),'c46fc5475a307eacdeb5d48bc64bf3d489fe1f08b4c7aa1fee3be0967c762492');
 const dir=await mkdtemp(fileURLToPath(new URL('../../../.runtime/assembly-compose-',import.meta.url)));
 try{
  const input={schemaVersion:1,connectivity:{...assembled.connectivity,modules:[{id:'paired',name:'synthetic only',coreComponents:['left-part'],peripheralComponents:['right-part']}]},
   sheet:{minX:-1000,minY:-1000,maxX:1000,maxY:1000},keepouts:[],
   measurements:[{designator:'U1',x:100,y:100,rotation:0,mirror:false,bbox:{minX:80,minY:80,maxX:120,maxY:120},pins:[{number:'1',name:'P',net:'VCC',x:130,y:100}]},
    {designator:'U2',x:300,y:100,rotation:0,mirror:false,bbox:{minX:280,minY:80,maxX:320,maxY:120},pins:[{number:'1',name:'P',net:'VCC',x:270,y:100}]}],
   layoutModules:[{id:'paired',title:'SYNTHETIC ASSEMBLY',coreComponentId:'left-part',netPolicies:{shared:'direct'}}]};
  await writeFile(join(dir,'input.json'),JSON.stringify(input));
  for(const args of [['sch','lib-layout','--from','input.json','--out','compose.json'],['sch','compose','--from','compose.json','--out','plan.json']]){
   const r=spawnSync(binary,args,{cwd:dir,encoding:'utf8',windowsHide:true,timeout:20000,env:{...process.env,EASYEDA_NO_AUTOSTART:'1',EASYEDA_AUDIT_DIR:join(dir,'audit'),EASYEDA_WORKFLOW_DIR:join(dir,'workflow')}});
   assert.equal(r.status,0,r.stderr+'\n'+r.stdout);
  }
  const plan=JSON.parse(await readFile(join(dir,'plan.json'),'utf8'));
  assert.deepEqual(plan.connectivity.connections,assembled.connectivity.connections);
  assert.equal(plan.layout.placements.length,2);assert.ok(plan.layout.wires.length>0);
 }finally{await rm(dir,{recursive:true,force:true});}
});
