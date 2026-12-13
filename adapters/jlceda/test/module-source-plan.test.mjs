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
