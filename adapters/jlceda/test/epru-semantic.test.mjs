import test from 'node:test';
import assert from 'node:assert/strict';
import {compareEpruSemantic,compareEpruCrossProcessSemantic,attachEpruArchiveEvidence} from '../build/epru-semantic.js';
const row=(type,data,id)=>JSON.stringify({type,ticket:1,...(id?{id}:{})})+'||'+JSON.stringify(data)+'|\n';
const fixture=(version,updateTime,change='')=>row('DOCHEAD',{docType:'SCH',uuid:'sch',client:'local',version,updateTime})+
 row('META',{title:'Schematic',board:'b'},'META')+row('DOCHEAD',{docType:'DEVICE',uuid:'d',client:'local',version:'1'})+
 row('ATTR',{key:'Value',value:change||'10k'},'a');
test('allows only SCH DOCHEAD version and updateTime revisions',()=>{
 const r=compareEpruSemantic(fixture('1','10'),fixture('2','20'));
 assert.equal(r.state,'allowed-container-revision');assert.deepEqual(r.differences,[]);assert.deepEqual(r.allowed_paths,['$[0].payload.updateTime','$[0].payload.version']);
 assert.notEqual(r.before_sha256,r.after_sha256);
});
test('rejects SCH_PAGE and all content changes',()=>{
 const page=fixture('1','10').replace('"docType":"DEVICE"','"docType":"SCH_PAGE"');
 assert.equal(compareEpruSemantic(fixture('1','10'),page).state,'changed');
 assert.equal(compareEpruSemantic(fixture('1','10'),fixture('1','10','1k')).state,'changed');
});
test('does not allow revision-looking fields outside SCH DOCHEAD payload',()=>{
 const before=fixture('1','10');
 const after=before.replace('"key":"Value","value":"10k"','"key":"Value","value":"10k","version":"changed","updateTime":99');
 const r=compareEpruSemantic(before,after);
 assert.equal(r.state,'changed');
 assert.equal(r.differences.some(d=>d.path.includes('payload.version')),true);
});
test('rejects identity, library, atom, order and record changes',()=>{
 for(const mutate of [
  x=>x.replace('"uuid":"sch"','"uuid":"other"'),
  x=>x.replace('"docType":"DEVICE"','"docType":"SYMBOL"'),
  x=>x.replace('"key":"Value"','"key":"Other"'),
  x=>x.replace('"type":"ATTR"','"type":"WIRE"'),
  x=>x.replace(/\{"type":"ATTR"[\s\S]*/,''),
 ]) assert.equal(compareEpruSemantic(fixture('1','10'),mutate(fixture('1','10'))).state,'changed');
});
test('rejects malformed, unterminated and oversized source',()=>{
 assert.throws(()=>compareEpruSemantic('{}','{}'),/missing terminator|missing separator|invalid shell/);
 assert.throws(()=>compareEpruSemantic('{"type":"DOCHEAD"}||{}','{"type":"DOCHEAD"}||{}'),/missing terminator/);
 assert.equal(compareEpruSemantic(fixture('1','10'),fixture('1','10').trimEnd()).state,'unchanged');
 const brokenMiddle=fixture('1','10').replace('||','').split('\n');
 brokenMiddle[0]=brokenMiddle[0].replace(/\|$/,'');
 assert.throws(()=>compareEpruSemantic(brokenMiddle.join('\n'),fixture('1','10')),/missing terminator|missing separator/);
 assert.throws(()=>compareEpruSemantic('x'.repeat(8*1024*1024+1),'x'),/bounded comparison size/);
});
test('retains archive identity beside semantic comparison',()=>{
 const c=compareEpruSemantic(fixture('1','10'),fixture('2','20'));
 const r=attachEpruArchiveEvidence(c,{sha256:'a'.repeat(64),size:10},{sha256:'b'.repeat(64),size:11});
 assert.equal(r.before_archive_sha256,'a'.repeat(64));assert.equal(r.after_archive_sha256,'b'.repeat(64));
 assert.equal(r.before_archive_size,10);assert.equal(r.after_archive_size,11);
});
test('cross-process comparison permits DOCHEAD client/version/updateTime on every document type',()=>{
 const before=fixture('1','10').replace('client":"local','client":"host-a');
 const after=fixture('2','20').replace('client":"local','client":"host-b').replace('"docType":"DEVICE","uuid":"d","client":"local","version":"1"','"docType":"DEVICE","uuid":"d","client":"host-b","version":"2","updateTime":30');
 const r=compareEpruCrossProcessSemantic(before,after);
 assert.equal(r.kind,'jlceda-epru-cross-process-comparison');assert.equal(r.state,'allowed-container-revision');
 assert.equal(r.differences.length,0);assert.equal(r.allowed_paths.length,6);
});
test('cross-process comparison rejects non-DOCHEAD and non-whitelisted changes',()=>{
 const before=fixture('1','10').replace('client":"local','client":"host-a');
 const after=fixture('1','10').replace('client":"local','client":"host-b').replace('"key":"Value","value":"10k"','"key":"Value","value":"11k"');
 const r=compareEpruCrossProcessSemantic(before,after);assert.equal(r.state,'changed');
 assert.ok(r.differences.some(d=>d.path.includes('payload.value')));
});

test('only cross-process comparison accepts a complete object at an unterminated EOF',()=>{
 const before=fixture('1','10');
 const after=before.slice(0,-2);
 assert.equal(compareEpruCrossProcessSemantic(before,after).state,'unchanged');
 assert.equal(compareEpruCrossProcessSemantic(before,after.replace('10k','11k')).state,'changed');
 assert.throws(()=>compareEpruSemantic(before,after),/missing terminator/);
 assert.throws(()=>compareEpruCrossProcessSemantic(before,after+'\n'),/missing terminator/);
 assert.throws(()=>compareEpruCrossProcessSemantic(before,after.slice(0,-1)),/missing terminator/);
 assert.throws(()=>compareEpruCrossProcessSemantic(before,before.replace('|\n','\n')),/missing terminator/);
});
