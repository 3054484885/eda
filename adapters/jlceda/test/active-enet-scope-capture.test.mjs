import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmdirSync, unlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {captureActiveEnetScope} from '../build/active-enet-scope-capture.js';

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const binding = {project_uuid:'a'.repeat(32),run_id:'scope-run',host_session_id:'scope-session'};
const controls = [
  {document_uuid:'b'.repeat(32),endpoints:[{ref:'R1',pin:'1',net:'MID'},{ref:'R1',pin:'2',net:''}]},
  {document_uuid:'c'.repeat(32),endpoints:[{ref:'R2',pin:'1',net:'MID'}]},
];
const union = controls.flatMap(c => c.endpoints);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

function enet(rows, projectId=binding.project_uuid) {
  const components = {};
  for (const {ref,pin,net} of rows) {
    const c = components[ref] ??= {props:{Designator:ref},pinInfoMap:{}};
    c.pinInfoMap[pin] = {number:pin,name:pin,net};
  }
  return Buffer.from(JSON.stringify({version:'2.0.0',projectId,components,designRule:{},differentialPair:{},netClass:{},equalLengthNetGroup:{}}));
}

function temp(t) {
  const base = realpathSync.native(tmpdir());
  if (process.platform === 'win32') assert.match(base,/^D:\\/iu);
  const root = mkdtempSync(join(base,'m41-enet-scope-test-'));
  t.after(() => {
    for (const slot of ['first','second']) {
      const dir = join(root,slot);
      if (!existsSync(dir)) continue;
      for (const name of ['schematic.enet','pcb.enet']) {
        const file = join(dir,name);
        if (existsSync(file)) unlinkSync(file);
      }
      rmdirSync(dir);
    }
    rmdirSync(root);
  });
  return root;
}

function transportFor(run, payloads, {drift, ids=['scope-first','scope-second']}={}) {
  let selected = -1;
  let doc;
  const events = [];
  const manufacture = side => ({async getNetlistFile(name,format) {
    events.push(['export',selected,side,name,format]);
    const bytes = payloads[selected];
    return {size:bytes.length, async arrayBuffer() {
      if (selected === 1 && drift === 'during-export') doc.tabId = 'drift-tab';
      return Uint8Array.from(bytes).buffer;
    }};
  }});
  const eda = {
    dmt_SelectControl:{async getCurrentDocumentInfo() {return {...doc};}},
    sch_ManufactureData:manufacture('schematic'),pcb_ManufactureData:manufacture('pcb'),
  };
  return {events, transport:{
    async activate(request) {
      selected++;
      events.push(['activate',selected,request.document_uuid]);
      const tabId = `tab-${selected}`;
      doc = {uuid:request.document_uuid,parentProjectUuid:run.project_uuid,
        documentType:run.side === 'schematic' ? 1 : 3,tabId};
      return tabId;
    },
    async invoke(script) {
      events.push(['invoke',selected]);
      if (selected === 1 && drift === 'before-export') doc.tabId = 'drift-tab';
      return {invocation_id:ids[selected],response:await new AsyncFunction('eda',script)(eda)};
    },
  }};
}

async function success(t, side, rows, state) {
  const root = temp(t), run = {...binding,side}, payloads = rows.map(row => enet(row));
  const {events,transport} = transportFor(run,payloads);
  const result = await captureActiveEnetScope(root,run,controls,transport);
  assert.equal(result.diagnostic.state,state);
  for (const field of ['host_scope_verified','source_authenticated','engineering_verified']) assert.equal(result.diagnostic[field],false);
  assert.deepEqual(events,controls.flatMap((c,i) => [
    ['activate',i,c.document_uuid], ['invoke',i], ['export',i,side,`m41-${side}`,'JLCEDA']
  ]));
  assert.deepEqual(result.captures.map(c => c.relative_path),[`first/${side}.enet`,`second/${side}.enet`]);
  assert.equal(new Set(result.captures.map(c => c.file_identity)).size,2);
  for (const [i,c] of result.captures.entries()) {
    const raw = readFileSync(join(root,c.relative_path));
    assert.deepEqual(raw,payloads[i]);
    assert.equal(c.document_uuid,controls[i].document_uuid);
    assert.equal(c.run_id,run.run_id);
    assert.equal(c.host_session_id,run.host_session_id);
    assert.equal(c.export_id,i ? 'scope-second' : 'scope-first');
    assert.equal(c.sha256,sha(raw));
    assert.equal(c.sha256,result.diagnostic.samples[i].source_sha256);
  }
  return result;
}

