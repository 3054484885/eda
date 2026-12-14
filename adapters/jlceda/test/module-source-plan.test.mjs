import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {prepareModuleSourcePlan as prepare} from '../build/module-source-plan.js';
const {verifyOwnedModuleConnections:verify}=createRequire(import.meta.url)('../build/owned-module-verify.cjs');
function fixture(){
 const context={projectId:'a'.repeat(64),pageId:'page',schematicName:'S',pageName:'P'};
 const components=[1,2,3,4].map(i=>({id:'c'+i,ref:'R'+i,device:{deviceUuid:'d'.repeat(32),libraryUuid:'b'.repeat(32)},
  pins:[{number:'1',name:'1'},{number:'2',name:'2',connectionState:'unconnected'}]}));
 const candidate={connectivity:{schemaVersion:'1.4',projectId:context.projectId,documentId:context.pageId,components,
  nets:[{id:'n',name:'SIGNAL'}],connections:components.map(c=>({componentId:c.id,pinNumber:'1',netId:'n',kind:'pin_net'}))},provenance:{boundary_ports:[]}};
 const bindings=components.map((c,i)=>({componentId:c.id,source:{primitiveId:'primitive'+i,designator:c.ref,
  properties:{Device:c.device.deviceUuid,'Unique ID':'gge'+i},pins:[{pinNumber:'1',x:i*100,y:0},{pinNumber:'2',x:i*100,y:50}]}}));
 const route=(i,j)=>({netId:'n',from:{componentId:'c'+i,pin:'1'},to:{componentId:'c'+j,pin:'1'},points:[[(i-1)*100,0],[(j-1)*100,0]]});
 const routes=[route(1,2),route(2,3),route(3,4)];
 return {candidate,bindings,routes,context,route};
}
test('whole module maps exact Source instances, complete pin intent and connected route graph',()=>{
 const f=fixture(),original=JSON.stringify(f),p=prepare(f.candidate,f.bindings,f.routes,f.context);
 assert.equal(p.connections.length,3);assert.equal(p.pinIntents.length,8);assert.equal(p.write_authorized,false);
 assert.equal(p.connections[2].to.uniqueId,'gge3');assert.equal(p.pinIntents[1].net,'');
 p.connections[0].points[0][0]=999;assert.equal(JSON.stringify(f),original);
});
test('touching every pin in two disconnected islands is rejected',()=>{
 const f=fixture();f.routes=[f.route(1,2),f.route(3,4)];assert.throws(()=>prepare(f.candidate,f.bindings,f.routes,f.context),/Disconnected/);
});
test('missing pins, identity drift, duplicate instances and wrong targets are rejected',()=>{
 for(const alter of [f=>f.bindings[0].source.pins.pop(),f=>f.bindings[0].source.properties.Device='wrong',
  f=>f.bindings[1].source.properties['Unique ID']='gge0',f=>f.context.pageId='other',
  f=>f.candidate.connectivity.components[0].pins[1]={number:'2',name:'2'},
  f=>f.candidate.connectivity.connections.push(f.candidate.connectivity.connections[0])]){
  const f=fixture();alter(f);assert.throws(()=>prepare(f.candidate,f.bindings,f.routes,f.context));
 }
});
test('unsupported boundary, NC, net spellings and invalid routes fail explicitly',()=>{
 for(const alter of [f=>f.candidate.provenance.boundary_ports.push({netId:'n'}),
  f=>f.candidate.connectivity.components[0].pins[1].noConnected=true,f=>f.candidate.connectivity.nets[0].name='mixed-case',
  f=>f.routes[0].points[0][0]=5,f=>f.routes[0].points.splice(1,0,[50,25]),
  f=>f.routes.push(f.route(2,1)),f=>f.routes[0].to.pin='2']){
  const f=fixture();alter(f);assert.throws(()=>prepare(f.candidate,f.bindings,f.routes,f.context));
 }
});
function observed(){
 const f=fixture(),plan=prepare(f.candidate,f.bindings,f.routes,f.context);
 const components=Object.fromEntries(f.bindings.map(b=>[b.source.properties['Unique ID'],{
  props:{Device:b.source.properties.Device,Designator:b.source.designator},
  pinInfoMap:{'1':{number:'1',name:'1',net:''},'2':{number:'2',name:'2',net:''}}}]));
 const before={components:f.bindings.map(b=>({uniqueId:b.source.properties['Unique ID'],x:b.source.pins[0].x})),
  netlist:JSON.stringify({projectId:f.context.projectId,components})};
 const after=structuredClone(before),n=JSON.parse(after.netlist);
 for(const p of plan.pinIntents)n.components[p.uniqueId].pinInfoMap[p.pin].net=p.net;
 after.netlist=JSON.stringify(n);
 const oldWires=[{primitiveId:'old',net:'OLD',line:[0,100,100,100]}];
 const wireIds=['w1','w2','w3'],newWires=[...structuredClone(oldWires),...plan.connections.map((c,i)=>({
  primitiveId:wireIds[i],net:c.net,line:c.points.flat()}))];
 return {before,after,oldWires,newWires,plan,wireIds};
}
const check=f=>verify(f.before,f.after,f.oldWires,f.newWires,f.plan,f.wireIds);
test('batch acceptance checks every final pin and old/new wire against one original baseline',()=>{
 assert.equal(check(observed()).status,'module-pin-nets-and-all-wires-matched');
 const reordered=observed();reordered.after.components.reverse();assert.equal(check(reordered).status,'module-pin-nets-and-all-wires-matched');
 reordered.after.components.push(reordered.after.components[0]);assert.throws(()=>check(reordered),/Duplicate/);
});
test('later corruption of first connection, untouched pin or old wire cannot hide in rolling baselines',()=>{
 for(const alter of [f=>{const n=JSON.parse(f.after.netlist);n.components.gge0.pinInfoMap['1'].net='BROKEN';f.after.netlist=JSON.stringify(n);},
  f=>{const n=JSON.parse(f.after.netlist);n.components.gge0.pinInfoMap['2'].net='SIGNAL';f.after.netlist=JSON.stringify(n);},
  f=>f.newWires[0].line.push(100,100,200,100),f=>f.newWires[1].line.push(0,0,0,50),
  f=>f.newWires.push({primitiveId:'extra',net:'X',line:[0,0,5,0]}),f=>f.wireIds[1]='w1',
  f=>f.plan.pinIntents.pop(),f=>f.plan.pinIntents[0].uniqueId='missing']){
  const f=observed();alter(f);assert.throws(()=>check(f));
 }
});
test('same named foreign-net members are not silently adopted as a closed module',()=>{
 const f=observed();for(const snapshot of [f.before,f.after]){
  const n=JSON.parse(snapshot.netlist);n.components.foreign={props:{Device:'x',Designator:'U1'},pinInfoMap:{'1':{number:'1',name:'P',net:'SIGNAL'}}};
  snapshot.netlist=JSON.stringify(n);
 }
 assert.throws(()=>check(f),/external net member/);
});
test('whole-module preflight rejects implicit reassignment of an already connected pin',()=>{
 const f=observed();const n=JSON.parse(f.before.netlist);n.components.gge0.pinInfoMap['1'].net='FOREIGN';
 f.before.netlist=JSON.stringify(n);
 assert.throws(()=>verify(f.before,f.before,f.oldWires,f.oldWires,f.plan,[],true),/explicit remapping/);
 const clean=observed();assert.equal(verify(clean.before,clean.before,clean.oldWires,clean.oldWires,clean.plan,[],true).status,
  'module-baseline-pin-coverage-matched');
});

