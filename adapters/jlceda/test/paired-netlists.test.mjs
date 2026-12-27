import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {captureNetlistPair} from '../build/pcb-pad-nets.cjs';
import {compareBindingDeclarations,compareNetlistPair,compareSourceBindings} from '../build/paired-netlists.js';
import {verifyStoredPair} from '../build/native-e5-endpoint-readback.js';

const project_uuid='a'.repeat(64),pcb='b'.repeat(32),tab_id='pcb-tab';
const page={project_uuid,board_title:'Hub',board_uuid:'c'.repeat(16),page_uuid:'d'.repeat(32),schematic_uuid:'e'.repeat(32)};
const doc={documentType:3,uuid:pcb,tabId:tab_id,parentProjectUuid:project_uuid};
const info={itemType:'PCB',uuid:pcb,parentProjectUuid:project_uuid};
const pads={project_uuid,board_uuid:pcb,tab_id,components:[{id:'e1',designator:'U1',pads:[
  {id:'e1p1',number:'01',net:'A'},{id:'e1p2',number:'2',net:''},{id:'e1p3',number:'3',net:'B'}]}]};
function capture(raw,change={},scope=page){
  const calls=[];
  const eda={dmt_SelectControl:{getCurrentDocumentInfo:async()=>calls.length?{...doc,...change}:doc},
    dmt_Pcb:{getCurrentPcbInfo:async()=>info},pcb_Net:{getNetlist:async type=>{
      calls.push(type);if(raw instanceof Error)throw raw;return raw;}}};
  return {calls,result:captureNetlistPair(eda,pads,scope,async(api,p,o)=>{
    assert.equal(api,eda);assert.equal(p,page);assert.deepEqual(o,{scopeControl:true});calls.push('SCH');return 'observed';})};
}
test('sequential capture reads PCB before page and preserves raw response',async()=>{
  const {calls,result}=capture('  {}');assert.deepEqual(await result,{pcb_raw:'  {}',schematic:'observed'});
  assert.deepEqual(calls,['JLCEDA','SCH']);
});
test('paired capture rejects unrelated page project before PCB read',async()=>{
  const {calls,result}=capture('{}',{},{...page,project_uuid:'other'});await assert.rejects(result);assert.deepEqual(calls,[]);
});
test('context drift and bad PCB responses stop before SCH, never retry',async()=>{
  for(const [raw,change] of [[null],[' '],[{}],['中'.repeat(350000)],[Error('timeout')],['{}',{tabId:'other'}],
    ['{}',{uuid:'other'}],['{}',{parentProjectUuid:'other'}],['{}',{documentType:1}]]){
    const {calls,result}=capture(raw,change);await assert.rejects(result);assert.deepEqual(calls,['JLCEDA']);
  }
});

test('serialized census brackets both netlists and snapshots shared references immediately',async()=>{
  const read=Function('return ('+captureNetlistPair.toString()+')')();
  const run=async(failure)=>{
    const calls=[],shared={name:'initial'};
    let current=doc;
    const eda={
      dmt_SelectControl:{getCurrentDocumentInfo:()=>current},
      dmt_Project:{getCurrentProjectInfo(){calls.push('tree');return shared;}},
      dmt_Board:{getAllBoardsInfo(){calls.push('board');shared.name='changed';return [];}},
      dmt_Schematic:{getAllSchematicPagesInfo(){calls.push('pages');return failure==='size'?['x'.repeat(524288)]:[];}},
      dmt_Pcb:{getCurrentPcbInfo:()=>info,getAllPcbsInfo(){calls.push('pcbs');return [];}},
      pcb_Net:{getNetlist(){calls.push('PCB');return '{}';}},
    };
    if(failure==='missing')delete eda.dmt_Board.getAllBoardsInfo;
    const result=await read(eda,pads,page,async()=>{
      calls.push('SCH');
      current={...doc,documentType:1,uuid:page.page_uuid,tabId:failure==='drift'?'other':'sch'};
      return {tab_id:'sch'};
    },failure==='file',failure==='pins',true);
    assert.deepEqual(calls,['tree','board','pages','pcbs','PCB','SCH','tree','board','pages','pcbs']);
    assert.equal(result.census.before.project.name,'initial');
    assert.equal(result.census.after.project.name,'changed');
  };
  await run();
  for(const f of ['size','missing','drift','file','pins'])await assert.rejects(run(f),e=>e.code!=='ERR_ASSERTION');
});

function position(x){
  return {getState_X:()=>x,getState_Y:()=>-2.5,getState_Rotation:()=>90,getState_Layer:()=>1};
}
function bindingCapture(change=()=>{},modes=[false,false,false],placement=false,bindings=true){
  const read=Function('return ('+captureNetlistPair.toString()+')')();
  const calls=[],device={libraryUuid:'lib',uuid:'dev',name:'ignored'};
  let current={...doc},pcbReads=0,pageReads=0;
  const item=id=>({getState_PrimitiveId:()=>id,getState_UniqueId:()=>'id',getState_Designator:()=>'U1',
    getState_Component:()=>device,getState_Footprint:()=>undefined});
  const eda={
    dmt_SelectControl:{getCurrentDocumentInfo:()=>current},dmt_Pcb:{getCurrentPcbInfo:()=>info},
    pcb_PrimitiveComponent:{getAll(){
      calls.push('pcb');
      const rows=[{...item('e1'),...position(10),getState_PrimitiveType:()=>'Component'}];
      change('pcb',++pcbReads,rows,current);
      return rows;
    },getAllPinsByPrimitiveId(id){
      assert.equal(id,'e1');calls.push('pads');
      const rows=pads.components[0].pads.map((p,i)=>({...position(i),getState_ParentComponentPrimitiveId:()=>id,
        getState_PrimitiveId:()=>p.id,getState_PadNumber:()=>p.number,getState_Net:()=>p.net}));
      change('pads',pcbReads,rows,current);
      return pcbReads===1?rows.reverse():rows;
    }},
    pcb_Net:{getNetlist(type){calls.push(type);return 'pcb raw';}},
    sch_PrimitiveComponent:{getAll(...args){
      assert.deepEqual(args,['part',false]);calls.push('page');
      const rows=['s2','s1'].map(id=>({...item(id),getState_ComponentType:()=>'part',
        getState_Symbol:()=>({libraryUuid:'lib',uuid:'symbol'})}));
      if(++pageReads===2)rows.reverse();
      change('page',pageReads,rows,current);
      return rows;
    }},
  };
  const result=read(eda,pads,page,async(api,scope,opts)=>{
    assert.equal(api,eda);assert.equal(scope,page);
    assert.deepEqual(opts,bindings==='units'?{scopeControl:true,instancePins:true}:{scopeControl:true});
    calls.push('SCH');current={...doc,documentType:1,uuid:page.page_uuid,tabId:'sch'};
    return {tab_id:'sch',page_component_count:2};
  },...modes,bindings,placement);
  return {result,calls};
}
test('serialized bindings retain separate units, exact library IDs and unreported references',async()=>{
  const {result,calls}=bindingCapture();
  const pair=await result;
  assert.deepEqual(calls,['pcb','JLCEDA','pcb','SCH','page','page']);
  const part={unique_id:'id',designator:'U1',device:{library_uuid:'lib',uuid:'dev'},footprint:null};
  assert.deepEqual(pair.bindings,{pcb:[{...part,primitive_id:'e1'}],
    schematic:['s1','s2'].map(primitive_id=>({...part,primitive_id,symbol:{library_uuid:'lib',uuid:'symbol'}}))});
});
test('serialized bindings reject changed identities, shared references and stale tabs on either side',async()=>{
  for(const side of ['pcb','page']){
    for(const alter of [
      rows=>{rows[0].getState_UniqueId=()=>'other';},
      rows=>{rows[0].getState_Component().libraryUuid='other';},
      rows=>{rows[0].getState_Footprint=()=>({libraryUuid:'lib',uuid:'foot'});},
      (_,ctx)=>{ctx.tabId='other';},
    ]){
      const {result,calls}=bindingCapture((which,n,rows,ctx)=>{if(which===side&&n===2)alter(rows,ctx);});
      await assert.rejects(result,/changed/i);
      if(side==='pcb')assert.equal(calls.includes('SCH'),false);
    }
    for(const alter of [rows=>rows.push(rows[0]),rows=>{rows[0].getState_Component=()=>({uuid:'dev'});}])
      await assert.rejects(bindingCapture((which,n,rows)=>{if(which===side)alter(rows);}).result,/binding/i);
  }
});
test('binding capture cannot combine file, pin or census modes, even before the first host read',async()=>{
  for(const bindings of [true,'units'])for(const modes of [[true,false,false],[false,true,false],[false,false,true]]){
    const {result,calls}=bindingCapture(undefined,modes,false,bindings);
    await assert.rejects(result,/binding/i);assert.deepEqual(calls,[]);
  }
});
test('serialized unit mode requests instance pins with both binding inventories and excludes placement',async()=>{
  const run=placement=>bindingCapture(undefined,undefined,placement,'units');
  const {result,calls}=run(false);
  assert.equal((await result).bindings.schematic.length,2);
  assert.deepEqual(calls,['pcb','JLCEDA','pcb','SCH','page','page']);
  const mixed=run(true);
  await assert.rejects(mixed.result);assert.deepEqual(mixed.calls,[]);
});

