import assert from 'node:assert/strict';
import test from 'node:test';
import {buildActiveEnetScript, exportActiveEnet} from '../build/active-enet-export.js';

const project_uuid = 'a'.repeat(64), document_uuid = 'b'.repeat(32);
const payload = Buffer.from([0xef, 0xbb, 0xbf, 0x7b, 0x7d, 0x0a]);
function fixture(side) {
  const doc = {uuid:document_uuid,parentProjectUuid:project_uuid,documentType:side === 'pcb' ? 3 : 1,tabId:'tab'};
  const events = [];
  const file = {size:payload.length, async arrayBuffer(){events.push('bytes');return Uint8Array.from(payload).buffer;}};
  function exporter(which) {return {async getNetlistFile(...args){events.push([which,...args]);return file;}};}
  return {doc, events, file, request:{side,project_uuid,document_uuid}, eda:{
    dmt_SelectControl:{async getCurrentDocumentInfo(){events.push('context');return {...doc};}},
    sch_ManufactureData:exporter('schematic'),pcb_ManufactureData:exporter('pcb')}};
}

test('fixed script invokes only the matching active side and preserves exact file bytes', async () => {
  for (const side of ['schematic','pcb']) {
    const f=fixture(side);
    const run = new (Object.getPrototypeOf(async function(){}).constructor)('eda',buildActiveEnetScript(f.request));
    const result=await run(f.eda);
    assert.deepEqual(f.events,['context',[side,`m41-${side}`,'JLCEDA'],'bytes','context']);
    assert.equal(result.document_uuid,document_uuid);
    assert.equal(result.byte_length,payload.length);
    assert.deepEqual(Buffer.from(result.base64,'base64'),payload);
  }
});

test('wrong document before capture stops before export; changed tab at completion rejects the export', async () => {
  const f=fixture('pcb'); f.doc.documentType=1;
  await assert.rejects(exportActiveEnet(f.eda,f.request),/identity changed/);
  assert.deepEqual(f.events,['context']);
  f.doc.documentType=3;
  const read=f.file.arrayBuffer;
  f.file.arrayBuffer=async()=>{f.doc.tabId='different';return read();};
  await assert.rejects(exportActiveEnet(f.eda,f.request),/identity changed/);
});

test('missing API, oversized files and length mismatch provide no bytes', async () => {
  const missing=fixture('pcb'); delete missing.eda.pcb_ManufactureData;
  await assert.rejects(exportActiveEnet(missing.eda,missing.request),/unavailable/);
  const huge=fixture('schematic'); huge.file.size=4*1024*1024+1;
  await assert.rejects(exportActiveEnet(huge.eda,huge.request),/oversized/);
  assert.equal(huge.events.includes('bytes'),false);
  const truncated=fixture('schematic'); truncated.file.size++;
  await assert.rejects(exportActiveEnet(truncated.eda,truncated.request),/length changed/);
});