function boundaryFixture(){
 const f=fixture();
 f.candidate.provenance.boundary_ports=[{netId:'n',name:'SIGNAL',external_pins:[{sourceRef:'J1',pin:'1'}]}];
 f.boundaries=[{mode:'existing-pin',netId:'n',targetNet:'INPUT',anchor:{primitiveId:'foreign-primitive',
  uniqueId:'foreign-uid',designator:'J8',device:'device',libraryUuid:'library',pin:'2',x:400,y:0}}];
 f.routes.push({netId:'n',from:{componentId:'c4',pin:'1'},to:{boundaryNetId:'n'},points:[[300,0],[400,0]]});
 return f;
}
const boundaryPlan=f=>prepare(f.candidate,f.bindings,f.routes,f.context,f.boundaries);
test('explicit existing-pin binding renames the full route graph and retains historical members as evidence only',()=>{
 const f=boundaryFixture(),p=boundaryPlan(f);
 assert.deepEqual(p.connections.at(-1).to,{uniqueId:'foreign-uid',designator:'J8',device:'device',pin:'2'});
 assert.ok(p.connections.every(c=>c.net==='INPUT'));
 assert.ok(p.pinIntents.filter(x=>x.net).every(x=>x.net==='INPUT' && x.uniqueId!=='foreign-uid'));
 assert.deepEqual(p.boundaryBindings[0].sourcePort.external_pins,[{sourceRef:'J1',pin:'1'}]);
 assert.equal(p.write_authorized,false);
 p.boundaryBindings[0].sourcePort.external_pins[0].pin='changed';
 assert.equal(f.candidate.provenance.boundary_ports[0].external_pins[0].pin,'1');
});
test('a single module pin requires an actual planned segment to its declared anchor',()=>{
 const f=boundaryFixture();
 f.candidate.connectivity.components=f.candidate.connectivity.components.slice(-1);
 f.candidate.connectivity.connections=f.candidate.connectivity.connections.slice(-1);
 f.bindings=f.bindings.slice(-1);f.routes=f.routes.slice(-1);
 assert.equal(boundaryPlan(f).connections.length,1);
 f.routes=[];assert.throws(()=>boundaryPlan(f),/exactly one explicit route/);
});
test('boundary graph rejects absent, wrong, stale, duplicated and implicit bindings',()=>{
 for(const [alter,error] of [
  [f=>{f.boundaries=[];},/one explicit binding/],
  [f=>{f.boundaries[0].mode='hierarchical';},/port or mode/],
  [f=>{f.boundaries[0].anchor.uniqueId='gge0';},/module-owned/],
  [f=>{f.boundaries[0].anchor.x=405;},/geometry mismatch/],
  [f=>{f.routes.at(-1).to={boundaryNetId:'other'};},/explicit route boundary/],
  [f=>{f.routes.pop();},/exactly one explicit route/],
  [f=>{f.routes.push({netId:'n',from:{componentId:'c3',pin:'1'},to:{boundaryNetId:'n'},points:[[200,0],[400,0]]});},/exactly one explicit route/],
  [f=>{f.candidate.connectivity.nets.push({id:'other',name:'INPUT'});},/Duplicate effective target net name/],
  [f=>{f.candidate.provenance.boundary_ports.push({...f.candidate.provenance.boundary_ports[0]});f.boundaries.push({...f.boundaries[0]});},/Duplicate boundary port/],
 ]){ const f=boundaryFixture();alter(f);assert.throws(()=>boundaryPlan(f),error); }
});

