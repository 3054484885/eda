import assert from 'node:assert/strict';
import test from 'node:test';
import {buildActiveSchematicSaveScript, saveActiveSchematic} from '../build/active-schematic-save.js';

const request = {project_uuid:'a'.repeat(64), schematic_uuid:'b'.repeat(32),tab_id:'tab'};
function fixture(value = true) {
  const doc = {uuid:request.schematic_uuid,parentProjectUuid:request.project_uuid,documentType:1,tabId:'tab'};
  const calls = [];
  const api = {
    dmt_SelectControl:{async getCurrentDocumentInfo(){calls.push('context');return {...doc};}},
    sch_Document:{async save(...args){assert.equal(this,api.sch_Document);assert.deepEqual(args,[]);calls.push('save');return value;}}
  };
  return {doc, calls, api};
}

test('fixed renderer saves once and binds the SDK boolean to the same active schematic tab', async () => {
  const {api,calls}=fixture();
  const run = new (Object.getPrototypeOf(async function(){}).constructor)('eda',buildActiveSchematicSaveScript(request));
  assert.deepEqual(await run(api),{schema_version:1,kind:'active-schematic-save',project_uuid:request.project_uuid,schematic_uuid:request.schematic_uuid,
    before:{state:'matched',tab_id:'tab'},after:{state:'matched',tab_id:'tab'},sdk_result:'true',saved:true});
  assert.deepEqual(calls,['context','save','context']);
});

test('wrong active schematic identity, type or tab prevents a save; extra request keys are rejected', async () => {
  for (const [key,value] of [['uuid','c'.repeat(32)],['parentProjectUuid','c'.repeat(64)],['documentType',3],['tabId','\t'],['tabId','other-tab']]) {
    const {api,doc,calls}=fixture();
    doc[key]=value;
    const result=await saveActiveSchematic(api,request);
    assert.equal(result.saved,false);
    assert.equal(result.sdk_result,'not-attempted');
    assert.deepEqual(calls,['context']);
  }
  await assert.rejects(saveActiveSchematic({}, {...request,code:'not-allowed'}),/invalid/i);
});

test('only literal true is compatible with the save contract; missing, wrong-type and thrown outcomes stay distinct', async () => {
  for (const [value,expected] of [[false,'false'],[null,'invalid-type'],['true','invalid-type'],[{saved:true},'invalid-type']]) {
    const {api,calls}=fixture(value);
    const result=await saveActiveSchematic(api,request);
    assert.equal(result.sdk_result,expected);
    assert.equal(result.saved,false);
    assert.deepEqual(calls,['context','save','context']);
  }
  for (const [save,expected] of [[async()=>{},'undefined'],[async()=>{throw Error('SDK failure')},'threw'],[undefined,'unavailable']]) {
    const {api}=fixture();
    api.sch_Document.save=save;
    const result=await saveActiveSchematic(api,request);
    assert.equal(result.sdk_result,expected);
    assert.equal(result.saved,false);
  }
});

test('a context change after true preserves the SDK result but refuses to certify the document', async () => {
  const {api,doc,calls}=fixture();
  const save=api.sch_Document.save.bind(api.sch_Document);
  api.sch_Document.save=async ()=>{const result=await save();doc.tabId='other-tab';return result;};
  const result=await saveActiveSchematic(api,request);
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
  api.sch_Document.save=()=>{calls.push('save');started();return new Promise(()=>{});};
  const pending=saveActiveSchematic(api,request);
  await attempted;
  mock.timers.tick(3000);
  const result=await pending;
  assert.equal(result.sdk_result,'timeout');
  assert.equal(result.saved,false);
  assert.equal(result.after,null);
  assert.deepEqual(calls,['context','save']);
});