const field=value=>({state:'explicit',value});
const source=[{source:{document_type:'PCB',document_uuid:pcb,atom_id:'e1'},identifiers:{
  unique_id:field('id'),designator:field('U1'),device:field('device'),footprint:field('foot')}}];
function netlist(nets){
  return {projectId:project_uuid,version:'2.0.0',designRule:{},netClass:{},differentialPair:{},equalLengthNetGroup:{},
    components:{id:{props:{'Unique ID':'id',Designator:'U1',Device:'device',Footprint:'foot'},
      pinInfoMap:Object.fromEntries(Object.entries(nets).map(([number,net])=>[number,{number,net,name:''}]))}}};
}
async function bindingSample(){
  const {bindings}=await bindingCapture().result;
  const raw=JSON.stringify(netlist({'01':'A',2:'',3:'B'}));
  const pair={pcb_raw:raw,bindings,schematic:{...page,raw_enet:raw,scope:'enet-context-control-only',
    board_identity:'host-board-uuid',tab_id:'sch',canvas_consistency:'settled',design_write:'not-run',
    engineering_verified:false,revision_authority:'unknown',enet_page_scope:'unknown',enet_component_count:1,page_component_count:2}};
  const part=structuredClone(source[0]);
  part.board=page.board_uuid;
  for(const f of Object.values(part.identifiers))f.claims=[];
  const units=['s1','s2'].map(atom_id=>({...part,source:{document_type:'SCH_PAGE',document_uuid:page.page_uuid,atom_id},
    identifiers:{...part.identifiers,symbol:{state:'unknown',value:null,claims:[{source:{line:42},value:undefined}]},
      footprint:{state:'missing',value:null,claims:[]}}}));
  return [pair,structuredClone(pads),page,[part,...units]];
}
async function unitSample(){
  const args=await bindingSample(),[pair,,,parts]=args;
  const path='sch/Hub/Page.esch2',sha256='0'.repeat(64),doc_type='SCH_PAGE',uuid=page.page_uuid;
  const project={bindings:[{path,doc_type,uuid,observation:{source:{sha256},
    documents:[{doc_type,uuid,start_line:1,header:{version:1},atoms:[]}]}}]};
  pair.schematic.instance_pins=parts.slice(1).map((row,i)=>{
    const primitive_id=row.source.atom_id,subpart_name='dev.'+(i+1);
    Object.assign(row.source,{path,sha256,line:i+2});
    row.component={id:primitive_id,data:{partId:subpart_name}};
    const numbers=i?['3','01']:['01','2'];
    return {primitive_id,subpart_name,unique_id:'id',designator:'U1',pins:numbers.map((number,j)=>({
      primitive_id:primitive_id+'-p'+j,number,name:'',no_connected:[null,true,false,null][2*i+j]}))};
  });
  return [...args,false,project];
}
test('unit pin union preserves repeated numbers, NC flags, blank nets and unresolved symbols',async()=>{
  const args=await unitSample();
  args[1].components[0].pads.push({id:'e1p4',number:'01',net:'A'});
  const view=compareSourceBindings(...args),{summary:s,parts}=view.unit_pins;
  assert.deepEqual(JSON.parse(JSON.stringify(view)),view);
  assert.deepEqual([view.engineering_gate,view.pin_to_pad_mapping],['blocked','unverified']);
  assert.deepEqual([s.units,s.pins,s.marked,s.unmarked,s.unknown,s.repeated_numbers],[2,4,1,1,2,1]);
  assert.deepEqual([s.missing_from_host,s.missing_from_schematic],[0,0]);
  assert.ok(s.template_unknown>0);
  assert.deepEqual(parts.flatMap(c=>c.pins.map(p=>[c.primitive_id,p.number,p.schematic_net,p.pcb_net,p.intentional_nc])),
    [['s1','01','A','A','unknown'],['s1','2','','','unknown'],['s2','3','B','B','unknown'],['s2','01','A','A','unknown']]);
  assert.deepEqual(parts[0].pins[0].pads,[args[1].components[0].pads[0],args[1].components[0].pads[3]]);
  args[0].schematic.instance_pins[1].pins[0].number='1';
  const mismatch=compareSourceBindings(...args).unit_pins;
  assert.deepEqual([mismatch.summary.missing_from_host,mismatch.summary.missing_from_schematic],[1,1]);
  assert.equal(mismatch.parts[1].pins[0].schematic_net,null);
});
test('unit templates use full IDs, preserve incomplete claims and never supply missing direct identities',async()=>{
  const args=await unitSample(),docs=args[5].bindings[0].observation.documents;
  const atom=(id,type,line,data)=>({id,type,line,data,deleted:false});
  docs.push({doc_type:'SYMBOL',uuid:'symbol',atoms:[
    atom('dev.1','PART',10,{}),atom('p0','PIN',11,{partId:'dev.1'}),
    atom('n','ATTR',12,{parentId:'p0',key:'Pin Number',value:'1'}),
    atom('a','ATTR',13,{parentId:'p0',key:'Pin Name'}),
    atom('p','PIN',14,{partId:'dev.1'})]});
  docs[0].atoms.push(atom('nc','ATTR',15,{key:'NO_CONNECT',value:'yes',parentId:'s1-p1'}),
    atom('other','ATTR',16,{key:'NO_CONNECT',parentId:'s1-p10'}));
  const view=compareSourceBindings(...args),{summary,parts,unmatched_nc}=view.unit_pins;
  assert.deepEqual(JSON.parse(JSON.stringify(view)),view);
  assert.equal(view.schematic[0].symbol.direct.state,'unknown');
  assert.equal(parts[0].pins[0].template.name.claims[0].value_missing,true);
  assert.equal(parts[0].pins[1].instance_nc[0].source.line,15);
  assert.equal(parts[1].pins[0].template,null);
  assert.deepEqual([summary.template_number_differences,summary.template_unknown,summary.unmatched_templates],[1,3,1]);
  assert.equal(unmatched_nc[0].line,16);
  args[1].components[0].pads=Array.from({length:2049},(_,i)=>({id:'x'+i,number:'01',net:'A'}));
  assert.throws(()=>compareSourceBindings(...args),/budget/);
});
test('unit replay rejects mixed modes, missing units, forged owners, reused pin IDs and lossy fields',async()=>{
  const original=await unitSample();
  assert.throws(()=>compareSourceBindings(...original.slice(0,4)));
  for(const alter of [
    (r,args)=>args[4]=true,(r,args)=>delete args[0].schematic.instance_pins,
    (r,args)=>args[3][1].source.sha256='1'.repeat(64),r=>r.pop(),r=>r[1]=r[0],
    r=>r[0].unique_id='other',r=>r[0].designator='U2',r=>r[0].extra=true,
    r=>r[1].pins[0].primitive_id=r[0].pins[0].primitive_id,r=>r[0].pins[0].extra=true,
    r=>r[0].pins[0].no_connected=0,r=>delete r[0].pins[0].no_connected,
  ]){
    const args=structuredClone(original);
    alter(args[0].schematic.instance_pins,args);
    assert.throws(()=>compareSourceBindings(...args),alter.toString());
  }
});
const placedCapture=change=>bindingCapture(change,undefined,true);
test('serialized placement brackets the PCB export and orders pads by full ID',async()=>{
  const {result,calls}=placedCapture();
  const {bindings}=await result;
  assert.deepEqual(calls,['pcb','pads','JLCEDA','pcb','pads','SCH','page','page']);
  assert.deepEqual(bindings.pcb[0].placement,{x:10,y:-2.5,angle:90,layer:1,
    pads:pads.components[0].pads.map((p,x)=>({...p,x,y:-2.5,angle:90,layer:1}))});
  assert.ok(bindings.schematic.every(r=>!Object.hasOwn(r,'placement')));
});
test('serialized placement stops before SCH on drift, malformed coordinates or inconsistent pads',async()=>{
  for(const [side,alter] of [
    ['pcb',(r,n)=>r[0].getState_X=()=>n],['pads',(r,n)=>r[0].getState_Y=()=>n],
    ['pads',r=>r[0].getState_X=()=>Infinity],['pcb',r=>r[0].getState_Layer=()=>1.5],
    ['pads',r=>r[0].getState_ParentComponentPrimitiveId=()=>'other'],
    ['pads',r=>r[0].getState_Net=()=>'other'],['pads',r=>r[0].getState_PadNumber=()=>'1'],
    ['pads',r=>r[0]=r[1]],['pads',r=>r.pop()],['pads',(r,n,ctx)=>ctx.tabId='other'],
  ]){
    const {result,calls}=placedCapture((which,n,rows,ctx)=>{if(side===which)alter(rows,n,ctx);});
    await assert.rejects(result,e=>e.code!=='ERR_ASSERTION');
    assert.equal(calls.includes('SCH'),false);
  }
  await assert.rejects(captureNetlistPair({},pads,page,null,false,false,false,false,true),/placement|binding/i);
});
async function placementSample(){
  const [pair,read,scope,parts]=await bindingSample(),part=parts[0];
  pair.bindings=(await placedCapture().result).bindings;
  const host=pair.bindings.pcb[0].placement.pads;
  const extra={...host[0],id:'e1p4',x:3};
  host.push(extra);
  read.components[0].pads.push({id:extra.id,number:extra.number,net:extra.net});
  part.component={id:'e1',data:{x:10,y:-2.5,angle:90,layerId:1}};
  part.pads={state:'observed',pads:host.map(({number},i)=>{
    const id='p'+(i+1);
    return {source:{atom_id:id,line:i+20},atom:{id,data:{num:number,centerX:i,centerY:0,layerId:1,
      padAngle:0,padOffsetX:0,padOffsetY:0}},number:field(number)};
  })};
  part.pad_net_declarations=part.pads.pads.map(({source},i)=>({component_id:'e1',local_pad_id:source.atom_id,
    pad_number:host[i].number,net_name:host[i].net,source:{line:i+30},template_pad:source,state:'exact-template-reference'}));
  return [pair,read,scope,parts];
}
test('placement replay retains repeated numbers and unresolved templates without certifying geometry',async()=>{
  const args=await placementSample(),part=args[3][0];
  const view=compareSourceBindings(...args,true);
  assert.deepEqual(JSON.parse(JSON.stringify(view)),view);
  assert.equal(view.engineering_gate,'blocked');
  assert.equal(view.pin_to_pad_mapping,'unverified');
  const {components,pads,exact_templates}=view.placement_summary;
  assert.deepEqual([components,pads,exact_templates],[1,4,4]);
  assert.deepEqual(view.pcb[0].placement.pads.map(p=>p.host),args[0].bindings.pcb[0].placement.pads);
  part.pads.pads.pop();
  Object.assign(part.pad_net_declarations.at(-1),{template_pad:null,state:'local-pad-not-found'});
  const unresolved=compareSourceBindings(...args,true);
  assert.equal(unresolved.placement_summary.exact_templates,3);
  assert.equal(unresolved.pcb[0].placement.pads.at(-1).template,null);
});
test('placement JSON preserves unknown source values and canonicalizes negative zero',async()=>{
  const args=await placementSample(),part=args[3][0];
  part.component.data.x=-0;
  args[0].bindings.pcb[0].placement.x=0;
  const t=part.pads.pads[0].atom.data;
  t.centerY=-0;
  delete t.padOffsetY;
  const view=compareSourceBindings(...args,true);
  assert.equal(view.placement_summary.anchors_equal,1);
  assert.equal(view.pcb[0].placement.pads[0].template.padOffsetY,null);
  assert.deepEqual(JSON.parse(JSON.stringify(view)),view);
  delete part.component.data.angle;
  assert.equal(compareSourceBindings(...args,true).placement_summary.anchors_unknown,1);
});
test('placement replay rejects mode mixing, malformed fields, missing and reassigned pad identities',async()=>{
  const ordinary=await bindingSample(),placed=await placementSample();
  assert.throws(()=>compareSourceBindings(...ordinary,true));
  assert.throws(()=>compareSourceBindings(...placed));
  for(const alter of [
    p=>p.angle=NaN,p=>p.pads[0].x=null,p=>p.pads[0].layer=-1,p=>p.extra=1,p=>p.pads.pop(),
    p=>p.pads[0]=p.pads[1],p=>p.pads[0].net='other',p=>p.pads[0].number='1',
    (_,read)=>read.components[0].pads.pop(),(_,read,c)=>c.pad_net_declarations[0].net_name='other',
    (_,read,c)=>c.pad_net_declarations[0].component_id='other',
  ]){
    const args=structuredClone(placed);
    alter(args[0].bindings.pcb[0].placement,args[1],args[3][0]);
    assert.throws(()=>compareSourceBindings(...args,true));
  }
});
async function declarationSample(){
  const bindings=compareSourceBindings(...await bindingSample());
  const files=[bindings.schematic,bindings.pcb].map((rows,i)=>{
    const {document_type:doc_type,document_uuid:uuid}=rows[0].source;
    const path=i?'pcb/Hub.epcb2':'sch/Hub/Page.esch2',sha256=String(i).repeat(64);
    for(const row of rows)Object.assign(row.source,{path,sha256});
    const meta={type:'META',id:'META',line:3,deleted:false,data:{attributes:{Symbol:'symbol',Footprint:'foot'}}};
    const head=(doc_type,uuid,start_line,atoms=[])=>({doc_type,uuid,start_line,atoms,header:{version:1}});
    return {path,doc_type,uuid,observation:{source:{sha256},documents:[head(doc_type,uuid,1),
      head('DEVICE','device',2,[meta]),head('SYMBOL','symbol',4),head('FOOTPRINT','foot',5)]}};
  });
  return [{bindings:files},bindings];
}
test('same-file DEVICE declarations preserve units, field provenance and unreported getters without inheritance',async()=>{
  const args=await declarationSample(),before=structuredClone(args);
  const view=compareBindingDeclarations(...args);
  assert.deepEqual(args,before);
  assert.deepEqual(JSON.parse(JSON.stringify(view)),view);
  assert.equal(view.inheritance,'not-applied');
  assert.equal(view.engineering_verified,false);
  assert.equal(view.schematic.length,2);
  for(const {symbol,footprint} of view.schematic){
    assert.deepEqual([symbol.state,symbol.target.state,symbol.host_relation,symbol.direct_relation,symbol.enet_relation],
      ['explicit','observed','equal-uuid','unknown','unknown']);
    assert.equal(symbol.source.field,'/attributes/Symbol');
    assert.deepEqual([footprint.host_relation,footprint.direct_relation,footprint.enet_relation],['unknown','unknown','equal-uuid']);
  }
  const [board]=view.pcb;
  assert.equal(Object.hasOwn(board,'symbol'),false);
  assert.equal(board.footprint.direct_relation,'equal-uuid');
  assert.deepEqual(board.footprint.source,{path:'pcb/Hub.epcb2',sha256:'1'.repeat(64),
    document_type:'DEVICE',document_uuid:'device',atom_id:'META',line:3,field:'/attributes/Footprint'});
});
test('absent, malformed, deleted and competing META declarations never supply a UUID',async()=>{
  for(const [state,change] of [
    ['missing',([m])=>delete m.data.attributes.Footprint],
    ['missing',([m])=>Object.assign(m,{deleted:true,data:null})],
    ['invalid',([m])=>m.data.attributes.Footprint=null],
    ['ambiguous',a=>a.push({...a[0],id:'second',line:4})],
  ]){
    const [project,bindings]=await declarationSample();
    change(project.bindings[0].observation.documents[1].atoms);
    const {footprint:f}=compareBindingDeclarations(project,bindings).schematic[0];
    assert.deepEqual([f.state,f.target.state,f.enet_relation],[state,'unknown','unknown']);
  }
});
test('declarations reject stale file identity and never borrow host, ENET or sibling-file evidence',async()=>{
  const [project,bindings]=await declarationSample();
  const docs=project.bindings[0].observation.documents;
  docs.pop();
  docs[1].atoms[0].data.attributes.Symbol='device';
  const row=compareBindingDeclarations(project,bindings).schematic[0];
  assert.equal(row.footprint.target.state,'not-found');
  assert.deepEqual([row.symbol.target.state,row.symbol.host_relation],['wrong-type','different-uuid']);
  const first=bindings.schematic[0];
  first.device.direct={state:'missing',value:null,claims:[]};
  first.device.host.uuid='device';
  const {symbol}=compareBindingDeclarations(project,bindings).schematic[0];
  assert.deepEqual([symbol.state,symbol.source,symbol.host_relation],['device-unresolved',null,'unknown']);
  first.source.sha256='1'.repeat(64);
  assert.throws(()=>compareBindingDeclarations(project,bindings));
});
test('shared symbols compare atom IDs, presence, deletion and ordering independently of version',async()=>{
  const [project,bindings]=await declarationSample();
  const [a,b]=project.bindings.map(f=>f.observation.documents[2]);
  const pin=(id,line,data)=>({type:'PIN',id,line,data,deleted:data===null});
  a.atoms=[pin('a',6,{y:8,yAxisDirection:'up'}),pin('b',7,{name:null}),pin('c',8,{})];
  b.atoms=[pin('c',9,{}),pin('a',10,{y:-8}),pin('b',11,{})];
  const read=()=>compareBindingDeclarations(project,bindings).shared_documents.find(d=>d.schematic.document_type==='SYMBOL');
  const row=read();
  assert.equal(row.version_relation,'equal');
  assert.equal(row.same_id_order,false);
  assert.deepEqual(row.differences.map(d=>[d.id,d.schematic_line,d.pcb_line,d.fields]),
    [['a',6,10,['y','yAxisDirection']],['b',7,11,['name']]]);
  b.header.version='1';
  b.atoms=[pin('a',10,null),pin('b',11,{name:null}),pin('z',12,{})];
  assert.equal(read().version_relation,'different');
  assert.equal(read().differences[0].deletion_changed,true);
  assert.deepEqual(read().differences.slice(1),[{id:'c',schematic_line:8,pcb_line:null},{id:'z',schematic_line:null,pcb_line:12}]);
  delete b.header.version;
  b.atoms=[...a.atoms].reverse();
  assert.equal(read().version_relation,'unknown');
  assert.deepEqual(read().differences,[]);
  assert.equal(Object.hasOwn(read().pcb,'version_state'),false);
  for(const invalid of [{version:1},[1],null,'x'.repeat(257),false]){
    b.header.version=invalid;
    assert.equal(read().version_relation,'unknown');
    assert.equal(read().pcb.version,null);
    assert.equal(read().pcb.version_state,'unsupported');
  }
});
test('file lookup rejects duplicate documents and wrong device types never authorize a declaration',async()=>{
  const [project,bindings]=await declarationSample();
  const docs=project.bindings[0].observation.documents;
  docs[1].doc_type='FOOTPRINT';
  assert.equal(compareBindingDeclarations(project,bindings).schematic[0].symbol.state,'device-unresolved');
  docs.push({...docs[1]});
  assert.throws(()=>compareBindingDeclarations(project,bindings),/Ambiguous/);
});
test('offline binding observations retain disagreements and survive JSON without inventing missing attributes',async()=>{
  const args=await bindingSample();
  const view=compareSourceBindings(...args);
  assert.deepEqual(JSON.parse(JSON.stringify(view)),view);
  assert.equal(view.engineering_gate,'blocked');
  assert.deepEqual(view.summary,{page_units:2,pcb_components:1,unreported:3,direct_unresolved:4,enet_unresolved:2,
    direct_different:3,enet_different:3});
  assert.deepEqual(view.schematic[0].symbol.direct.claims,[{source:{line:42},value_missing:true}]);
  assert.equal(view.schematic[0].footprint.source_relation,'unknown');
  assert.equal(view.pcb[0].device.enet_relation,'different-uuid');
  assert.throws(()=>compareNetlistPair(...args),/binding/i);
});
test('desktop PCB device descriptor keeps its nested path and never substitutes its name',async()=>{
  const nested=uuid=>({libraryUuid:'lib',uuid:{uuid,name:'other'}});
  const capture=resolve=>bindingCapture((side,n,rows)=>{
    if(side==='pcb')rows[0].getState_Component=()=>nested(resolve(n));
  }).result;
  const [pair,...rest]=await bindingSample();
  pair.bindings=(await capture(()=>'device')).bindings;
  const report=compareSourceBindings(pair,...rest);
  assert.deepEqual(report.pcb[0].device.host,{library_uuid:'lib',uuid:{uuid:'device'}});
  assert.equal(report.pcb[0].device.source_relation,'equal-uuid');
  assert.equal(report.pcb[0].device.enet_relation,'equal-uuid');
  await assert.rejects(capture(n=>String(n)),/changed/);
  for(const value of [null,'',{},undefined])await assert.rejects(capture(()=>value),/binding/i);
  pair.bindings.schematic[0].symbol=pair.bindings.pcb[0].device;
  assert.throws(()=>compareSourceBindings(pair,...rest),/text/i);
});
test('offline bindings reject omitted units, repeated owners, mixed modes and conflicting identities',async()=>{
  for(const change of [
    p=>p.bindings.schematic.pop(),p=>p.bindings.schematic.fill(p.bindings.schematic[0]),
    p=>p.bindings.pcb[0].designator='U2',p=>p.bindings.pcb[0].device.uuid={uuid:'dev',extra:1},
    p=>p.schematic.instance_pins=[],p=>p.census={},(p,d)=>d.components[0].id='other',
    (p,d,s,parts)=>parts[1].board='other',(p,d,s,parts)=>parts[2].identifiers.unique_id=field('other'),
  ]){
    const args=await bindingSample();
    change(...args);
    assert.throws(()=>compareSourceBindings(...args),/binding|text/i);
  }
});

