import test from 'node:test';
import assert from 'node:assert/strict';
import {compareLibraryMetadata} from '../build/library-metadata-comparison.js';
const mapping=['device','symbol','footprint'].map((kind,i)=>({kind,source_uuid:String(i+1).repeat(16),target_uuid:String(i+4).repeat(16)}));
function info(side){const [d,s,f]=mapping.map(m=>m[side+'_uuid']);return {devices:[{uuid:d,title:'Part',attributes:{Symbol:s,Footprint:f,
 SymbolName:JSON.stringify({name:'Symbol',uuid:s,source:''}),FootprintName:JSON.stringify({name:'Package',uuid:f,source:''}),Value:'10k',
 'Manufacturer Part':'MPN','3D Model':'retained-model'}}],symbols:[{uuid:s,title:'Symbol',docType:2}],footprints:[{uuid:f,title:'Package',docType:4}],panelLibs:[],simModels:[]};}
test('explicit UUID mapping compares all metadata while leaving original descriptors intact',()=>{
 const a=info('source'),b=info('target'),original=structuredClone(b),r=compareLibraryMetadata(a,b,mapping);
 assert.equal(r.metadata_matched,true);assert.equal(r.content_equivalence_verified,false);assert.deepEqual(b,original);
 assert.notEqual(a.devices[0].attributes.SymbolName,b.devices[0].attributes.SymbolName);
});
test('business values, MPN, 3D, descriptor names, unknown properties and dependency metadata cannot be ignored',()=>{
 for(const change of [b=>b.devices[0].attributes.Value='1k',b=>b.devices[0].attributes['Manufacturer Part']='Other',
  b=>b.devices[0].attributes['3D Model']='missing',b=>b.symbols[0].future=1,b=>delete b.devices[0].attributes.Value,
  b=>b.devices[0].attributes.SymbolName=JSON.stringify({name:'Different',uuid:mapping[1].target_uuid,source:''})]){
  const b=info('target');change(b);assert.equal(compareLibraryMetadata(info('source'),b,mapping).metadata_matched,false);
 }
});
test('missing associations, extra libraries, mapping collisions and wrong UUIDs are rejected',()=>{
 for(const change of [b=>b.devices[0].attributes.Symbol='0'.repeat(16),b=>delete b.devices[0].attributes.SymbolName,
  b=>b.devices[0].attributes.Value=10,b=>b.symbols.push({...b.symbols[0]}),b=>b.simModels.push({uuid:'x'}),
  b=>b.symbols[0].uuid='0'.repeat(16),b=>b.unknown=[],
  b=>b.devices[0].attributes.SymbolName='{"name":"Symbol","name":"Other","uuid":"'+mapping[1].target_uuid+'","source":""}']){
  const b=info('target');change(b);assert.throws(()=>compareLibraryMetadata(info('source'),b,mapping));
 }
 assert.throws(()=>compareLibraryMetadata(info('source'),info('target'),[mapping[0],mapping[1],mapping[1]]));
});
