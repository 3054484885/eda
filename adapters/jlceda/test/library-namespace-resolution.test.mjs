import assert from 'node:assert/strict';
import test from 'node:test';
import {resolveMissingCanvasLibrary} from '../build/library-namespace-resolution.js';
const expected={device_uuid:'device-1',symbol_uuid:'symbol-1',footprint_uuid:'footprint-1'};
const full=(libraryUuid='library-1',symbol='symbol-1',footprint='footprint-1')=>({
 uuid:'device-1',libraryUuid,libraryType:'3',
 property:{supplier:'LCSC',supplierId:'C123',manufacturerId:'ABC-1'},
 association:{symbol:{uuid:symbol},footprint:{uuid:footprint}},
});
const api=(rows=[{uuid:'device-1',libraryUuid:'library-1'}],get=full)=>({
 lib_Device:{getByLcscIds:async()=>rows,get:async(_d,l)=>get(l)},
});
const props={Supplier:'LCSC','Supplier Part':'C123','Manufacturer Part':'ABC-1'};
test('resolves unique exact library candidate without mutating source props',async()=>{
 const result=await resolveMissingCanvasLibrary(props,expected,api());
 assert.deepEqual(result,{state:'resolved-candidate',query:{supplierId:'C123',manufacturerId:'ABC-1'},resolved_library_uuid:'library-1',source_device_uuid:'device-1',device_uuid:'device-1',symbol_uuid:'symbol-1',footprint_uuid:'footprint-1',source:'enet-exact-lcsc-lookup',reason:null,examined_count:1,device_match_count:1,library_match_count:1});
 assert.equal(result.examined_count,1);
 assert.equal(props.libraryUuid,undefined);
});
test('a source UUID match cannot hide an association mismatch',async()=>{
 const result=await resolveMissingCanvasLibrary(props,expected,api([{uuid:'device-1',libraryUuid:'library-1'}],()=>full('library-1','other','footprint-1')));
 assert.equal(result.state,'unresolved');assert.equal(result.reason,'candidate-association-mismatch');
});
test('missing query remains unresolved and does not call API',async()=>{
 let calls=0; const result=await resolveMissingCanvasLibrary({},expected,{lib_Device:{getByLcscIds:async()=>{calls++;return[]},get:async()=>{calls++;return undefined}}});
 assert.equal(result.state,'unresolved'); assert.equal(result.reason,'missing-or-invalid-exact-lcsc-query'); assert.equal(calls,0);
});
test('association mismatch is unresolved',async()=>{
 const result=await resolveMissingCanvasLibrary(props,expected,api([{uuid:'device-1',libraryUuid:'library-1'}],()=>full('library-1','other','footprint-1')));
 assert.equal(result.state,'unresolved'); assert.equal(result.reason,'candidate-association-mismatch');
});
test('different catalog UUID maps only after exact part properties and explicit target associations',async()=>{
 const result=await resolveMissingCanvasLibrary(props,expected,api([{uuid:'other-device',libraryUuid:'library-1'}],()=>({...full(),uuid:'other-device'})));
 assert.equal(result.state,'resolved-candidate');assert.equal(result.source_device_uuid,expected.device_uuid);
 assert.equal(result.device_uuid,'other-device');assert.equal(result.symbol_uuid,'symbol-1');assert.equal(result.footprint_uuid,'footprint-1');
});
test('an unreadable or conflicting second namespace prevents a unique result',async()=>{
 const rows=[{uuid:'device-1',libraryUuid:'library-1'},{uuid:'device-1',libraryUuid:'library-2'}];
 for(const [detail,reason] of [[undefined,'candidate-detail-unavailable'],[full('library-2','other'),'candidate-association-mismatch']]){
  const result=await resolveMissingCanvasLibrary(props,expected,api(rows,lib=>lib==='library-1'?full():detail));
  assert.equal(result.state,'unresolved');
  assert.equal(result.reason,reason);
  assert.equal(result.device_match_count,2);
  assert.equal(result.library_match_count,1);
 }
});
test('two exact candidates are ambiguous',async()=>{
 const result=await resolveMissingCanvasLibrary(props,expected,api([{uuid:'device-1',libraryUuid:'library-1'},{uuid:'device-1',libraryUuid:'library-2'}]));
 assert.equal(result.state,'ambiguous'); assert.equal(result.resolved_library_uuid,null);
});
test('invalid result identity is unresolved',async()=>{
 const result=await resolveMissingCanvasLibrary(props,expected,api([{uuid:'device-1',libraryUuid:''}]));
 assert.equal(result.state,'unresolved'); assert.equal(result.reason,'library-query-identity-invalid');
});

test('permission and transport failures remain unresolved candidates',async()=>{
 const props={Supplier:'LCSC','Supplier Part':'C12345','Manufacturer Part':'M'};
 for(const api of [
  {lib_Device:{getByLcscIds:async()=>{throw Error('download library permission denied')},get:async()=>undefined}},
  {lib_Device:{getByLcscIds:async()=>[{uuid:'device-1',libraryUuid:'library-1'}],get:async()=>{throw Error('transport') }}}
 ]){
  const result=await resolveMissingCanvasLibrary(props,expected,api);
  assert.equal(result.state,'unresolved');
  assert.ok(['library-query-failed','candidate-detail-unavailable'].includes(result.reason));
 }
});