function compare(change=()=>{},requireFile,requireInstances,censusProject){
  const sample=structuredClone({pads,source,board:netlist({'01':'A',2:'',3:'B'}),sch:netlist({'01':'X',2:'GND',3:'B'}),
    observation:{...page,scope:'enet-context-control-only',board_identity:'host-board-uuid',tab_id:'sch-tab',canvas_consistency:'settled',
      design_write:'not-run',engineering_verified:false,revision_authority:'unknown',enet_page_scope:'unknown',enet_component_count:1}});
  change(sample);
  return compareNetlistPair({...(sample.census?{census:sample.census}:{}),pcb_raw:sample.raw??JSON.stringify(sample.board),
    schematic:{...sample.observation,raw_enet:JSON.stringify(sample.sch)}},sample.pads,page,sample.source,requireFile,requireInstances,censusProject);
}
test('census cannot be smuggled into old modes, omitted or downgraded on replay',()=>{
  assert.throws(()=>compare(x=>x.census={}),/missing census/);
  assert.throws(()=>compare(undefined,false,false,{}),/missing census/);
  const full={...compare(),census:{summary:{pages:1}}};
  const {endpoint_changes,...partial}=full;
  assert.throws(()=>verifyStoredPair(partial,full),/census/);
  assert.throws(()=>verifyStoredPair(compare(),full),/census/);
});
function instances(x){
  const pins=['3','2','01'].map((number,i)=>({primitive_id:'s-p'+i,number,name:i?'':'alias',no_connected:[false,true,null][i]}));
  x.observation.page_component_count=1;
  x.observation.instance_pins=[{primitive_id:'s',unique_id:'id',designator:'U1',subpart_name:'dev.1',pins}];
  x.source.push({board:page.board_uuid,source:{document_type:'SCH_PAGE',document_uuid:page.page_uuid,atom_id:'s',line:50},
    identifiers:structuredClone(x.source[0].identifiers),pins:{state:'observed-part',part_id:'dev.1',
      pins:pins.map((p,i)=>({source:{atom_id:'p'+i},number:field(p.number)}))}});
}
test('instance flags stay distinct from intent, aliases and pad counts survive offline comparison',()=>{
  const a=compare(x=>{
    instances(x);x.observation.instance_pins[0].pins.reverse();
    x.pads.components[0].pads.push({id:'e1p4',number:'01',net:'A'});
  },false,true);
  const {summary,parts:[c]}=a.instance_pins;
  assert.deepEqual(summary,{components:1,pins:3,marked:1,unmarked:1,unknown:1,marked_with_named_net:1,
    name_differences:1,repeated_numbers:0});
  assert.equal(c.source.line,50);assert.equal(c.pins[2].physical_pad_count,2);
  assert.deepEqual(c.pins.map(p=>[p.number,p.no_connected,p.pcb_net,p.intentional_nc]),
    [['3',false,'B','unknown'],['2',true,'','unknown'],['01',null,'A','unknown']]);
  assert.equal(verifyStoredPair(structuredClone(a),a),'endpoint-changes');
  const stale=structuredClone(a);stale.instance_pins.parts[0].pins[0].no_connected=true;
  assert.throws(()=>verifyStoredPair(stale,a));
  const {endpoint_changes,...partial}=a;
  assert.throws(()=>verifyStoredPair(partial,a));
  assert.throws(()=>verifyStoredPair({pcb_sha256:a.pcb.sha256,schematic_sha256:a.schematic.sha256,atomic_snapshot:false},a));
});
test('same-number instance primitives are kept only with distinct template evidence',()=>{
  const a=compare(x=>{
    instances(x);const c=x.observation.instance_pins[0];
    c.pins.push({...c.pins[0],primitive_id:'s-extra',no_connected:null});
    x.source[1].pins.pins.push({source:{atom_id:'extra'},number:field('3')});
  },false,true);
  assert.equal(a.instance_pins.summary.repeated_numbers,1);
  assert.equal(a.instance_pins.summary.pins,4);
  assert.equal(a.schematic.pins,3);
});
test('instance mode rejects scope downgrade, ambiguous ownership, swapped numbers and lost flags',()=>{
  assert.throws(()=>compare(instances));
  assert.throws(()=>compare(undefined,false,true));
  assert.throws(()=>compare(x=>{instances(x);x.observation.netlist_file={};},true,true),/instance observation/);
  for(const mutate of [
    (r,c,x)=>x.source.push(r),(r,c,x)=>{x.observation.page_component_count=0;},
    (r,c,x)=>{x.sch.components.id.pinInfoMap['4']={number:'4',net:'',name:''};},
    r=>{r.board='other';},r=>{r.source.document_uuid='other';},r=>{r.identifiers.device.value='other';},
    r=>{r.identifiers.unique_id.state='ambiguous';},r=>{r.pins.pins[0].number.state='missing';},
    r=>{r.pins.pins[0].source.atom_id='p1';},r=>{r.pins.pins.pop();},
    (r,c)=>{c.designator='U2';},(r,c)=>{c.unique_id='another';},(r,c)=>{c.subpart_name=null;},
    (r,c)=>{c.primitive_id='t';},(r,c)=>{c.pins.pop();},(r,c)=>{c.pins[0].extra=true;},
    (r,c)=>{delete c.pins[0].no_connected;},(r,c)=>{c.pins[0].no_connected=0;},
    (r,c)=>{c.pins[2].number='1';},(r,c)=>{c.pins[0].primitive_id='s-p1';},
    (r,c)=>{c.pins[0].number='2';c.pins[1].number='3';},
  ])assert.throws(()=>compare(x=>{instances(x);mutate(x.source[1],x.observation.instance_pins[0],x);},false,true),mutate.toString());
});
test('endpoint sets are separate from net spelling, explicit blank and physical repeats',()=>{
  const a=compare();assert.equal(a.counts.same_name,1);assert.equal(a.counts.different_name_same_endpoints,1);
  assert.equal(a.counts.blank,1);assert.equal(a.engineering_verified,false);assert.equal(a.atomic_snapshot,false);
  assert.equal(a.differences.find(d=>d.reason==='blank').pcb_net,'');
  assert.equal(compare(x=>{x.sch.components.id.pinInfoMap['3'].net='X';}).counts.different_endpoints,2);
  assert.equal(compare(x=>x.pads.components[0].pads.push({id:'e1p4',number:'01',net:'A'})).counts.repeated_pad,1);
  assert.equal(compare(x=>{x.sch.components.id.props.Designator='U2';}).counts.identity_conflict,3);
});
test('same spelling cannot hide a different endpoint set or PCB-only number on a shared UID',()=>{
  const a=compare(x=>{
    x.board.components.id.pinInfoMap['4']={name:'',number:'4',net:'B'};
    x.pads.components[0].pads.push({id:'e1p4',number:'4',net:'B'});
  });
  assert.equal(a.counts.same_name,1);
  assert.deepEqual(a.same_name_different_endpoints.map(p=>p.number),['3']);
  assert.deepEqual(a.pcb_only_pins.map(p=>[p.number,p.reason]),[['4','missing_number']]);
  assert.deepEqual(a.pcb_only_uids,[]);
});
test('reject ambiguous JSON, unbound owner, pin errors and authority drift',()=>{
  for(const change of [
    x=>{x.raw=JSON.stringify(x.board).replace('"id":{','"id":{},"id":{');},
    x=>{x.board.projectId='wrong';},x=>{x.sch.projectId='wrong';},x=>{x.observation.schematic_uuid='wrong';},
    x=>{x.observation.tab_id=tab_id;},x=>{x.observation.enet_page_scope='page';},x=>{x.observation.engineering_verified=true;},
    x=>{x.observation.enet_component_count=2;},x=>{x.source[0].identifiers.unique_id.state='ambiguous';},
    x=>{x.source[0].identifiers.footprint.value='alt';},x=>{x.source=[];},x=>x.source.push(x.source[0]),
    x=>{delete x.sch.components.id.props['Unique ID'];},x=>{delete x.sch.components.id.pinInfoMap['2'].net;},
    x=>{x.board.components.id.pinInfoMap['01'].number='1';},x=>{x.pads.components[0].pads.pop();},
    x=>{x.pads.components[0].pads[1].net='GND';},x=>{x.pads.components[0].pads[0].number='1';},
  ]) assert.throws(()=>compare(change),change.toString());
});

