import test from 'node:test';
import assert from 'node:assert/strict';
import {diagnoseEnetBoardScope} from '../build/enet-board-scope-diagnostic.js';

const a=[{ref:'R1',pin:'1',net:''},{ref:'R1',pin:'2',net:'MID'},{ref:'R2',pin:'1',net:'MID'}];
const b=[{ref:'R3',pin:'1',net:'MID'},{ref:'R3',pin:'2',net:'OTHER'}];
const controls=[{document_uuid:'a',endpoints:a},{document_uuid:'b',endpoints:b}];
function encode(rows) {
  const components={};
  for (const {ref,pin,net} of rows) {
    const c=components[ref]??={props:{Designator:ref},pinInfoMap:{}};
    c.pinInfoMap[pin]={number:pin,name:pin,net};
  }
  return Buffer.from(JSON.stringify({version:'2.0.0',components,designRule:{},differentialPair:{},netClass:{},equalLengthNetGroup:{}}));
}
const pair=(first,second)=>[{document_uuid:'a',bytes:encode(first)},{document_uuid:'b',bytes:encode(second)}];

test('scope experiment requires exact, separate endpoint coverage for both document selections',()=>{
  const result=diagnoseEnetBoardScope(controls,pair(a,b).reverse());
  assert.equal(result.state,'selected-documents-only');
  assert.deepEqual(result.samples.map(s=>[s.document_uuid,s.shape,s.endpoint_count]),[['a','selected-only',3],['b','selected-only',2]]);
  assert.match(result.samples[0].source_sha256,/^[a-f0-9]{64}$/);
  assert.equal(result.host_scope_verified,false);
  assert.equal(result.source_authenticated,false);
});

test('scope experiment tells apart full project exports and inconsistent selections',()=>{
  const both=[...a,...b];
  const result=diagnoseEnetBoardScope(controls,pair(both,both));
  assert.equal(result.state,'project-endpoints-in-both');
  assert.deepEqual(result.samples.map(s=>s.shape),['project-union','project-union']);
  const mixed=diagnoseEnetBoardScope(controls,pair(a,both));
  assert.equal(mixed.state,'inconclusive');
  assert.deepEqual(mixed.samples.map(s=>s.shape),['selected-only','project-union']);
  const reversed=diagnoseEnetBoardScope(controls,pair(b,a));
  assert.equal(reversed.state,'inconclusive');
  assert.deepEqual(reversed.samples.map(s=>s.shape),['other-document-only','other-document-only']);
});

test('missing controls, shared designators and captures with extra or altered pins do not prove scope',()=>{
  assert.equal(diagnoseEnetBoardScope([{...controls[0],endpoints:[]},controls[1]],pair(a,b)).state,'inconclusive');
  const reused=b.map(row=>({...row,ref:'R1'}));
  assert.equal(diagnoseEnetBoardScope([controls[0],{...controls[1],endpoints:reused}],pair(a,reused)).reason,'controls-not-discriminating');
  for (const rows of [[...a,{ref:'R9',pin:'1',net:''}],a.map(r=>r.net==='MID'?{...r,net:'MOVED'}:r),a.slice(1)]) {
    const result=diagnoseEnetBoardScope(controls,pair(rows,b));
    assert.equal(result.state,'inconclusive');
    assert.equal(result.samples[0].shape,'unmatched');
  }
});

test('invalid UTF-8 or duplicated observed designators are never classified by endpoint coverage',()=>{
  const [first,second]=pair(a,b);
  const raw=JSON.parse(first.bytes.toString());
  raw.components.another=raw.components.R1;
  for(const bytes of [Buffer.from([0xc3,0x28]),Buffer.from(JSON.stringify(raw))]) {
    const result=diagnoseEnetBoardScope(controls,[{...first,bytes},second]);
    assert.equal(result.state,'inconclusive');
    assert.equal(result.reason,'invalid-or-ambiguous-enet');
    assert.deepEqual(result.samples,[]);
  }
});