test('seals separate schematic responses before classifying selected-document coverage', t =>
  success(t,'schematic',controls.map(c => c.endpoints),'selected-documents-only'));

test('equal PCB bytes in separate invocations can diagnose project-wide coverage', async t => {
  const result = await success(t,'pcb',[union,union],'project-endpoints-in-both');
  assert.equal(result.captures[0].sha256,result.captures[1].sha256);
});

for (const drift of ['before-export','during-export']) test(`rejects second-tab drift ${drift}`, async t => {
  const root = temp(t), run = {...binding,side:'schematic'}, payloads = controls.map(c => enet(c.endpoints));
  const {events,transport} = transportFor(run,payloads,{drift});
  await assert.rejects(captureActiveEnetScope(root,run,controls,transport),/document identity changed/);
  assert.deepEqual(readFileSync(join(root,'first','schematic.enet')),payloads[0]);
  assert.deepEqual(readdirSync(join(root,'second')),[]);
  assert.equal(events.filter(e => e[0] === 'export').length,drift === 'before-export' ? 1 : 2);
});

test('rejects a repeated invocation identity and will not reuse a partial run root', async t => {
  const root = temp(t), run = {...binding,side:'pcb'}, payloads = controls.map(c => enet(c.endpoints));
  const {transport} = transportFor(run,payloads,{ids:['duplicate-id','DUPLICATE-ID']});
  await assert.rejects(captureActiveEnetScope(root,run,controls,transport),/repeated ENET scope invocation/);
  assert.deepEqual(readFileSync(join(root,'first','pcb.enet')),payloads[0]);
  assert.deepEqual(readdirSync(join(root,'second')),[]);
  const retry = transportFor(run,payloads);
  await assert.rejects(captureActiveEnetScope(root,run,controls,retry.transport),/empty owned directory/);
  assert.deepEqual(retry.events,[]);
  assert.deepEqual(readFileSync(join(root,'first','pcb.enet')),payloads[0]);
});

test('rejects a wrong inner project identity despite an otherwise valid second response', async t => {
  const root = temp(t), run = {...binding,side:'pcb'};
  const first = enet(controls[0].endpoints);
  const {transport} = transportFor(run,[first,enet(controls[1].endpoints,'d'.repeat(32))]);
  await assert.rejects(captureActiveEnetScope(root,run,controls,transport),/matching project/);
  assert.deepEqual(readFileSync(join(root,'first','pcb.enet')),first);
  assert.deepEqual(readdirSync(join(root,'second')),[]);
});

test('non-discriminating controls cause no directory or host operations', async t => {
  const root = temp(t), run = {...binding,side:'pcb'};
  const {events,transport} = transportFor(run,[]);
  const degenerate = [controls[0],{...controls[1],endpoints:[{ref:'R2',pin:'1',net:''}]}];
  await assert.rejects(captureActiveEnetScope(root,run,degenerate,transport),/non-discriminating/);
  assert.deepEqual(readdirSync(root),[]);
  assert.deepEqual(events,[]);
});

test('rejects a same-length change to the first sealed ENET during the second capture', async t => {
  const root = temp(t), run = {...binding,side:'pcb'}, payloads = controls.map(c => enet(c.endpoints));
  const {transport} = transportFor(run,payloads);
  await assert.rejects(captureActiveEnetScope(root,run,controls,{
    ...transport,
    async activate(request) {
      if (request.document_uuid === controls[1].document_uuid) {
        const modified = Buffer.from(payloads[0].toString('utf8').replace('MID','BAD'));
        assert.equal(modified.length,payloads[0].length);
        writeFileSync(join(root,'first','pcb.enet'),modified);
      }
      return transport.activate(request);
    },
  }),/no longer matches its capture/);
});