const endpoint=(number,peer_net)=>({uid:'id',number,designator:'U1',source_pointer:'/components/id/pinInfoMap/'+number,peer_net});
test('membership changes include disjoint same-name nets even without any same-name endpoint',()=>{
  const result=compare(x=>{x.sch=netlist({'01':'B',2:'',3:'A'});});
  assert.deepEqual(result.same_name_different_endpoints,[]);
  assert.deepEqual(result.membership_changes,[
    {net:'A',schematic_count:1,pcb_count:1,schematic_only:[endpoint('3','B')],pcb_only:[endpoint('01','B')]},
    {net:'B',schematic_count:1,pcb_count:1,schematic_only:[endpoint('01','A')],pcb_only:[endpoint('3','A')]},
  ]);
});
test('one-sided nets retain explicit blanks and distinguish missing original pin numbers',()=>{
  const result=compare(x=>{x.sch=netlist({1:'X',2:'GND',3:'B'});});
  assert.deepEqual(result.endpoint_changes.map(p=>[p.number,p.relation,p.schematic_net,p.pcb_net,p.physical_pad_count]),
    [['01','pcb-only',null,'A',1],['1','schematic-only','X',null,null],['2','pcb-blank','GND','',1]]);
  assert.deepEqual(result.membership_changes,[
    {net:'A',schematic_count:0,pcb_count:1,schematic_only:[],pcb_only:[endpoint('01',null)]},
    {net:'GND',schematic_count:1,pcb_count:0,schematic_only:[endpoint('2','')],pcb_only:[]},
    {net:'X',schematic_count:1,pcb_count:0,schematic_only:[endpoint('1',null)],pcb_only:[]},
  ]);
});
test('partial overlap counts the entire net and traces only the additional UID with escaped pointer tokens',()=>{
  const result=compare(x=>{
    x.sch=structuredClone(x.board);
    const extra=netlist({'3':'B','pin/~':'Z'}).components.id;
    Object.assign(extra.props,{'Unique ID':'alt~/id',Designator:'U2'});
    x.sch.components['alt~/id']=extra;
    x.observation.enet_component_count++;
  });
  const member=(number,token)=>({uid:'alt~/id',number,designator:'U2',source_pointer:'/components/alt~0~1id/pinInfoMap/'+token,peer_net:null});
  const missing=result.endpoint_changes.find(p=>p.number==='pin/~');
  assert.equal(missing.schematic,member('pin/~','pin~1~0').source_pointer);
  assert.equal(missing.identity_conflicts,null);
  assert.equal(missing.pcb,null);
  assert.deepEqual(result.membership_changes,[
    {net:'B',schematic_count:2,pcb_count:1,schematic_only:[member('3','3')],pcb_only:[]},
    {net:'Z',schematic_count:1,pcb_count:0,schematic_only:[member('pin/~','pin~1~0')],pcb_only:[]},
  ]);
});
test('equal memberships omit blank nets and repeated physical pads do not multiply logical members',()=>{
  const result=compare(x=>{
    x.sch=structuredClone(x.board);
    x.pads.components[0].pads.push({id:'e1p4',number:'01',net:'A'});
  });
  assert.equal(result.counts.repeated_pad,1);
  assert.deepEqual(result.membership_changes,[]);
});

