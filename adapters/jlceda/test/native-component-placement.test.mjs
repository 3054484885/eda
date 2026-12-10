import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectNativeComponentPlacement as inspect} from '../build/native-component-placement.js';
const row=(type,id,payload)=>JSON.stringify({type,...(id===undefined?{}:{id,ticket:1})})+'||'+(payload===undefined?'':JSON.stringify(payload))+'|';
const source=payload=>[
 row('DOCHEAD',undefined,{docType:'SCH_PAGE',uuid:'page',client:'test'}),
 row('COMPONENT','c',payload===null?null:{partId:'part',...payload}),row('ATTR','uid',{parentId:'c',key:'Unique ID',value:'exact-01'}),
 row('COMPONENT','gone',undefined),row('ATTR','orphan',{parentId:'gone',key:'Designator',value:'U2'})].join('\r\n')+'\r\n';
test('literal placement retains zero false null missing and unusual values without geometry claims',()=>{
 const s=source({x:0,rotation:null,isMirror:false,groupId:'',locked:'unknown'}),r=inspect(s,'page');
 const c=r.components[0];assert.equal(r.components.length,1);
 assert.deepEqual(c.declarations.x,{state:'reported',value:0});
 assert.deepEqual(c.declarations.isMirror,{state:'reported',value:false});
 assert.deepEqual(c.declarations.rotation,{state:'null',value:null});
 assert.deepEqual(c.declarations.y,{state:'missing',value:null});
 assert.equal(c.declarations.locked.value,'unknown');assert.equal(r.coordinate_units,'unknown');
 assert.equal(r.deleted_components.length,1);assert.equal(r.unresolved_instance_attributes.length,1);
 assert.equal(r.design_use,'not-authorized');
 assert.equal(Buffer.from(s).subarray(c.locator.byte_start,c.locator.byte_end).toString(),c.locator.quote);
});
test('unknown page duplicate identities and literal null do not yield invented placements',()=>{
 assert.throws(()=>inspect(source({}),'other'),/not found/);
 assert.throws(()=>inspect(source(null),'page'),/object/);
 assert.throws(()=>inspect(source({})+row('COMPONENT','c',{})+'\n','page'),/Repeated/);
});