const {resolveOwnedBoundaryBindings:resolveBoundary,verifyOwnedBoundaryRoutePins:verifyRoutePins}=createRequire(import.meta.url)('../build/owned-module-plan.cjs');
function boundaryObserved(){
 const f=boundaryFixture(), anchor=f.boundaries[0].anchor, plan=boundaryPlan(f);
 const before={after:{uuid:f.context.pageId,parentProjectUuid:f.context.projectId},
  components:[...f.bindings.map(b=>({uniqueId:b.source.properties['Unique ID']})),{uniqueId:anchor.uniqueId,
   designator:anchor.designator,primitiveId:anchor.primitiveId,component:{uuid:anchor.device,libraryUuid:anchor.libraryUuid},x:400,y:0,rotation:0,mirror:false}]};
 const n={projectId:f.context.projectId,components:Object.fromEntries(f.bindings.map(b=>[b.source.properties['Unique ID'],{
  props:{Device:b.source.properties.Device,Designator:b.source.designator},pinInfoMap:{'1':{number:'1',name:'1',net:''},'2':{number:'2',name:'2',net:''}}}]))};
 n.components[anchor.uniqueId]={props:{Device:anchor.device,Designator:anchor.designator},pinInfoMap:{
  '2':{number:'2',name:'IN',net:'INPUT'},'3':{number:'3',name:'OUT',net:'OTHER'}}};
 const source={primitiveId:anchor.primitiveId,designator:anchor.designator,properties:{Device:anchor.device,'Unique ID':anchor.uniqueId},
  x:400,y:0,rotation:0,mirror:false,pins:[{pinNumber:'2',pinName:'IN',x:400,y:0}]};
 const api={sch_SourcePrimitiveComponent:{get:async()=>({ok:true,value:source})}};
 before.netlist=JSON.stringify(n);
 const after=structuredClone(before);
 for(const p of plan.pinIntents)n.components[p.uniqueId].pinInfoMap[p.pin].net=p.net;
 after.netlist=JSON.stringify(n);
 const oldWires=[{primitiveId:'old-input',net:'INPUT',line:[400,0,450,0]}];
 const wireIds=plan.connections.map((_,i)=>'new-'+i);
 const newWires=[...structuredClone(oldWires),...plan.connections.map((c,i)=>({primitiveId:wireIds[i],net:c.net,line:c.points.flat()}))];
 return {...f,before,after,source,api,plan,oldWires,newWires,wireIds};
}
test('a live boundary anchor needs matching Source, canvas, ENET and an existing wire endpoint',async()=>{
 const good=boundaryObserved();
 const run=f=>resolveBoundary(f.api,f.before,f.context,f.boundaries,f.oldWires);
 assert.equal((await run(good)).length,1);
 for(const [alter,error] of [
  [f=>{f.source.pins[0].x=405;},/Source anchor/],
  [f=>{f.source.pins.push({...f.source.pins[0]});},/Source anchor/],
  [f=>{f.before.components.at(-1).component.libraryUuid='other';},/canvas or ENET/],
  [f=>{f.before.netlist=f.before.netlist.replace('INPUT','OTHER');},/canvas or ENET/],
  [f=>{f.oldWires[0].line=[390,0,450,0];},/existing target wire endpoint/],
 ]){const f=boundaryObserved();alter(f);await assert.rejects(run(f),error);}
});
test('only planned module pins change on a bound net; existing members and wire geometry remain intact',()=>{
 const f=boundaryObserved();
 assert.equal(verify(f.before,f.before,f.oldWires,f.oldWires,f.plan,[],true).status,'module-baseline-pin-coverage-matched');
 assert.equal(check(f).status,'module-pin-nets-and-all-wires-matched');
 for(const alter of [f=>{f.after.netlist=f.after.netlist.replace('"net":"OTHER"','"net":"INPUT"');},
  f=>{f.newWires[0].line[2]=460;},f=>{f.plan.boundaryBindings=[];},
  f=>{f.before.netlist=f.before.netlist.replace('"net":"INPUT"','"net":""');},
  f=>{f.plan.connections.at(-1).to.pin='3';}]){
  const changed=boundaryObserved();alter(changed);assert.throws(()=>check(changed));
 }
});

