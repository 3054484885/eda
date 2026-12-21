import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {prepareModuleSourcePlan} from '../build/module-source-plan.js';
const {placeOwnedSourceComponents,verifyOwnedSourcePlacement}=createRequire(import.meta.url)('../build/owned-source-place.cjs');
const {runOwnedSourceAssembly}=createRequire(import.meta.url)('../build/owned-source-assembly.cjs');
const {runOwnedSourceConnection}=createRequire(import.meta.url)('../build/owned-source-workflow.cjs');
const {connectOwnedSourcePins,verifyOwnedSourceConnection}=createRequire(import.meta.url)('../build/owned-source-connect.cjs');
const {planOwnedSourceModule,resolveOwnedExistingComponents}=createRequire(import.meta.url)('../build/owned-module-plan.cjs');
const {verifyOwnedModuleConnections}=createRequire(import.meta.url)('../build/owned-module-verify.cjs');
const clone=v=>JSON.parse(JSON.stringify(v));
function fixture(){
 const doc={uuid:'page',parentProjectUuid:'a'.repeat(64),tabId:'tab',documentType:1};
 const canvas={uniqueId:'old',primitiveId:'oldprim',designator:'R1',component:{uuid:'b'.repeat(16),libraryUuid:'c'.repeat(32),name:'resistor'},
  x:100,y:100,rotation:90,mirror:false,subPartName:'resistor.1'};
 const source={...canvas,properties:{Device:canvas.component.uuid,'Unique ID':'old'},pins:[{pinNumber:'1',pinName:'A',x:100,y:80},{pinNumber:'2',pinName:'B',x:100,y:120}]};
 const net={projectId:doc.parentProjectUuid,components:{old:{props:{Device:canvas.component.uuid,Designator:'R1','Unique ID':'old'},
  pinInfoMap:{'1':{number:'1',name:'A',net:'VDD'},'2':{number:'2',name:'B',net:'GND'}}}}};
 const before={after:doc,components:[canvas],netlist:JSON.stringify(net),project:{data:[{itemType:'Board',schematic:{name:'sch',page:[{uuid:'page',name:'p'}]}}]}};
 const context={projectId:doc.parentProjectUuid,pageId:doc.uuid,schematicName:'sch',pageName:'p'};
 const template={designator:'R1',uniqueId:'old',deviceUuid:canvas.component.uuid,libraryUuid:canvas.component.libraryUuid,name:'resistor',subPartName:'resistor.1'};
 const request={context,placements:[{componentId:'part',designator:'R9',template,x:300,y:200}]};
 const calls=[];let added;
 const api={dmt_SelectControl:{getCurrentDocumentInfo:async()=>clone(doc)},sch_SourcePrimitiveComponent:{
  get:async p=>p.designator==='R1'?{ok:true,value:clone(source)}:{ok:true,value:clone(added)},
  add:async p=>{calls.push(clone(p));added={...clone(source),primitiveId:'newprim',designator:p.designator,x:p.x,y:p.y,
   properties:{...clone(source.properties),...p.properties,Device:canvas.component.uuid,'Unique ID':'new'},pins:source.pins.map(pin=>({...pin,x:pin.x+p.x-100,y:pin.y+p.y-100}))};return {ok:true,value:{primitiveId:'newprim',designator:p.designator}};}},
  sch_SourceDocument:{getPersistState:async()=>({ok:true,value:{isFolder:true,pendingDocs:[],pendingManifest:false}}),waitForPersistReady:async()=>({ok:true,value:{pendingDocs:[]}})},
  sch_Document:{waitForAllDocsConsistent:async()=>({ok:true})},sch_PrimitiveWire:{getAll:async()=>[]},sch_Drc:{check:async()=>[]}};
 const after=()=>{const a=clone(before);a.components.push({...clone(canvas),uniqueId:'new',primitiveId:'newprim',designator:'R9',x:300,y:200});
  const n=clone(net);n.components.new={props:{Device:canvas.component.uuid,Designator:'R9','Unique ID':'new'},pinInfoMap:{'1':{number:'1',name:'A',net:''},'2':{number:'2',name:'B',net:''}}};a.netlist=JSON.stringify(n);return a;};
 return {api,before,request,calls,after,source};
}
test('explicit designator and complete translated pins; reserved properties never sent',async()=>{
 const f=fixture(),r=await placeOwnedSourceComponents(f.api,f.before,f.request);
 assert.equal(r.status,'source-placement-pending-fresh-verification');assert.equal(f.calls.length,1);
 assert.equal(f.calls[0].designator,'R9');assert.equal(f.calls[0].libraryUuid,f.request.context.projectId);
 assert.equal(f.calls[0].rotation,90);assert.equal(f.calls[0].properties.Designator,'R9');
 assert.equal('Device' in f.calls[0].properties,false);assert.equal('Unique ID' in f.calls[0].properties,false);
 assert.deepEqual(r.plan[0].pins.map(p=>[p.pinNumber,p.x,p.y]),[['1',300,180],['2',300,220]]);
 assert.equal(verifyOwnedSourcePlacement(f.before,f.after(),[],[],r).status,'placement-whole-baseline-matched');
});
test('entire placement batch validates before first write',async()=>{
 for(const alter of [p=>p.designator='R1',p=>p.x=1,p=>p.properties={Value:'1k'},p=>p.template.deviceUuid='wrong']){
  const f=fixture(),p=clone(f.request.placements[0]);p.componentId='second';p.designator='R10';alter(p);f.request.placements.push(p);
  const r=await placeOwnedSourceComponents(f.api,f.before,f.request);assert.equal(r.mutation_state,'not-started');assert.equal(f.calls.length,0);assert.ok(r.error);
 }
});
test('preflight cannot write and rejects false-like non-booleans',async()=>{
 const f=fixture();let r=await placeOwnedSourceComponents(f.api,f.before,{...f.request,preflightOnly:true});
 assert.equal(r.status,'source-placement-preflight-matched');assert.equal(f.calls.length,0);
 r=await placeOwnedSourceComponents(f.api,f.before,{...f.request,preflightOnly:'false'});assert.ok(r.error);assert.equal(f.calls.length,0);
});
test('source pin ambiguity and changed document reject before creation',async()=>{
 for(const change of [f=>f.source.pins.push(clone(f.source.pins[0])),f=>f.api.dmt_SelectControl.getCurrentDocumentInfo=async()=>({})]){
  const f=fixture();change(f);const r=await placeOwnedSourceComponents(f.api,f.before,f.request);assert.equal(r.mutation_state,'not-started');assert.equal(f.calls.length,0);
 }
});
test('wrong created designator, pin geometry and persistence failure stay unknown without replay',async()=>{
 for(const change of [f=>{const add=f.api.sch_SourcePrimitiveComponent.add;f.api.sch_SourcePrimitiveComponent.add=async p=>{const r=await add(p);r.value.designator='R2';return r;};},
  f=>{const get=f.api.sch_SourcePrimitiveComponent.get;f.api.sch_SourcePrimitiveComponent.get=async p=>{const r=await get(p);if(p.designator==='R9')r.value.pins[0].x+=5;return r;};},
  f=>f.api.sch_SourceDocument.waitForPersistReady=async()=>({ok:true,value:{pendingDocs:['busy']}}),
  f=>f.api.sch_SourceDocument.getPersistState=async()=>({ok:true,value:{isFolder:true,pendingDocs:[],pendingManifest:true}})]){
  const f=fixture();change(f);const r=await placeOwnedSourceComponents(f.api,f.before,f.request);assert.equal(r.mutation_state,'unknown');assert.equal(f.calls.length,1);assert.equal(r.status,'incomplete');
 }
});
test('original nets, extra parts, wrong target library and unintended wire changes cannot be rebased',async()=>{
 const f=fixture(),p=await placeOwnedSourceComponents(f.api,f.before,f.request);
 for(const alter of [a=>{const n=JSON.parse(a.netlist);n.components.old.pinInfoMap['1'].net='WRONG';a.netlist=JSON.stringify(n);},
  a=>a.components.push({...a.components[1],uniqueId:'extra'}),a=>a.components[1].component.libraryUuid='other',
  a=>{const n=JSON.parse(a.netlist);n.components.new.pinInfoMap['2'].net='VDD';a.netlist=JSON.stringify(n);}]){
  const a=f.after();alter(a);assert.throws(()=>verifyOwnedSourcePlacement(f.before,a,[],[],p));
 }
 assert.throws(()=>verifyOwnedSourcePlacement(f.before,f.after(),[],[{primitiveId:'unexpected'}],p),/Wire changed/);
 const a=f.after();a.components.reverse();assert.equal(verifyOwnedSourcePlacement(f.before,a,[],[],p).status,'placement-whole-baseline-matched');
});
function assemblyFixture(){
 const f=fixture();let reads=0;const trace=[];
 const module={...f.request,candidate:{connectivity:{nets:[],components:[{id:'part',ref:'R9',device:{deviceUuid:f.request.placements[0].template.deviceUuid,libraryUuid:f.request.placements[0].template.libraryUuid}}]}},routes:[]};
 const helpers={read:async()=>{reads++;return reads===1?clone(f.before):f.after();},place:placeOwnedSourceComponents,verifyPlacement:verifyOwnedSourcePlacement,
  prepare:()=>{trace.push('prepare-all');return {};},runConnections:async(a,q,read)=>{trace.push('connections');const b=await read(a,q.page);return {status:'module-persisted-drc-findings',saved:true,closed:true,before:b,baseline_wires:[],drc_passed:false,drc:[{}]};}};
 return {...f,module,helpers,trace,req:{schema_version:1,page:{project_uuid:f.request.context.projectId,page_uuid:'page'},module}};
}
test('assembly preflights routes before creation and retains original placement baseline through connection executor',async()=>{
 const f=assemblyFixture(),r=await runOwnedSourceAssembly(f.api,f.req,f.helpers);
 assert.equal(r.status,'assembly-persisted-drc-findings');assert.equal(f.calls.length,1);assert.deepEqual(f.trace,['prepare-all','connections']);
 assert.equal(r.original.components.length,1);assert.equal(r.connection.before.components.length,2);
});
test('invalid complete route plan rejects before placement; placement side effects block connection',async()=>{
 let f=assemblyFixture();f.helpers.prepare=()=>{throw Error('disconnected net');};let r=await runOwnedSourceAssembly(f.api,f.req,f.helpers);
 assert.equal(r.mutation_state,'not-started');assert.equal(f.calls.length,0);
 f=assemblyFixture();const read=f.helpers.read;f.helpers.read=async(...a)=>{const b=await read(...a);if(b.components.length===2)b.components[0].x=999;return b;};
 r=await runOwnedSourceAssembly(f.api,f.req,f.helpers);assert.equal(r.mutation_state,'unknown');assert.equal(f.trace.includes('connections'),false);
});
test('changed first connection baseline cannot start connection writes; missing wrapped read cannot pass',async()=>{
 for(const skipRead of [false,true]){
  const f=assemblyFixture();let count=0;const read=f.helpers.read;f.helpers.read=async(...a)=>{const b=await read(...a);if(++count===3)b.components[1].x+=5;return b;};
  if(skipRead)f.helpers.runConnections=async()=>({status:'module-persisted-drc-clean',saved:true,closed:true});
  const r=await runOwnedSourceAssembly(f.api,f.req,f.helpers);assert.equal(r.status,'incomplete');assert.equal(r.mutation_state,'unknown');assert.ok(r.error);
 }
});
test('fresh Value, footprint, symbol, pin names and canvas BOM drift are rejected before connection baseline',async()=>{
 const f=fixture();f.source.properties={...f.source.properties,Value:'1k',Footprint:'foot',Symbol:'sym','Add into BOM':'yes'};
 f.before.components[0].footprint={uuid:'foot',libraryUuid:'c'.repeat(32)};f.before.components[0].symbol={uuid:'sym',libraryUuid:'c'.repeat(32)};
 const p=await placeOwnedSourceComponents(f.api,f.before,f.request);assert.equal(p.status,'source-placement-pending-fresh-verification');
 const good=f.after();good.components[1].addIntoBom=true;good.components[1].otherProperty={Value:'1k'};
 const n=JSON.parse(good.netlist);Object.assign(n.components.new.props,{Value:'1k',Footprint:'foot',Symbol:'sym','Add into BOM':'yes'});good.netlist=JSON.stringify(n);
 assert.equal(verifyOwnedSourcePlacement(f.before,good,[],[],p).status,'placement-whole-baseline-matched');
 for(const alter of [a=>{const n=JSON.parse(a.netlist);n.components.new.props.Value='999k';a.netlist=JSON.stringify(n);},
  a=>a.components[1].footprint.uuid='WRONG',a=>a.components[1].symbol.uuid='WRONG',a=>a.components[1].addIntoBom=false,a=>a.components[1].otherProperty.Value='999k',
  a=>{const n=JSON.parse(a.netlist);n.components.new.pinInfoMap['1'].name='WRONG';a.netlist=JSON.stringify(n);}]){
  const a=clone(good);alter(a);assert.throws(()=>verifyOwnedSourcePlacement(f.before,a,[],[],p));
 }
 assert.equal(p.plan[0].add.properties.Value,'1k');assert.equal('Footprint' in p.plan[0].add.properties,false);
});
test('known target net collision is rejected before any part is created',async()=>{
 const f=assemblyFixture();f.module.candidate.connectivity.nets=[{name:'VDD'}];const r=await runOwnedSourceAssembly(f.api,f.req,f.helpers);
 assert.equal(r.mutation_state,'not-started');assert.equal(f.calls.length,0);assert.match(r.error,/conflicts/);
});
test('existing bindings require exact fresh complete and unconnected pin identities',async()=>{
 const f=fixture(),n=JSON.parse(f.before.netlist);for(const p of Object.values(n.components.old.pinInfoMap))p.net='';f.before.netlist=JSON.stringify(n);
 const c={connectivity:{components:[{id:'existing',ref:'R1',device:{deviceUuid:f.source.properties.Device,libraryUuid:f.before.components[0].component.libraryUuid},
  pins:f.source.pins.map(p=>({number:p.pinNumber,name:p.pinName}))}]}};
 const resolve=(b=f.before,can=c)=>resolveOwnedExistingComponents(f.api,b,f.request.context,can,[]);
 assert.equal((await resolve())[0].source.properties['Unique ID'],'old');assert.equal(f.calls.length,0);
 for(const change of [x=>x.connectivity.components[0].pins.pop(),x=>x.connectivity.components[0].pins[0].name='wrong',x=>x.connectivity.components[0].device.libraryUuid='wrong']){
  const bad=clone(c);change(bad);await assert.rejects(resolve(f.before,bad));
 }
 const bad=clone(f.before),occupied=JSON.parse(bad.netlist);occupied.components.old.pinInfoMap['1'].net='VDD';bad.netlist=JSON.stringify(occupied);
 await assert.rejects(resolve(bad),/unconnected/);
});
test('actual prepare/place/plan/connect/verify/workflow compose through save and reopened full read',async()=>{
 for (const existing of [false,true]) {
 const f=fixture(),state=clone(f.before),sources=new Map([['R1',clone(f.source)]]),wires=[],actions=[];
 const net=JSON.parse(state.netlist);
 if(existing)for(const p of Object.values(net.components.old.pinInfoMap))p.net='';
 f.api.sch_SourcePrimitiveComponent.get=async p=>({ok:true,value:clone(sources.get(p.designator))});
 f.api.sch_SourcePrimitiveComponent.add=async p=>{
  actions.push('add');const id='new'+sources.size,primitiveId='primitive'+id;
  const s={...clone(f.source),primitiveId,designator:p.designator,x:p.x,y:p.y,properties:{...p.properties,Device:f.source.properties.Device,'Unique ID':id},
   pins:f.source.pins.map(pin=>({...pin,x:pin.x+p.x-f.source.x,y:pin.y+p.y-f.source.y}))};sources.set(p.designator,s);
  state.components.push({...clone(f.before.components[0]),uniqueId:id,primitiveId,designator:p.designator,x:p.x,y:p.y});
  net.components[id]={props:clone(s.properties),pinInfoMap:Object.fromEntries(s.pins.map(pin=>[pin.pinNumber,{number:pin.pinNumber,name:pin.pinName,net:''}]))};
  return {ok:true,value:{primitiveId,designator:p.designator}};
 };
 f.api.sch_SourcePrimitiveWire={add:async p=>{
  actions.push('wire');const primitiveId='wire'+wires.length,line=p.line.slice(1).flatMap((point,i)=>[...p.line[i],...point]);
  wires.push({primitiveId,line,net:p.net});
  for(const s of sources.values())for(const pin of s.pins)if([p.line[0],p.line.at(-1)].some(point=>point[0]===pin.x&&point[1]===pin.y))net.components[s.properties['Unique ID']].pinInfoMap[pin.pinNumber].net=p.net;
  return {ok:true,value:{primitiveId,net:p.net}};
 }};
 f.api.sch_PrimitiveWire.getAll=async()=>clone(wires);
 f.api.sch_Document.save=async()=>{actions.push('save');return true;};
 f.api.dmt_EditorControl={closeDocument:async()=>{actions.push('close');return true;}};
 f.api.sch_Drc.check=async(_a,_b,details)=>details?[]:true;
 const read=async()=>({...clone(state),netlist:JSON.stringify(net)});
 const placements=[clone(f.request.placements[0]),{...clone(f.request.placements[0]),componentId:'other',designator:'R10',x:500}];
 if(existing)placements.pop();
 const components=placements.map(p=>({id:p.componentId,ref:p.designator,device:{deviceUuid:p.template.deviceUuid,libraryUuid:p.template.libraryUuid},pins:[{number:'1',name:'A'},{number:'2',name:'B'}]}));
 if(existing)components.push({id:'other',ref:'R1',device:{deviceUuid:f.source.properties.Device,libraryUuid:f.before.components[0].component.libraryUuid},pins:[{number:'1',name:'A'},{number:'2',name:'B'}]});
 const nets=[{id:'na',name:'MOD_A'},{id:'nb',name:'MOD_B'}];
 const candidate={connectivity:{schemaVersion:'1.4',projectId:f.request.context.projectId,documentId:'page',components,nets,
  connections:components.flatMap(c=>c.pins.map((p,i)=>({kind:'pin_net',componentId:c.id,pinNumber:p.number,netId:nets[i].id})))},provenance:{boundary_ports:[]}};
 const routes=nets.map((n,i)=>({netId:n.id,from:{componentId:'part',pin:String(i+1)},to:{componentId:'other',pin:String(i+1)},points:existing?[[300,i===0?180:220],[100,i===0?180:220],[100,i===0?80:120]]:[[300,i===0?180:220],[500,i===0?180:220]]}));
 const helpers={read,place:placeOwnedSourceComponents,verifyPlacement:verifyOwnedSourcePlacement,prepare:prepareModuleSourcePlan,resolveExisting:resolveOwnedExistingComponents,
  runConnections:(api,request,read)=>runOwnedSourceConnection(api,request,{read,connect:connectOwnedSourcePins,verify:verifyOwnedSourceConnection,
   verifyModule:verifyOwnedModuleConnections,planModule:(a,b,r)=>planOwnedSourceModule(a,b,r,prepareModuleSourcePlan)})};
 const result=await runOwnedSourceAssembly(f.api,{schema_version:1,page:{project_uuid:f.request.context.projectId,page_uuid:'page'},
  module:{context:f.request.context,placements,candidate,routes}},helpers);
 assert.equal(result.status,'assembly-persisted-drc-clean',JSON.stringify(result));
 assert.deepEqual(actions,existing?['add','wire','wire','save','close']:['add','add','wire','wire','save','close']);
 assert.equal(result.original.components.length,1);assert.equal(result.connection.reopened.components.length,existing?2:3);
 assert.equal(result.connection.reopened_check.status,'module-pin-nets-and-all-wires-matched');
 if(!existing)assert.deepEqual(net.components.old.pinInfoMap,JSON.parse(f.before.netlist).components.old.pinInfoMap);
 else assert.equal(net.components.old.pinInfoMap['1'].net,'MOD_A');
 }
});
