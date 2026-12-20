import assert from 'node:assert/strict';
import test from 'node:test';
import {buildActiveProjectArchiveScript,decodeActiveProjectArchiveResult,observeActiveProjectArchive} from '../build/active-project-archive-observation.js';

const expected={project_uuid:'a'.repeat(64),document_uuid:'b'.repeat(32),tab_id:'owned-view'};
function fixture(payload=Uint8Array.of(0,127,128,255)) {
  const doc={uuid:expected.document_uuid,parentProjectUuid:expected.project_uuid,tabId:expected.tab_id,documentType:1};
  const events=[];
  const file={name:'observed.epro2',size:payload.byteLength,async arrayBuffer(){assert.equal(this,file);events.push('bytes');return payload.buffer;}};
  const manager={async getProjectFileByProjectUuid(...args){assert.equal(this,manager);assert.deepEqual(args,[expected.project_uuid,'m41-project-observation',undefined,'epro2']);events.push('export');return file;}};
  const eda={dmt_SelectControl:{async getCurrentDocumentInfo(){events.push('identity');return {...doc};}},sys_FileManager:manager};
  return {doc,events,file,manager,eda,payload};
}

test('official export runs once between identity checks and returns exact bytes, without trusting the optional archive name',async()=>{
  const f=fixture();
  const AsyncFunction=(async()=>{}).constructor;
  const wire=await new AsyncFunction('eda',buildActiveProjectArchiveScript(expected))(f.eda);
  assert.deepEqual(f.events,['identity','export','bytes','identity']);
  assert.deepEqual(wire,{schema_version:1,kind:'active-project-archive',...expected,document_type:1,state:'value',base64:'AH+A/w==',byte_length:4});
  assert.deepEqual(decodeActiveProjectArchiveResult(wire,expected),{state:'value',bytes:Buffer.from(f.payload),byte_length:4});
});

test('every active identity field is required before export and after bytes have been captured',async()=>{
  for(const key of ['uuid','parentProjectUuid','documentType','tabId']) {
    const before=fixture();before.doc[key]=null;
    await assert.rejects(observeActiveProjectArchive(before.eda,expected),/identity changed/);
    assert.deepEqual(before.events,['identity']);
    const after=fixture();
    after.file.arrayBuffer=async()=>{after.doc[key]=null;return after.payload.buffer;};
    await assert.rejects(observeActiveProjectArchive(after.eda,expected),/identity changed/);
    assert.deepEqual(after.events,['identity','export','identity']);
  }
});

test('unsupported, undefined, oversized, bad file type, changed byte length and error never leak content',async()=>{
  for(const scenario of ['unsupported','undefined','oversized','wrong-type','size-drift','transport-error']) {
    const f=fixture();
    if(scenario==='unsupported') delete f.eda.sys_FileManager;
    if(scenario==='undefined') f.manager.getProjectFileByProjectUuid=async()=>undefined;
    if(scenario==='oversized') f.file.size=1024*1024+1;
    if(scenario==='wrong-type') f.file.name='private-path.epro';
    if(scenario==='size-drift') f.file.size++;
    if(scenario==='transport-error') f.manager.getProjectFileByProjectUuid=async()=>{throw Error('private-path.epro2');};
    const wire=await observeActiveProjectArchive(f.eda,expected);
    const state=['unsupported','undefined','oversized'].includes(scenario)?scenario:'error';
    assert.deepEqual(decodeActiveProjectArchiveResult(wire,expected),{state});
    assert.equal('base64' in wire,false);
    assert.equal(JSON.stringify(wire).includes('private-path'),false);
    assert.equal(f.events.filter(e=>e==='identity').length,2);
    if(scenario==='oversized'||scenario==='wrong-type') assert.equal(f.events.includes('bytes'),false);
  }
});

test('main decoder rejects noncanonical base64, incorrect page identity, unknown fields and payload on absent export',async()=>{
  const wire=await observeActiveProjectArchive(fixture().eda,expected);
  for(const malformed of [
    {...wire,base64:'AH+A/x=='}, {...wire,base64:'AH+A/w=\n'}, {...wire,byte_length:5},
    {...wire,byte_length:1024*1024+1}, {...wire,tab_id:'different-tab'},
    {...wire,source_revision_verified:true}, {...wire,state:'unsupported'},
  ]) assert.throws(()=>decodeActiveProjectArchiveResult(malformed,expected),/active project archive/i);
});

test('timed out SDK export is not retried, and capture ends before another identity or export call',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const f=fixture();let calls=0,begin;
  const started=new Promise(resolve=>{begin=resolve;});
  f.manager.getProjectFileByProjectUuid=()=>{calls++;begin();return new Promise(()=>{});};
  const outcome=observeActiveProjectArchive(f.eda,expected);
  await started;
  t.mock.timers.tick(7000);
  await assert.rejects(outcome,/timed out; not retried/);
  assert.equal(calls,1);
  assert.deepEqual(f.events,['identity']);
});