test('a route is stopped before writing if it would capture a coincident or intermediate foreign pin',async()=>{
 const f=boundaryObserved(), id=f.boundaries[0].anchor.uniqueId, anchor=f.before.components.at(-1);
 const foreign={...anchor,uniqueId:'other',primitiveId:'other-primitive',designator:'R3',x:350};
 const n=JSON.parse(f.before.netlist);
 const pin=structuredClone(n.components[id].pinInfoMap['2']);
 n.components={[id]:{props:n.components[id].props,pinInfoMap:{'2':pin}},
  other:{props:{Device:anchor.component.uuid,Designator:'R3'},pinInfoMap:{'2':{...pin,net:''}}}};
 f.before.components=[anchor,foreign];f.before.netlist=JSON.stringify(n);
 const p={pinNumber:'2',pinName:'IN',x:350,y:5};
 const other={...f.source,x:350,primitiveId:'other-primitive',designator:'R3',properties:{...f.source.properties,'Unique ID':'other'},pins:[p]};
 f.api.sch_SourcePrimitiveComponent.get=async({designator})=>({ok:true,value:designator==='R3'?other:f.source});
 const run=()=>verifyRoutePins(f.api,f.before,f.context,f.plan);
 assert.equal((await run()).components,2);
 p.y=0;await assert.rejects(run(),/unrelated pin: R3\.2/);
 p.x=300;await assert.rejects(run(),/unrelated pin: R3\.2/);
 p.pinName='UNKNOWN';await assert.rejects(run(),/Unknown boundary route pin geometry/);
});
