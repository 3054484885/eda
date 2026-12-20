import assert from 'node:assert/strict';
import test from 'node:test';
import {buildActiveDocumentSourceScript, observeActiveDocumentSource} from '../build/active-document-source-observation.js';

const project_uuid='a'.repeat(64), document_uuid='b'.repeat(32), tab_id='owned-view';
function fixture(side='pcb', source='非 ASCII\r\n😀') {
  const request={side,project_uuid,document_uuid,tab_id};
  const doc={uuid:document_uuid,parentProjectUuid:project_uuid,tabId:tab_id,documentType:side==='pcb'?3:1};
  const events=[];
  const manager={async getDocumentSource(){assert.equal(this,manager);events.push('source');return source;}};
  const eda={dmt_SelectControl:{async getCurrentDocumentInfo(){events.push('identity');return {...doc};}},sys_FileManager:manager};
  return {request,doc,events,eda};
}

test('fixed renderer code observes exact source and checks the same active tab for both sides',async()=>{
  for(const side of ['schematic','pcb']){
    const source='\ufeff原始\r\n😀\n';
    const f=fixture(side,source);
    const AsyncFunction=(async()=>{}).constructor;
    const result=await new AsyncFunction('eda',buildActiveDocumentSourceScript(f.request))(f.eda);
    assert.deepEqual(f.events,['identity','source','identity']);
    assert.deepEqual(result,{schema_version:1,kind:'active-document-source',...f.request,
      document_type:f.doc.documentType,state:'value',source,byte_length:Buffer.byteLength(source,'utf8')});
    assert.equal(Object.keys(result).some(k=>k.includes('revision')),false);
  }
});

test('any changed identity field rejects before source reads, and tab drift after source rejects the response',async()=>{
  for(const key of ['uuid','parentProjectUuid','documentType','tabId']){
    const f=fixture();f.doc[key]=null;
    await assert.rejects(observeActiveDocumentSource(f.eda,f.request),/identity changed/);
    assert.deepEqual(f.events,['identity']);
  }
  const f=fixture();
  f.eda.sys_FileManager.getDocumentSource=async()=>{f.doc.tabId='unrelated';return 'test';};
  await assert.rejects(observeActiveDocumentSource(f.eda,f.request),/identity changed/);
  assert.deepEqual(f.events,['identity','identity']);
});

test('unsupported, undefined, empty, malformed, SDK error and oversized source never return source bytes',async()=>{
  for(const expected of ['unsupported','undefined','empty','error','malformed','oversized']){
    const f=fixture();const isError=expected==='error'||expected==='malformed';
    if(expected==='unsupported') delete f.eda.sys_FileManager;
    else f.eda.sys_FileManager.getDocumentSource=()=>{
      f.events.push('source');
      if(expected==='error') throw Error('private source should never appear');
      return expected==='undefined'?undefined:expected==='empty'?'':expected==='oversized'?'界'.repeat(1500000):{source:'wrong type'};
    };
    const result=await observeActiveDocumentSource(f.eda,f.request);
    assert.equal(result.state,isError?'error':expected);
    assert.equal('source' in result,false);assert.equal('byte_length' in result,false);
    assert.deepEqual(f.events,expected==='unsupported'?['identity','identity']:['identity','source','identity']);
    assert.equal(JSON.stringify(result).includes('private source'),false);
  }
});

test('a timed-out SDK source call rejects the operation and is not retried',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const f=fixture();let calls=0,notify;
  const started=new Promise(resolve=>{notify=resolve;});
  f.eda.sys_FileManager.getDocumentSource=()=>{calls++;notify();return new Promise(()=>{});};
  const result=observeActiveDocumentSource(f.eda,f.request);
  await started;
  t.mock.timers.tick(5000);
  await assert.rejects(result,/timed out; not retried/);assert.equal(calls,1);
});
