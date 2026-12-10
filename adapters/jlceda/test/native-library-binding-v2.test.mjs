import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectNativeLibraryBindingV2 as inspect,inspectNativeLibraryPageV2 as page} from '../build/native-library-binding-v2.js';
import {inspectNativeLibraryBinding as old} from '../build/native-library-binding.js';
const head=(docType,uuid)=>row('DOCHEAD',undefined,{docType,uuid,client:'test'});
const row=(type,id,payload)=>({outer:{type,...(id===undefined?{}:{id,ticket:1})},payload});
const attr=(id,parentId,key,value)=>row('ATTR',id,{parentId,key,value});
const fixture=()=>[
 head('DEVICE','dev'),row('META','META',{attributes:{Symbol:'sym',Footprint:'fp','Manufacturer Part':'EXACT-01'}}),
 head('FOOTPRINT','fp'),row('META','META',{title:'封装'}),row('PAD','pad',{num:'01'}),
 head('SYMBOL','sym'),row('META','META',{docType:2}),row('PART','part',{}),row('PIN','pin',{partId:'part'}),
 attr('number','pin','Pin Number','01'),attr('name','pin','Pin Name','VIN'),
 head('SCH_PAGE','page'),row('COMPONENT','c',{partId:'part'}),attr('dev','c','Device','dev'),attr('symbol','c','Symbol','sym')];
const encode=rows=>'\uFEFF'+rows.map(r=>JSON.stringify(r.outer)+'||'+(r.payload===undefined?'':JSON.stringify(r.payload))+'|').join('\r\n')+'\r\n';

test('v2 consumes v3 deletion bytes without resurrecting a pad or weakening v1',()=>{
 const rows=fixture();rows.find(r=>r.outer.id==='pad').payload=undefined;
 const source=encode(rows),r=inspect(source,'page','c');
 assert.throws(()=>old(source,'page','c'),/empty-payload/);
 assert.equal(r.schema_version,2);assert.equal(r.footprint.pads.length,0);
 assert.deepEqual(r.number_comparison.pin_only,['01']);assert.equal(r.number_comparison.pairs.length,0);
 assert.ok(r.number_comparison.shortages.includes('deleted-library-records-require-review'));
 assert.equal(r.deleted_records[0].record.payload_state,'empty');assert.equal(r.deleted_records[0].doc_type,'FOOTPRINT');
 const loc=r.deleted_records[0].record.locator;
 assert.equal(Buffer.from(source).subarray(loc.byte_start,loc.byte_end).toString(),loc.quote);
 assert.equal(r.design_use,'not-authorized');assert.equal(r.physical_pin_correspondence,'not-proven');
});
test('deleted name remains missing rather than an empty or inherited pin name',()=>{
 const rows=fixture();rows.find(r=>r.outer.id==='name').payload=undefined;
 const r=inspect(encode(rows),'page','c');
 assert.equal(r.component.pins[0].name.state,'missing');assert.equal(r.deleted_records.length,1);
 assert.equal(r.number_comparison.state,'incomplete');
});
test('duplicates, literal null and deleted META remain rejected',()=>{
 const duplicate=fixture();duplicate.splice(5,0,row('PAD','pad',undefined));
 assert.throws(()=>inspect(encode(duplicate),'page','c'),/Repeated/);
 for(const payload of [undefined,null]){
  const rows=fixture();rows.find(r=>r.outer.type==='META').payload=payload;
  assert.throws(()=>inspect(encode(rows),'page','c'),/META|object/);
 }
 const rows=fixture();rows.find(r=>r.outer.id==='pad').payload=null;
 assert.throws(()=>inspect(encode(rows),'page','c'),/object/);
});
test('page preserves deleted components and orphan attributes, selection cannot resurrect them',()=>{
 const rows=fixture();rows.push(row('COMPONENT','gone',undefined),attr('orphan','gone','Designator','U2'));
 const source=encode(rows),r=page(source,'page');
 assert.equal(r.counts.components,1);assert.equal(r.deleted_records.length,1);
 assert.equal(r.counts.unresolved_page_attributes,1);assert.equal(r.bindings[0].number_comparison.state,'incomplete');
 assert.throws(()=>inspect(source,'page','gone'),/not found/);
});
test('nondeleted observations match v1 and exact leading-zero identities stay separate',()=>{
 const source=encode(fixture()),a=inspect(source,'page','c'),b=old(source,'page','c');
 assert.deepEqual(a.component,b.component);assert.deepEqual(a.number_comparison,b.number_comparison);
 assert.equal(a.inheritance,'not-resolved');assert.deepEqual(a.deleted_records,[]);
 const rows=fixture();rows.find(r=>r.outer.id==='pad').payload.num='1';
 const r=inspect(encode(rows),'page','c');assert.deepEqual(r.number_comparison.pin_only,['01']);assert.deepEqual(r.number_comparison.pad_only,['1']);
});
test('unrelated document deletions are preserved page-wide without inventing a selected binding dependency',()=>{
 const rows=fixture();rows.push(head('FOOTPRINT','unused'),row('PAD','deleted',undefined));
 const source=encode(rows),single=inspect(source,'page','c'),all=page(source,'page');
 assert.equal(single.deleted_records.length,0);assert.equal(all.deleted_records.length,1);
 assert.equal(single.number_comparison.state,'matching-number-candidate');assert.equal(all.design_use,'not-authorized');
});