test('renames require exact membership across all three-pin assignments, including splits and merges',()=>{
  const numbers=['01','2','3'],names=['','A','B'];
  const patterns=names.flatMap(a=>names.flatMap(b=>names.map(c=>[a,b,c])));
  const members=(pins,net)=>numbers.filter((_,i)=>pins[i]===net);
  for(const left of patterns)for(const right of patterns){
    const result=compare(x=>{
      numbers.forEach((n,i)=>{
        x.sch.components.id.pinInfoMap[n].net=left[i];
        x.board.components.id.pinInfoMap[n].net=right[i];
        x.pads.components[0].pads[i].net=right[i];
      });
    });
    const equal=(a,b)=>JSON.stringify(members(left,a))===JSON.stringify(members(right,b));
    const expected=numbers.flatMap((n,i)=>left[i]===right[i]?[]:[[n,left[i],right[i],
      !left[i]?'schematic-blank':!right[i]?'pcb-blank':equal(left[i],right[i])?'same-members':'different-members']]);
    assert.deepEqual(result.endpoint_changes.map(p=>[p.number,p.schematic_net,p.pcb_net,p.relation])
      .sort((a,b)=>a[0].localeCompare(b[0])),expected);
    assert.deepEqual(result.membership_changes.map(c=>c.net),['A','B'].filter(n=>!equal(n,n)));
    const renamed=numbers.filter((_,i)=>left[i]&&right[i]&&left[i]!==right[i]&&equal(left[i],right[i]));
    assert.deepEqual(result.differences.filter(d=>d.reason==='different_name_same_endpoints').map(d=>d.number),renamed);
    const changed=numbers.filter((_,i)=>left[i]&&left[i]===right[i]&&!equal(left[i],right[i]));
    assert.deepEqual(result.same_name_different_endpoints.map(d=>d.number),changed);
  }
});

