import assert from 'node:assert/strict';
import test from 'node:test';
import {buildActivePcbSaveScript, saveActivePcb} from '../build/active-pcb-save.js';

const request = {project_uuid:'a'.repeat(64), pcb_uuid:'b'.repeat(32),tab_id:'tab'};
function fixture(value = true) {
  const doc = {uuid:request.pcb_uuid,parentProjectUuid:request.project_uuid,documentType:3,tabId:'tab'};
  const calls = [];
  const api = {
    dmt_SelectControl:{async getCurrentDocumentInfo(){calls.push('context');return {...doc};}},
    pcb_Document:{async save(...args){assert.equal(this,api.pcb_Document);assert.deepEqual(args,[]);calls.push('save');return value;}}
  };
  return {doc, calls, api};
}

test('fixed renderer saves once and binds the SDK boolean to the same active pcb tab', async () => {
  const {api,calls}=fixture();
  api.sch_Document={save(){throw Error('Schematic save must not be called from the PCB route');}};
  const run = new (Object.getPrototypeOf(async function(){}).constructor)('eda',buildActivePcbSaveScript(request));
  assert.deepEqual(await run(api),{schema_version:1,kind:'active-pcb-save',project_uuid:request.project_uuid,pcb_uuid:request.pcb_uuid,
    before:{state:'matched',tab_id:'tab'},after:{state:'matched',tab_id:'tab'},sdk_result:'true',saved:true});
  assert.deepEqual(calls,['context','save','context']);
});

test('wrong active pcb identity, type or tab prevents a save; extra request keys are rejected', async () => {
  for (const [key,value] of [['uuid','c'.repeat(32)],['parentProjectUuid','c'.repeat(64)],['documentType',1],['tabId','\t'],['tabId','other-tab']]) {
    const {api,doc,calls}=fixture();
    doc[key]=value;
    const result=await saveActivePcb(api,request);
    assert.equal(result.saved,false);
    assert.equal(result.sdk_result,'not-attempted');
    assert.deepEqual(calls,['context']);
  }
  await assert.rejects(saveActivePcb({}, {...request,code:'not-allowed'}),/invalid/i);
});

test('only literal true is compatible with the save contract; missing, wrong-type and thrown outcomes stay distinct', async () => {
  for (const [value,expected] of [[false,'false'],[null,'invalid-type'],['true','invalid-type'],[{saved:true},'invalid-type']]) {
    const {api,calls}=fixture(value);
    const result=await saveActivePcb(api,request);
    assert.equal(result.sdk_result,expected);
    assert.equal(result.saved,false);
    assert.deepEqual(calls,['context','save','context']);
  }
  for (const [save,expected] of [[async()=>{},'undefined'],[async()=>{throw Error('SDK failure')},'threw'],[undefined,'unavailable']]) {
    const {api}=fixture();
    api.pcb_Document.save=save;
    const result=await saveActivePcb(api,request);
    assert.equal(result.sdk_result,expected);
    assert.equal(result.saved,false);
  }
});

test('a context change after true preserves the SDK result but refuses to certify the document', async () => {
  const {api,doc,calls}=fixture();
  const save=api.pcb_Document.save.bind(api.pcb_Document);
  api.pcb_Document.save=async ()=>{const result=await save();doc.tabId='other-tab';return result;};
  const result=await saveActivePcb(api,request);
  assert.equal(result.sdk_result,'true');
  assert.equal(result.saved,false);
  assert.deepEqual(result.after,{state:'mismatch',tab_id:null});
  assert.deepEqual(calls,['context','save','context']);
});

test('a never-settled save is timeout, with no retry or extra SDK calls', async ({mock}) => {
  mock.timers.enable({apis:['setTimeout']});
  const {api,calls}=fixture();
  let started;
  const attempted=new Promise(resolve=>{started=resolve;});
  api.pcb_Document.save=()=>{calls.push('save');started();return new Promise(()=>{});};
  const pending=saveActivePcb(api,request);
  await attempted;
  mock.timers.tick(3000);
  const result=await pending;
  assert.equal(result.sdk_result,'timeout');
  assert.equal(result.saved,false);
  assert.equal(result.after,null);
  assert.deepEqual(calls,['context','save']);
});
