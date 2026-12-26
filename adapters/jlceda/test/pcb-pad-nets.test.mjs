import assert from 'node:assert/strict';
import test from 'node:test';
import { capturePcbPadNets, validatePcbPadNets, comparePcbPadNets } from '../build/pcb-pad-nets.cjs';
import { runSealedPcbReader } from '../build/owned-e5-coordinator.js';

const project_uuid = 'a'.repeat(64), board_uuid = 'b'.repeat(32);
const expected = { project_uuid, board_uuid, board_title: 'Board' };
const tab_id = 'pcb-tab';
test('sealed PCB entry rejects omitted or malformed pins before using coordinator paths',async()=>{
  for(const args of [[],[board_uuid],[board_uuid,''],['',project_uuid],[board_uuid,project_uuid+'\n']])
    await assert.rejects(runSealedPcbReader(null,...args),/Explicit PCB/);
});
const sample = { project_uuid, board_uuid, tab_id, components: [
  { id: 'e1', designator: 'U1', pads: [
    { id: 'p1', number: '01', net: '$1N78' }, { id: 'p2', number: '01', net: '' },
  ] },
  { id: 'e2', designator: 'R2', pads: [{ id: 'p3', number: '1', net: 'VBUS' }] },
] };

function harness() {
  const doc = { documentType: 3, uuid: board_uuid, parentProjectUuid: project_uuid, tabId: tab_id };
  const pcb = { itemType: 'PCB', uuid: board_uuid, parentProjectUuid: project_uuid };
  const components = sample.components.map(c => ({ getState_PrimitiveId: () => c.id, getState_Designator: () => c.designator }));
  const pads = Object.fromEntries(sample.components.map(c => [c.id, c.pads.map(p => ({
    getState_ParentComponentPrimitiveId: () => c.id, getState_PrimitiveId: () => p.id,
    getState_PadNumber: () => p.number, getState_Net: () => p.net,
  }))]));
  const calls = [];
  const api = {
    getAll: async () => components,
    getAllPinsByPrimitiveId: async id => { calls.push(id); return pads[id]; },
  };
  const eda = {
    dmt_EditorControl: {
      openDocument: async uuid => { assert.equal(uuid, board_uuid); return tab_id; },
      getDocumentReadyState: async tab => { assert.equal(tab, tab_id); return 'ready'; },
    },
    dmt_SelectControl: { getCurrentDocumentInfo: async () => ({ ...doc }) },
    dmt_Pcb: { getCurrentPcbInfo: async () => ({ ...pcb }) },
    pcb_PrimitiveComponent: api,
  };
  return { eda, api, doc, pcb, components, pads, calls };
}

test('PCB declarations require a bijection including repeated numbers and explicit blanks',()=>{
  const read=structuredClone(sample);
  for(const c of read.components) for(const p of c.pads) p.id=c.id+p.id;
  const source={doc_type:'PCB',uuid:board_uuid,
    components:[{id:'e2',data:{attrs:{Designator:'R2'}},attributes:[]},
      {id:'e1',attributes:[{data:{key:'Designator',value:'U1'}}]}],
    pad_nets:sample.components.flatMap(c=>c.pads.map(p=>({component_id:c.id,local_pad_id:p.id,
      pad_number:p.number,net_name:p.net,line:1}))).reverse()};
  assert.deepEqual(comparePcbPadNets(read,source),{matched_components:2,matched_declarations:3,blank_nets:1,
    id_comparison:'component-id-plus-local-pad-id',engineering_verified:false});
  for(const alter of [
    s=>{s.uuid='f'.repeat(32);},s=>{s.doc_type='SCH_PAGE';},
    s=>{s.components.pop();},s=>{s.components.push(s.components[0]);},
    s=>{s.components[1].data={attrs:{Designator:'U2'}};},
    s=>{s.components[1].data={attrs:{Designator:'U1'}};},
    s=>{s.components[1].attributes=[];},s=>{s.pad_nets.pop();},s=>{s.pad_nets.push(s.pad_nets[0]);},
    s=>{s.pad_nets[0].component_id='e1';},s=>{s.pad_nets[1].net_name='NC';},
    s=>{s.pad_nets[1].pad_number='1';},s=>{s.pad_nets[1].local_pad_id='p1';},
  ]){
    const v=structuredClone(source);alter(v);assert.throws(()=>comparePcbPadNets(read,v),alter.toString());
  }
});

