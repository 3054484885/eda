import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { buildVisibleDocumentOpenScript } from '../build/owned-visible-m41.cjs';

const project = 'a'.repeat(64), uuid = 'b'.repeat(32), tab = 'pcb-tab';
const execute = (eda, timer = fn => fn()) => Object.getPrototypeOf(async function () {}).constructor(
  'eda', 'setTimeout', buildVisibleDocumentOpenScript(project, uuid, 3),
)(eda, timer);

function host() {
  let opens = 0;
  return {
    get opens() { return opens; },
    dmt_Project: {getCurrentProjectInfo: async () => ({uuid: project}), getReadyState: async () => 'ready'},
    dmt_EditorControl: {openDocument: async id => {assert.equal(id, uuid); opens++; return tab;}, getDocumentReadyState: async () => 'ready'},
    dmt_SelectControl: {getCurrentDocumentInfo: async () => ({uuid, parentProjectUuid: project, documentType: 3, tabId: tab})},
    dmt_Pcb: {getCurrentPcbInfo: async () => ({uuid, parentProjectUuid: project, itemType: 'PCB'})},
  };
}

test('opens once after the expected project becomes active and ready', async () => {
  const eda = host();
  let probes = 0;
  eda.dmt_Project.getCurrentProjectInfo = async () => ++probes === 1 ? undefined : {uuid: project};
  assert.deepEqual(await execute(eda), {uuid, project, type: 3, tab});
  assert.equal(eda.opens, 1);
  assert.equal(probes, 2);
});

test('rejects the wrong project before opening a document', async () => {
  const eda = host();
  eda.dmt_Project.getCurrentProjectInfo = async () => ({uuid: 'other'});
  await assert.rejects(execute(eda), /project is not active/);
  assert.equal(eda.opens, 0);
});

test('rejects the same PCB in a different tab without reopening it', async () => {
  const eda = host();
  eda.dmt_SelectControl.getCurrentDocumentInfo = async () => ({uuid, parentProjectUuid: project, documentType: 3, tabId: 'other'});
  await assert.rejects(execute(eda), /not ready and active/);
  assert.equal(eda.opens, 1);
});

test('rejects disagreement between the active document and the PCB API', async () => {
  const eda = host();
  eda.dmt_Pcb.getCurrentPcbInfo = async () => ({uuid: 'other', parentProjectUuid: project, itemType: 'PCB'});
  await assert.rejects(execute(eda), /PCB identity does not match/);
  assert.equal(eda.opens, 1);
});
