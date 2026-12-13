import test from 'node:test';
import assert from 'node:assert/strict';
import {compareLibrarySources} from '../build/library-source-comparison.js';
const binding={docType:'SYMBOL',sourceUuid:'a'.repeat(16),targetUuid:'b'.repeat(16)};
const row=(shell,data)=>JSON.stringify(shell)+'||'+JSON.stringify(data)+'|\n';
function sample(uuid,{duplicate=false,changed=false}={}){
 const head=row({type:'DOCHEAD',ticket:12},{docType:'SYMBOL',uuid,client:'local',updateTime:1,version:'v1',editVersion:'4.1',user:{}});
 const meta=row({type:'META',id:'META',ticket:1},{title:'part'});
 return head+meta+(duplicate?head+meta:'')+row({type:'PIN',id:'p1',ticket:3},{x:changed?5:0,y:0,pinName:'VDD'});
}
test('explicit remapping and identical repeated META retain original evidence without engineering claims',()=>{
 const r=compareLibrarySources(sample(binding.sourceUuid,{duplicate:true}),sample(binding.targetUuid),binding);
 assert.equal(r.status,'selected-library-rows-matched');assert.equal(r.source.identical_duplicate_rows,1);
 assert.equal(r.source.headers.length,2);assert.equal(r.source.rows[0].lines.length,2);
 assert.equal(r.content_equivalence_verified,false);assert.equal(r.device_association_verified,false);
});
test('geometry, pin, metadata and shell differences remain observable',()=>{
 const s=sample(binding.sourceUuid),t=sample(binding.targetUuid);
 for(const target of [sample(binding.targetUuid,{changed:true}),t.replace('VDD','GND'),t.replace('part','other'),t.replace('"ticket":3','"ticket":3,"client":"other"')]){
  assert.equal(compareLibrarySources(s,target,binding).status,'selected-library-rows-differ');
 }
 const revision=t.replace('v1','v2');const r=compareLibrarySources(s,revision,binding);
 assert.equal(r.rows_matched,true);assert.equal(r.revision_matched,false);assert.equal(r.status,'selected-library-rows-differ');
});
test('conflicting repeated atoms, revision histories, deletion and ambiguous JSON never select a winner',()=>{
 const s=sample(binding.sourceUuid),t=sample(binding.targetUuid);
 for(const source of [s+row({type:'PIN',id:'p1',ticket:9},{x:5,y:0,pinName:'VDD'}),
   s+row({type:'PIN',id:'p1',ticket:9},{}),s+'{"type":"PIN","id":"p1","ticket":9}|||\n',
   s.replace('"x":0','"x":0,"x":5'),s.replace('"ticket":3','"ticket":9007199254740993'),
   s.replace('"ticket":3','"ticket":3,"pend":true'),s.replace('"pinName":"VDD"','"pinName":"\uFFFD"'),
   s+sample(binding.sourceUuid).replaceAll('v1','v2')])assert.throws(()=>compareLibrarySources(source,t,binding));
});
test('binding, unknown header state, framing and missing source cannot become a match',()=>{
 const s=sample(binding.sourceUuid),t=sample(binding.targetUuid);
 for(const source of ['',s.replace('"user":{}','"user":{},"future":true'),s.replace('"ticket":12','"ticket":12,"firstTicket":1'),s.replace('}||','} |'),s.replaceAll(binding.sourceUuid,'c'.repeat(16))])
  assert.throws(()=>compareLibrarySources(source,t,binding));
 assert.throws(()=>compareLibrarySources(s,t,{...binding,override:true}));
 assert.throws(()=>compareLibrarySources(s,t,{...binding,docType:'DEVICE'}));
});

test('footprint pad shape, layer, number and physical size are all compared without normalization',()=>{
 const b={...binding,docType:'FOOTPRINT'};
 const make=(uuid,pad={})=>row({type:'DOCHEAD',ticket:1},{docType:'FOOTPRINT',uuid,client:'local',version:'v1',editVersion:'4.1',user:{}})+
  row({type:'PAD',id:'pad1',ticket:2},{num:'1',layerId:1,centerX:0,centerY:0,defaultPad:{padType:'RECT',width:20,height:10},...pad});
 assert.equal(compareLibrarySources(make(b.sourceUuid),make(b.targetUuid),b).rows_matched,true);
 for(const pad of [{num:'2'},{layerId:2},{centerX:0.001},{defaultPad:{padType:'OVAL',width:20,height:10}},
  {defaultPad:{padType:'RECT',width:21,height:10}}])assert.equal(compareLibrarySources(make(b.sourceUuid),make(b.targetUuid,pad),b).rows_matched,false);
});