test('PCB readback preserves separate pads sharing a number, exact text and an explicit blank net', async () => {
  const { eda, calls } = harness();
  const result = await capturePcbPadNets(eda, expected);
  assert.deepEqual(calls, ['e1', 'e2']);
  assert.deepEqual(result, sample);
  assert.deepEqual(validatePcbPadNets(JSON.parse(JSON.stringify(result)), expected), sample);
});

test('compiled PCB capture and validator work together inside a standalone renderer function', async () => {
  const embedded = new Function('eda', 'scope',
    'return (' + capturePcbPadNets.toString() + ')(eda,scope,(' + validatePcbPadNets.toString() + '));');
  const h = harness();
  assert.deepEqual(await embedded(h.eda, expected), sample);
  h.pads.e1[0].getState_Net = () => undefined;
  await assert.rejects(embedded(h.eda, expected));
});

for (const [reason, alter] of [
  ['non-array components', h => { h.api.getAll = async () => ({}); }],
  ['duplicate component ID', h => { h.components[1].getState_PrimitiveId = () => 'e1'; }],
  ['4097 components', h => {
    h.api.getAll = async () => Array.from({ length: 4097 }, (_, i) => ({
      getState_PrimitiveId: () => 'e' + (i + 1), getState_Designator: () => 'U' + (i + 1),
    }));
  }],
  ['missing pin API', h => { delete h.api.getAllPinsByPrimitiveId; }],
  ['non-array pads after a successful component', h => { h.pads.e2 = null; }],
  ['no observed pads', h => { h.api.getAllPinsByPrimitiveId = async () => []; }],
  ['4097 pads on one component', h => {
    h.pads.e2 = Array.from({ length: 4097 }, (_, i) => ({ ...h.pads.e2[0], getState_PrimitiveId: () => 'extra' + i }));
  }],
  ['wrong pad parent', h => { h.pads.e2[0].getState_ParentComponentPrimitiveId = () => 'e1'; }],
  ['duplicate pad ID within a component', h => { h.pads.e1[1].getState_PrimitiveId = () => 'p1'; }],
  ['missing net API', h => { delete h.pads.e2[0].getState_Net; }],
  ['undefined net', h => { h.pads.e2[0].getState_Net = () => undefined; }],
  ['null net', h => { h.pads.e2[0].getState_Net = () => null; }],
  ['tab changed during last read', h => { h.pads.e2[0].getState_Net = () => { h.doc.tabId = 'other'; return 'VBUS'; }; }],
  ['PCB project changed during last read', h => { h.pads.e2[0].getState_Net = () => { h.pcb.parentProjectUuid = 'c'.repeat(64); return 'VBUS'; }; }],
]) {
  test('PCB readback rejects ' + reason, async () => {
    const h = harness();
    alter(h);
    await assert.rejects(capturePcbPadNets(h.eda, expected));
    if (reason === '4097 components') assert.deepEqual(h.calls, []);
  });
}

test('PCB readback rejects the wrong active document before reading pads', async () => {
  const { eda, doc, calls } = harness();
  doc.documentType = 1;
  await assert.rejects(capturePcbPadNets(eda, expected));
  assert.deepEqual(calls, []);
});

test('PCB host revalidates renderer identity, structure and primitive uniqueness', () => {
  for (const alter of [
    v => { v.project_uuid = 'c'.repeat(64); },
    v => { v.board_uuid = 'c'.repeat(32); },
    v => { v.tab_id = ''; },
    v => { v.components = {}; },
    v => { v.components[1].id = 'e1'; },
    v => { v.components[0].pads[1].id = 'p1'; },
    v => { delete v.components[1].pads[0].net; },
    v => { v.components[1].pads[0].net = 0; },
    v => { v.components[1].pads = null; },
    v => { v.components[1].pads[0].net = 'VBUS\n'; },
    v => { v.components[1].pads[0].id = 'e2'; },
    v => { v.engineering_verified = true; },
  ]) {
    const value = structuredClone(sample);
    alter(value);
    assert.throws(() => validatePcbPadNets(value, expected), alter.toString());
  }
});
