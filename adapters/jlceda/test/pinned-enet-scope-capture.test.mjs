import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmdirSync, unlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {capturePinnedEnetScope} from '../build/pinned-enet-scope-capture.js';

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const project = 'a'.repeat(64);
const binding = {project_uuid:project,run_id:'scope-run',host_session_id:'scope-session'};
const makeControls = side => [
  {document_uuid:'b'.repeat(side === 'pcb' ? 16 : 32),endpoints:[{ref:'R1',pin:'1',net:'MID'}]},
  {document_uuid:'c'.repeat(32),endpoints:[{ref:'R2',pin:'1',net:'OUT'}]},
];

function temp(t) {
  const base = realpathSync.native(tmpdir());
  if (process.platform === 'win32') assert.match(base,/^D:\\/iu);
  const root = mkdtempSync(join(base,'m41-pinned-enet-test-'));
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

function fixture(side, {editResponse,editId,failAt} = {}) {
  const controls = makeControls(side);
  const run = {...binding,side};
  const type = side === 'schematic' ? 1 : 3;
  const buffers = controls.map(({endpoints:[{ref,pin,net}]}) => Buffer.from(JSON.stringify({
    version:'2.0.0',projectId:project,components:{[ref]:{props:{Designator:ref},pinInfoMap:{[pin]:{number:pin,name:pin,net}}}},
    designRule:{},differentialPair:{},netClass:{},equalLengthNetGroup:{},
  })));
  let doc, selected = -1;
  const calls = [], actions = [];
  const exporter = surface => ({async getNetlistFile(name,format) {
    actions.push(['export',surface,name,format]);
    const bytes = buffers[selected];
    return {size:bytes.length,async arrayBuffer() {return Uint8Array.from(bytes).buffer;}};
  }});
  const eda = {
    dmt_Project:{async getCurrentProjectInfo(){return {uuid:project};},async getReadyState(){return 'ready';}},
    dmt_EditorControl:{async openDocument(uuid) {
      selected++;
      actions.push(['open',uuid]);
      doc = {uuid,parentProjectUuid:project,documentType:type,tabId:`tab-${selected}`};
      return doc.tabId;
    },async getDocumentReadyState(){return 'ready';}},
    dmt_SelectControl:{async getCurrentDocumentInfo(){return {...doc};}},
    dmt_Pcb:{async getCurrentPcbInfo(){return {...doc,itemType:'PCB'};}},
    sch_ManufactureData:exporter('schematic'),pcb_ManufactureData:exporter('pcb'),
  };
  async function invoke(script, limits) {
    const i = calls.length;
    calls.push(limits);
    if (i === failAt) throw Error('transport timed out with outcome unknown');
    const response = await new AsyncFunction('eda',script)(eda);
    return {invocation_id:editId ? editId(i) : `scope-${i}`,response:editResponse ? editResponse(response,i) : response};
  }
  return {run,controls,buffers,calls,actions,invoke};
}

for (const side of ['schematic','pcb']) test(`pinned ${side} capture opens and exports one document at a time`, async t => {
  const root = temp(t);
  const {run,controls,buffers,actions,calls,invoke} = fixture(side);
  const result = await capturePinnedEnetScope(root,run,controls,invoke);
  assert.deepEqual(actions,controls.flatMap(c => [['open',c.document_uuid],['export',side,`m41-${side}`,'JLCEDA']]));
  assert.equal(calls.length,4);
  assert.deepEqual(result.activations,controls.map(({document_uuid},i) => ({
    document_uuid,tab_id:`tab-${i}`,invocation_id:`scope-${i*2}`,
  })));
  assert.deepEqual(result.captures.map(({export_id}) => export_id),['scope-1','scope-3']);
  for (const limits of calls) {
    assert.ok(Number.isSafeInteger(limits.maxResultBytes) && limits.maxResultBytes > 0);
    assert.ok(Number.isSafeInteger(limits.deadlineMs) && limits.deadlineMs > 0);
  }
  for (const i of [1,3]) assert.ok(calls[i].maxResultBytes > 4 * Math.ceil((4 * 1024 * 1024) / 3));
  for (const [i,slot] of ['first','second'].entries()) {
    assert.deepEqual(readFileSync(join(root,slot,`${side}.enet`)),buffers[i]);
  }
  assert.equal(result.diagnostic.state,'selected-documents-only');
  for (const flag of ['host_scope_verified','source_authenticated','engineering_verified']) assert.equal(result.diagnostic[flag],false);
});

for (const [field,value] of [['uuid','d'.repeat(32)],['project','d'.repeat(64)],['type','1'],['tab',' tab-0 ']]) {
  test(`rejects a wrong activation ${field} before export`, async t => {
    const root = temp(t);
    const {run,controls,calls,actions,invoke} = fixture('schematic',{editResponse:(response,i) => i === 0 ? {...response,[field]:value} : response});
    await assert.rejects(capturePinnedEnetScope(root,run,controls,invoke),
      field === 'tab' ? /active tab/u : /unexpected document identity/u);
    assert.equal(calls.length,1);
    assert.deepEqual(actions,[['open',controls[0].document_uuid]]);
    assert.deepEqual(readdirSync(join(root,'first')),[]);
  });
}

test('rejects reuse of the first export invocation ID by the second activation', async t => {
  const root = temp(t);
  const {run,controls,buffers,calls,actions,invoke} = fixture('pcb',{editId:i => i === 2 ? 'SCOPE-1' : `scope-${i}`});
  await assert.rejects(capturePinnedEnetScope(root,run,controls,invoke),/repeated pinned host invocation/u);
  assert.equal(calls.length,3);
  assert.equal(actions.filter(([action]) => action === 'export').length,1);
  assert.deepEqual(readFileSync(join(root,'first','pcb.enet')),buffers[0]);
  assert.deepEqual(readdirSync(join(root,'second')),[]);
});

test('an unknown transport outcome stops the sequence without replay', async t => {
  const root = temp(t);
  const {run,controls,calls,actions,invoke} = fixture('pcb',{failAt:1});
  await assert.rejects(capturePinnedEnetScope(root,run,controls,invoke),/outcome unknown/u);
  assert.equal(calls.length,2);
  assert.deepEqual(actions,[['open',controls[0].document_uuid]]);
  for (const slot of ['first','second']) assert.deepEqual(readdirSync(join(root,slot)),[]);
});

test('invalid native document and project UUIDs never reach the host', async t => {
  const root = temp(t);
  const {run,controls,calls,invoke} = fixture('schematic');
  await assert.rejects(capturePinnedEnetScope(root,{...run,project_uuid:'a'.repeat(32)},controls,invoke));
  await assert.rejects(capturePinnedEnetScope(root,run,[controls[0],{...controls[1],document_uuid:'c'.repeat(64)}],invoke));
  assert.equal(calls.length,0);
  assert.deepEqual(readdirSync(root),[]);
});
