import test from 'node:test';import assert from 'node:assert/strict';
import {compareProjectDevice} from '../build/project-device-comparison.js';
const mapping=['device','symbol','footprint'].map((kind,i)=>({kind,source_uuid:String(i+1).repeat(16),target_uuid:String(i+4).repeat(16)}));
function fixture(){
 const attrs=side=>({Symbol:mapping[1][side+'_uuid'],Footprint:mapping[2][side+'_uuid'],Value:'10k',
  SymbolName:JSON.stringify({name:'S',uuid:mapping[1][side+'_uuid'],source:''}),FootprintName:JSON.stringify({name:'F',uuid:mapping[2][side+'_uuid'],source:''})});
 const source={uuid:mapping[0].source_uuid,version:'v1',attributes:attrs('source'),display_title:'Part',source:'original|library',custom_tags:'["tag"]',images:['image']};
 const header={docType:'DEVICE',uuid:mapping[0].target_uuid,client:'local',version:'v1'};
 const meta={title:'Part',source:source.source,tags:['tag'],images:['image'],attributes:attrs('target')};
 const make=()=>Buffer.from(JSON.stringify({type:'DOCHEAD',ticket:1})+'||'+JSON.stringify(header)+'|\n'+JSON.stringify({type:'META',id:'META',ticket:2})+'||'+JSON.stringify(meta)+'|\n');
 return {source,header,meta,make};
}
test('complete project DEVICE data matches original template under explicit mapping without persistence claims',()=>{
 const f=fixture(),r=compareProjectDevice(f.source,f.make(),mapping);
 assert.equal(r.status,'project-device-matched');assert.equal(r.engineering_verified,false);assert.equal(r.content_equivalence_verified,false);
 assert.equal(r.target_document.atoms[0].line,2);
});
test('value, title, tags, source, images and revision differences remain separate failures',()=>{
 for(const change of [f=>f.meta.attributes.Value='1k',f=>f.meta.title='Other',f=>f.meta.tags=['other'],
  f=>f.meta.images=[],f=>f.meta.source='different',f=>f.header.version='v2']){
  const f=fixture();change(f);assert.equal(compareProjectDevice(f.source,f.make(),mapping).status,'project-device-differ');
 }
});
test('missing fields, history, wrong binding and unknown DEVICE state cannot pass',()=>{
 for(const change of [f=>delete f.meta.images,f=>f.meta.future=1,f=>f.header.uuid='0'.repeat(16),
  f=>f.meta.attributes.Symbol='0'.repeat(16),f=>f.source.custom_tags='[1]',f=>f.source.custom_tags='[],"extra":1']){
  const f=fixture();change(f);assert.throws(()=>compareProjectDevice(f.source,f.make(),mapping));
 }
 const f=fixture();assert.throws(()=>compareProjectDevice(f.source,Buffer.concat([f.make(),f.make()]),mapping));
});
