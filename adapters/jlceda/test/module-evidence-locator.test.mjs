import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {resolveModuleEvidenceLocator} from '../build/module-evidence-locator.js';

const sha=(bytes)=>createHash('sha256').update(bytes).digest('hex');
const snapshot={snapshot_id:'snap-1',project_id:'proj-1',root_sha256:'a'.repeat(64),revision:'rev-1'};
const text=Buffer.from(JSON.stringify({components:[{ref:'U1',pins:[{number:'1',net:'VIN'}]}],meta:{'a/b':'tilde~key'}}));
const entry={path:'design/source.json',bytes:text.length,sha256:sha(text)};
const entries=[entry];
const inventory=()=>({snapshot:{...snapshot},coverage:'complete',entries:structuredClone(entries),inventory_sha256:sha(Buffer.from(JSON.stringify(entries)))});
const locator=(pointer='/components/0/pins/0/net')=>({...snapshot,artifact_path:entry.path,artifact_sha256:entry.sha256,json_pointer:pointer});
const bytes=()=>new Map([[entry.path,Buffer.from(text)]]);
const codes=(r)=>r.blockers.map(b=>b.code);

test('resolves exact inventory-bound artifact and RFC 6901 pointer',()=>{
 const result=resolveModuleEvidenceLocator(locator(),inventory(),bytes());
 assert.equal(result.state,'resolved');assert.equal(result.result.value,'VIN');assert.equal(result.result.value_kind,'string');
 assert.equal(result.result.artifact_sha256,entry.sha256);
});

test('supports root pointer, escaped object keys, and array index zero',()=>{
 assert.equal(resolveModuleEvidenceLocator(locator(''),inventory(),bytes()).result.value.components[0].ref,'U1');
 assert.equal(resolveModuleEvidenceLocator(locator('/meta/a~1b'),inventory(),bytes()).result.value,'tilde~key');
 assert.equal(resolveModuleEvidenceLocator(locator('/components/0/ref'),inventory(),bytes()).result.value,'U1');
});

test('blocks incomplete inventory and inventory digest alteration',()=>{
 let input=inventory();input.coverage='partial';assert.ok(codes(resolveModuleEvidenceLocator(locator(),input,bytes())).includes('inventory-incomplete'));
 input=inventory();input.entries[0].bytes++;
 assert.ok(codes(resolveModuleEvidenceLocator(locator(),input,bytes())).includes('inventory-digest-mismatch'));
});

test('blocks locator path absent from the complete inventory and missing bytes',()=>{
 const absent={...locator(),artifact_path:'design/other.json'};
 assert.ok(codes(resolveModuleEvidenceLocator(absent,inventory(),bytes())).includes('locator-path-absent'));
 assert.ok(codes(resolveModuleEvidenceLocator(locator(),inventory(),new Map())).includes('artifact-bytes-absent'));
});

test('blocks changed byte length or digest even when locator declarations look valid',()=>{
 const changed=Buffer.from(text);changed[0]=0x5b;
 const result=resolveModuleEvidenceLocator(locator(),inventory(),new Map([[entry.path,changed]]));
 assert.ok(codes(result).includes('artifact-bytes-mismatch'));
});

test('blocks snapshot tuple mismatch, malformed inventory rows, and duplicate paths',()=>{
 let loc={...locator(),revision:'rev-2'};
 assert.ok(codes(resolveModuleEvidenceLocator(loc,inventory(),bytes())).includes('snapshot-tuple-mismatch'));
 let input=inventory();input.entries.push({...entry});input.inventory_sha256=sha(Buffer.from(JSON.stringify(input.entries)));
 assert.ok(codes(resolveModuleEvidenceLocator(locator(),input,bytes())).includes('inventory-entry-invalid'));
});

test('blocks invalid JSON, invalid UTF-8, and invalid or unresolved pointers',()=>{
 const invalidJson=Buffer.from('{');const e={path:entry.path,bytes:invalidJson.length,sha256:sha(invalidJson)};
 let inv={...inventory(),entries:[e],inventory_sha256:sha(Buffer.from(JSON.stringify([e])))};
 assert.ok(codes(resolveModuleEvidenceLocator({...locator(),artifact_sha256:e.sha256},inv,new Map([[e.path,invalidJson]]))).includes('artifact-json-invalid'));
 const invalidUtf8=Buffer.from([0xff]);const e2={path:entry.path,bytes:1,sha256:sha(invalidUtf8)};
 inv={...inventory(),entries:[e2],inventory_sha256:sha(Buffer.from(JSON.stringify([e2])))};
 assert.ok(codes(resolveModuleEvidenceLocator({...locator(),artifact_sha256:e2.sha256},inv,new Map([[e2.path,invalidUtf8]]))).includes('artifact-not-utf8'));
 assert.ok(codes(resolveModuleEvidenceLocator(locator('/components/~2'),inventory(),bytes())).includes('invalid-json-pointer'));
 assert.ok(codes(resolveModuleEvidenceLocator(locator('/components/99'),inventory(),bytes())).includes('pointer-target-missing'));
 assert.ok(codes(resolveModuleEvidenceLocator(locator('/components/00'),inventory(),bytes())).includes('invalid-array-index'));
});

