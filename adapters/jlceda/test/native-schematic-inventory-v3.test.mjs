import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectNativeSchematicV3 as inspect} from '../build/native-schematic-inventory-v3.js';
import {inspectNativeSchematicV2} from '../build/native-schematic-inventory-v2.js';
const row=(type,id,payload)=>JSON.stringify({type,id,ticket:1})+'||'+(payload===undefined?'':JSON.stringify(payload))+'|';
const head=(uuid,type)=>JSON.stringify({type:'DOCHEAD'})+'||'+JSON.stringify({uuid,docType:type,client:'test'})+'|';
const attr=(id,parentId,key,value)=>row('ATTR',id,{parentId,key,value});
const symbol=[head('sym','SYMBOL'),row('META','m',{docType:2}),row('PART','part',{}),row('PIN','pin',{partId:'part'}),attr('num','pin','Pin Number','01')];
const page=[head('page','SCH_PAGE'),row('COMPONENT','c',{partId:'part'}),attr('ref','c','Symbol','sym')];
test('v3 preserves deleted attribute bytes without resurrecting a field; v2 remains strict',()=>{
 const source=[...symbol,row('ATTR','gone',undefined),...page].join('\r\n');
 const r=inspect(source);assert.equal(r.schema_version,3);assert.equal(r.deleted_records.length,1);
 assert.equal(r.components[0].pins[0].name.state,'missing');assert.equal(r.components[0].pins[0].number.value,'01');
 const loc=r.deleted_records[0].record.locator;assert.equal(Buffer.from(source).subarray(loc.byte_start,loc.byte_end).toString(),loc.quote);
 assert.throws(()=>inspectNativeSchematicV2(source),/empty-payload/);
});
test('live attributes on deleted owners remain unresolved rather than silently disappearing',()=>{
 const r=inspect([...symbol,row('PIN','deleted',undefined),attr('orphan','deleted','Pin Number','2'),...page].join('\n'));
 assert.equal(r.components[0].pins.length,1);assert.equal(r.unresolved_instance_attributes.length,1);
 assert.equal(r.unresolved_instance_attributes[0].attribute.value,'2');
});
test('deleted components are omitted from active inventory but preserved in documents',()=>{
 const r=inspect([...symbol,...page,row('COMPONENT','deleted',undefined),attr('orphan','deleted','Designator','U2')].join('\n'));
 assert.equal(r.components.length,1);assert.equal(r.deleted_records.length,1);assert.equal(r.unresolved_instance_attributes.length,1);
});
test('referencing deleted PART fails and literal null is not a deletion',()=>{
 assert.throws(()=>inspect([head('sym','SYMBOL'),row('PART','part',undefined),row('PIN','pin',{partId:'part'})].join('\n')),/PART/);
 assert.throws(()=>inspect([...symbol,row('ATTR','null',null),...page].join('\n')),/object/);
});
test('v2 output is unchanged for sources without deletions',()=>{
 const s=[...symbol,...page].join('\n'),a=inspect(s),b=inspectNativeSchematicV2(s);
 assert.deepEqual(a.components,b.components);assert.deepEqual(a.documents,b.documents);
 assert.equal(a.network_membership,'unknown');assert.equal(a.host_verification,'not-run');
});