function envelope(raw){
  const bytes=Buffer.from(raw);
  return {base64:bytes.toString('base64'),size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
}
function compareFile(make,required=true){
  return compare(({observation,sch})=>{observation.netlist_file=make(structuredClone(sch),JSON.stringify(sch));},required);
}
test('a conflicting identity or repeated pad does not hide or multiply a changed logical number',()=>{
  const result=compare(x=>{
    x.sch.components.id.props.Designator='U8';
    x.pads.components[0].pads.push({id:'e1p4',number:'01',net:'A'});
  });
  assert.equal(result.counts.identity_conflict,3);
  assert.equal(result.endpoint_changes.length,2);
  const row=result.endpoint_changes.find(p=>p.number==='01');
  assert.deepEqual(row.identity_conflicts,['Designator']);
  assert.deepEqual([row.schematic_designator,row.pcb_designator,row.physical_pad_count,row.relation,row.intentional_nc],
    ['U8','U1',2,'same-members','unknown']);
});
test('replay recognizes only complete historical field sets and compares every retained value',()=>{
  const current=compare();
  const {endpoint_changes,...membership}=current;
  const {membership_changes,...reverse}=membership;
  const {pcb_only_pins,same_name_different_endpoints,...basic}=reverse;
  const hashes={pcb_sha256:current.pcb.sha256,schematic_sha256:current.schematic.sha256,atomic_snapshot:false};
  for(const [stored,kind] of [[current,'endpoint-changes'],[membership,'membership-changes'],[reverse,'reverse-pins'],
    [basic,'counts-and-differences'],[hashes,'digests-only']]){
    assert.equal(verifyStoredPair(structuredClone(stored),current),kind);
    for(const wrong of [{...stored,atomic_snapshot:true},{...stored,extra:false}])
      assert.throws(()=>verifyStoredPair(wrong,current),/differs/);
  }
  for(const wrong of [{...basic,pcb_only_pins},{...hashes,pcb_sha256:hashes.schematic_sha256},
    {...current,endpoint_changes:[]},{...membership,membership_changes:[]},{...basic,counts:{}}])
    assert.throws(()=>verifyStoredPair(wrong,current),/differs/);
  const file=compareFile((_,raw)=>envelope(raw));
  assert.throws(()=>verifyStoredPair(hashes,file),/differs/);
  assert.throws(()=>verifyStoredPair(basic,file),/differs/);
});
test('file comparison distinguishes byte identity from reordered ENET without upgrading scope',()=>{
  for(const reorder of [false,true]){
    let input;
    const result=compareFile((sch,raw)=>input=envelope(reorder?JSON.stringify(Object.fromEntries(Object.entries(sch).reverse())):raw));
    const file=result.netlist_file;
    assert.equal(file.size,input.size);assert.equal(file.sha256,input.sha256);
    assert.equal(file.byte_equal,!reorder);assert.equal(file.components_equal,true);assert.equal(file.document_equal,true);
    assert.equal(file.atomic_snapshot,false);assert.equal(file.page_scope,'unknown');assert.equal(file.revision_authority,'unknown');
    assert.deepEqual(result.counts,compare().counts);
  }
});
test('file mode cannot silently downgrade and old mode rejects unrequested evidence',()=>{
  assert.throws(()=>compare(undefined,true),/missing ENET file/);
  assert.throws(()=>compareFile((_,raw)=>envelope(raw),false),/Unexpected/);
  assert.equal(Object.hasOwn(compare(),'netlist_file'),false);
});
test('file envelope must bind bounded canonical base64, byte count and digest',()=>{
  for(const change of [
    f=>{f.name='other.enet';},f=>{delete f.size;},f=>{f.size=0;},f=>{f.size=1048577;},f=>{f.size++;},
    f=>{f.sha256='0'.repeat(64);},f=>{f.base64='!'+f.base64.slice(1);},f=>{f.base64+='\n';}
  ])assert.throws(()=>compareFile((_,raw)=>{const f=envelope(raw);change(f);return f;}),change.toString());
  assert.throws(()=>compareFile(()=>null));
  assert.throws(()=>compareFile((_,raw)=>envelope(Buffer.concat([Buffer.from(raw),Buffer.from([0xff])]))),/utf-8/i);
});
test('fresh digest cannot hide duplicate keys, project, component, pin or rule drift',()=>{
  assert.throws(()=>compareFile((_,raw)=>envelope(raw.replace('"id":{','"id":{},"id":{'))));
  for(const change of [
    s=>{s.projectId='f'.repeat(64);},s=>{s.components.id.props.Device='other';},
    s=>{s.components.id.pinInfoMap['01'].net='B';},s=>{s.components.id.pinInfoMap['2'].name='changed';},
    s=>{s.designRule.clearance=1;}
  ])assert.throws(()=>compareFile(s=>{change(s);return envelope(JSON.stringify(s));}),change.toString());
});

const nameId='a'.repeat(32),otherId='b'.repeat(32);
const encodedName=(uuid,name='part')=>JSON.stringify({name,uuid,source:''});
async function nameSample(){
  const {compareBindingNames}=await import('../build/paired-netlists.js');
  const args=await declarationSample(),[project,bindings]=args;
  const [sheet,device]=project.bindings[0].observation.documents;
  device.uuid=nameId;
  for(const [i,row] of bindings.schematic.entries()){
    const line=row.source.line=10+i;
    sheet.atoms.push({type:'COMPONENT',id:row.source.atom_id,line,deleted:false,data:{attrs:{}}});
    Object.assign(row.device,{direct:{state:'empty-reported',value:'',claims:[]},
      host:{uuid:nameId,library_uuid:'lib'},exported:otherId});
  }
  return {args,sheet,read:()=>compareBindingNames(...args)};
}
test('encoded names retain exact unit provenance and local declarations without filling empty bindings',async()=>{
  const {args,sheet,read}=await nameSample();
  Object.assign(sheet.atoms[0].data.attrs,{DeviceName:encodedName(nameId),SymbolName:encodedName('')});
  sheet.atoms.reverse();
  const before=structuredClone(args),view=read(),[first,second]=view.rows;
  assert.deepEqual(args,before);
  assert.deepEqual(JSON.parse(JSON.stringify(view)),view);
  assert.deepEqual([view.inheritance,view.engineering_gate,view.engineering_verified],['not-applied','blocked',false]);
  assert.deepEqual(first.device.source,{...args[1].schematic[0].source,field:'/attrs/DeviceName'});
  assert.equal(first.device.nested_pointer,'/uuid');
  assert.deepEqual([first.device.value,first.device.host_relation,first.device.direct_relation,first.device.enet_relation],
    [nameId,'equal-uuid','unknown','different-uuid']);
  assert.deepEqual([first.symbol.state,first.symbol.value,second.device.state,second.device.value],['empty',null,'missing',null]);
  assert.deepEqual(view.summary,{fields:6,missing:4,empty:1,invalid:0,explicit:1,host_equal:1,host_different:0,direct_unresolved_host_equal:1});
  assert.equal(view.device_name_declarations.length,1);
  const [local]=view.device_name_declarations;
  assert.deepEqual([local.source.atom_id,local.device_document.document_uuid,local.symbol.target.state],['s1',nameId,'observed']);
});
test('name candidates keep ambiguous META and wrong document types unresolved',async()=>{
  const {args,sheet,read}=await nameSample(),device=args[0].bindings[0].observation.documents[1];
  sheet.atoms[0].data.attrs.DeviceName=encodedName(nameId);
  args[1].schematic[0].device.host.uuid='unresolved';
  device.atoms.push({...device.atoms[0],id:'second',line:4});
  let view=read();
  assert.equal(view.rows[0].device.host_relation,'unknown');
  assert.equal(view.device_name_declarations[0].footprint.state,'ambiguous');
  device.doc_type='SYMBOL';
  view=read();
  assert.equal(view.device_name_declarations[0].footprint.state,'device-unresolved');
  assert.equal(view.device_name_declarations[0].symbol.target.state,'unknown');
});
test('paired replay rejects invalid JS options before touching either run',async()=>{
  const {observeNativeE5Pair}=await import('../build/native-e5-endpoint-readback.js');
  for(const option of [null,'declarations',1,{},'']){
    await assert.rejects(observeNativeE5Pair('','',option),/Unsupported binding replay option/);
  }
});
test('symbol and footprint names compare each reported identity independently',async()=>{
  const {args,sheet,read}=await nameSample(),unit=args[1].schematic[1];
  Object.assign(sheet.atoms[1].data.attrs,{SymbolName:encodedName(otherId),FootprintName:encodedName(nameId)});
  Object.assign(unit.symbol,{host:{uuid:nameId,library_uuid:'lib'},direct:{state:'explicit',value:otherId,claims:[]},exported:null});
  Object.assign(unit.footprint,{host:null,direct:{state:'explicit',value:otherId,claims:[]},exported:nameId});
  const {rows,summary}=read(),{symbol,footprint}=rows[1];
  assert.deepEqual([symbol.source.field,symbol.host_relation,symbol.direct_relation,symbol.enet_relation],
    ['/attrs/SymbolName','different-uuid','equal-uuid','unknown']);
  assert.deepEqual([footprint.source.field,footprint.host_relation,footprint.direct_relation,footprint.enet_relation],
    ['/attrs/FootprintName','unknown','different-uuid','equal-uuid']);
  assert.equal(summary.host_different,1);
});
test('invalid or ambiguous encoded attributes cannot supply a device candidate',async()=>{
  const {sheet,read}=await nameSample(),data=sheet.atoms[0].data;
  for(const value of [null,{},[],false,42,'','{','null','[]','{}',encodedName(42),encodedName(null),
    encodedName(nameId.toUpperCase()),encodedName(nameId.slice(1)),encodedName(nameId+'0'),encodedName('z'.repeat(32)),
    '{"uuid":"","uuid":"'+nameId+'"}','{"u\\u0075id":"","uuid":"'+nameId+'"}']){
    data.attrs.DeviceName=value;
    const {rows,device_name_declarations}=read(),field=rows[0].device;
    assert.deepEqual([field.state,field.value,field.host_relation,device_name_declarations.length],
      ['invalid',null,'unknown',0],JSON.stringify(value));
  }
  for(const attrs of [null,[],true,'{}']){
    data.attrs=attrs;
    assert.equal(read().summary.invalid,3);
  }
  delete data.attrs;
  assert.equal(read().summary.missing,6);
});
test('encoded name size limit counts UTF-8 bytes including nested JSON',async()=>{
  const {sheet,read}=await nameSample(),attrs=sheet.atoms[0].data.attrs;
  const raw=encodedName(nameId,'元件'.repeat(600));
  attrs.DeviceName=raw+' '.repeat(4096-Buffer.byteLength(raw));
  assert.equal(read().rows[0].device.state,'explicit');
  attrs.DeviceName+=' ';
  assert.equal(read().rows[0].device.state,'invalid');
});
test('encoded names reject stale, deleted, duplicate or unrelated component locators',async()=>{
  for(const change of [
    (a)=>a.id='foreign',a=>a.line++,a=>a.deleted=true,a=>a.type='ATTR',
    (a,sheet)=>sheet.atoms.push(structuredClone(a)),(_,sheet)=>sheet.atoms.pop(),
    (_,sheet,bindings)=>bindings.schematic[1].source=bindings.schematic[0].source,
    (_,sheet,bindings)=>bindings.schematic[1].source.sha256='f'.repeat(64)
  ]){
    const {args,sheet,read}=await nameSample();
    change(sheet.atoms[0],sheet,args[1]);
    assert.throws(read,/locator mismatch|Ambiguous page atom|identity mismatch/,change.toString());
  }
});