test('rejects duplicate JSON members at every depth, including escape-equivalent names',()=>{
 const resolve=(json,pointer='')=>{
  const data=Buffer.from(json);const row={path:entry.path,bytes:data.length,sha256:sha(data)};const rows=[row];
  const inv={snapshot:{...snapshot},coverage:'complete',entries:rows,inventory_sha256:sha(Buffer.from(JSON.stringify(rows)))};
  return resolveModuleEvidenceLocator({...snapshot,artifact_path:row.path,artifact_sha256:row.sha256,json_pointer:pointer},inv,new Map([[row.path,data]]));
 };
 assert.ok(codes(resolve('{"pin":1,"pin":2}','/pin')).includes('artifact-json-duplicate-key'));
 assert.ok(codes(resolve('{"nested":{"pin":1,"\\u0070in":2}}','/nested/pin')).includes('artifact-json-duplicate-key'));
 assert.equal(resolve('{"left":{"pin":1},"right":{"pin":2}}','/right/pin').result.value,2);
});

test('accepts structural ReadonlyMap implementations and blocks a throwing get method',()=>{
 const mapLike={get:path=>path===entry.path?Buffer.from(text):undefined};
 assert.equal(resolveModuleEvidenceLocator(locator(),inventory(),mapLike).result.value,'VIN');
 const throwing={get(){throw new Error('caller supplied map failure');}};
 assert.ok(codes(resolveModuleEvidenceLocator(locator(),inventory(),throwing)).includes('artifact-bytes-unavailable'));
 let called=false;
 const invalid={...locator(),artifact_path:'../escape.json'};
 const guarded={get(){called=true;throw new Error('must not be called');}};
 assert.ok(codes(resolveModuleEvidenceLocator(invalid,inventory(),guarded)).includes('locator-invalid'));
 assert.equal(called,false);
});

test('requires the producer inventory row field order and rejects extra fields',()=>{
 let input=inventory();
 input.entries=[{sha256:entry.sha256,bytes:entry.bytes,path:entry.path}];
 input.inventory_sha256=sha(Buffer.from(JSON.stringify(input.entries)));
 assert.ok(codes(resolveModuleEvidenceLocator(locator(),input,bytes())).includes('inventory-entry-invalid'));
 input=inventory();input.entries[0].extra='unexpected';
 input.inventory_sha256=sha(Buffer.from(JSON.stringify(input.entries)));
 assert.ok(codes(resolveModuleEvidenceLocator(locator(),input,bytes())).includes('inventory-entry-invalid'));
});

test('rejects unsorted inventory rows even when their supplied digest matches',()=>{
 const second={path:'project/other.json',bytes:0,sha256:sha(Buffer.alloc(0))};
 const rows=[second,entry];
 const input={snapshot:{...snapshot},coverage:'complete',entries:rows,inventory_sha256:sha(Buffer.from(JSON.stringify(rows)))};
 const result=resolveModuleEvidenceLocator(locator(),input,bytes());
 assert.ok(codes(result).includes('inventory-order-invalid'));
});

test('blocked results do not share mutable limits across calls',()=>{
 const invalid={...locator(),artifact_path:'../escape.json'};
 const first=resolveModuleEvidenceLocator(invalid,inventory(),bytes());
 first.limits.push('caller mutation');
 const second=resolveModuleEvidenceLocator(invalid,inventory(),bytes());
 assert.ok(!second.limits.includes('caller mutation'));
});

test('scans deeply nested valid JSON without leaking a recursion error',()=>{
 const json='['.repeat(12000)+'0'+']'.repeat(12000);
 const data=Buffer.from(json);const row={path:entry.path,bytes:data.length,sha256:sha(data)};const rows=[row];
 const inv={snapshot:{...snapshot},coverage:'complete',entries:rows,inventory_sha256:sha(Buffer.from(JSON.stringify(rows)))};
 const result=resolveModuleEvidenceLocator({...snapshot,artifact_path:row.path,artifact_sha256:row.sha256,json_pointer:''},inv,new Map([[row.path,data]]));
 assert.equal(result.state,'resolved');
});
