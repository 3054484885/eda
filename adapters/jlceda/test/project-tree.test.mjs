import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { mkdir, mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { OPERATIONS } from '../build/probe.js';
import { checkRequest, PROJECT_TREE_SOURCE, observeProjectTree, stableJson, validateTree } from '../build/project-tree.js';

const clone = (v) => structuredClone(v);
function tree() {
  return { itemType: 'Project', uuid: 'project-1', friendlyName: 'Synthetic circuit', name: 'synthetic', data: [
    { itemType: 'Board', name: 'B1', parentProjectUuid: 'project-1',
      schematic: { itemType: 'Schematic', uuid: 'sch-1', name: 'SCH', parentProjectUuid: 'project-1', page: [
        { itemType: 'Schematic Page', uuid: 'page-1', name: 'P1', parentSchematicUuid: 'sch-1' }] },
      pcb: { itemType: 'PCB', uuid: 'pcb-1', name: 'PCB', parentProjectUuid: 'project-1' } },
    { itemType: 'Panel', uuid: 'panel-1', name: 'Panel', parentProjectUuid: 'project-1' } ] };
}
const observed = () => ({ schema_version: 1, project_uuid: 'project-1', ready_before: 'ready', ready_after: 'ready', before: tree(), after: tree() });
const raw = (value) => ({ transport: 'completed', exit_code: 0, stdout: JSON.stringify({ ok: true, value }), stderr: '', error: null, duration_ms: 1 });
const request = { session: '17', project_uuid: 'project-1', cli_version: '4.1.117.3627a1cf' };

test('compiled template exactly matches versioned verifier contract', async () => {
  const contract = JSON.parse(await readFile('../../knowledge/config/jlceda-project-tree-template-v1.json','utf8'));
  assert.equal(PROJECT_TREE_SOURCE, contract.source);
});

test('compiled host template executes only four reads, without mutating tree', async () => {
  const calls = [], original = tree(), before = clone(original);
  const api = {
    getCurrentProjectInfo: async () => { calls.push('project'); return original; },
    getReadyState: async (uuid) => { assert.equal(uuid, 'project-1'); calls.push('ready'); return 'ready'; },
  };
  const value = await vm.runInNewContext(`(async()=>{${PROJECT_TREE_SOURCE}})()`, { eda: { dmt_Project: api }, __CLI__: { args: { project_uuid: 'project-1' } } });
  assert.deepEqual(calls, ['project', 'ready', 'project', 'ready']);
  assert.deepEqual(original, before);
  assert.equal(validateTree(value, 'project-1').coverage, 'project-tree-only');
});

test('host refuses wrong project, loading, undefined and missing API before dependent reads', async () => {
  for (const mode of ['wrong', 'loading', 'undefined', 'missing']) {
    let reads = 0;
    const api = { getCurrentProjectInfo: async () => { reads++; return mode === 'undefined' ? undefined : { ...tree(), uuid: mode === 'wrong' ? 'other' : 'project-1' }; },
      getReadyState: async () => mode === 'loading' ? 'loading' : 'ready' };
    await assert.rejects(vm.runInNewContext(`(async()=>{${PROJECT_TREE_SOURCE}})()`,
      { eda: { dmt_Project: mode === 'missing' ? {} : api }, __CLI__: { args: { project_uuid: 'project-1' } } }));
    assert.ok(reads <= 1);
  }
});

test('mutable API result is captured before subsequent update; changed tree is rejected', async () => {
  const shared = tree(); let reads = 0;
  const api = { getCurrentProjectInfo: async () => { if (reads++) shared.data = []; return shared; }, getReadyState: async () => 'ready' };
  const value = await vm.runInNewContext(`(async()=>{${PROJECT_TREE_SOURCE}})()`, { eda: { dmt_Project: api }, __CLI__: { args: { project_uuid: 'project-1' } } });
  assert.equal(value.before.data.length, 2); assert.equal(value.after.data.length, 0);
  assert.throws(() => validateTree(value, 'project-1'), /changed/);
});

test('inventory counts tree only; key order changes do not imply semantic mutation', () => {
  const value = observed();
  value.after = Object.fromEntries(Object.entries(value.after).reverse());
  const result = validateTree(value, 'project-1');
  assert.deepEqual(result.counts, { boards: 1, schematics: 1, pages: 1, pcbs: 1, panels: 1 });
  assert.equal(result.electrical_content, 'unknown');
  assert.equal(result.persistence_verification, 'not-run');
  assert.equal(stableJson({b:1,a:2}), stableJson({a:2,b:1}));
  for (const literal of ['1.0','1e0']) {
    assert.equal(validateTree(JSON.parse(JSON.stringify(observed()).replace('"schema_version":1','"schema_version":'+literal)), 'project-1').coverage, 'project-tree-only');
  }
  for (const number of [true,1.5]) assert.throws(() => validateTree({...observed(),schema_version:number},'project-1'));
});

test('missing page arrays, unsupported node, wrong parent and duplicate IDs are not empty inventories', () => {
  for (const mutate of [
    (p) => { delete p.data; }, (p) => { delete p.data[0].schematic.page; },
    (p) => { p.data[0].schematic.page[0].parentSchematicUuid = 'wrong'; },
    (p) => { p.data[1].uuid = 'pcb-1'; },
    (p) => { p.data[1].itemType = 'Unsupported'; },
    (p) => { p.data[0].pcb.parentProjectUuid = 'wrong'; },
    (p) => { delete p.data[0].pcb; },
    (p) => { p.itemType = ['Project']; },
    (p) => { p.itemType = { value: 'Project' }; },
  ]) {
    const value = observed(); mutate(value.before); value.after = clone(value.before);
    assert.throws(() => validateTree(value, 'project-1'));
  }
  const empty = observed(); empty.before.data = []; empty.after.data = [];
  assert.deepEqual(validateTree(empty, 'project-1').counts, { boards: 0, schematics: 0, pages: 0, pcbs: 0, panels: 0 });
});

test('explicit request rejects executable text, absent identity and non-exact versions', () => {
  for (const r of [{ ...request, session: '17 --code X' }, { ...request, project_uuid: '' }, { ...request, cli_version: 'latest' },
    { ...request, session: 17 }, { ...request, session: ['17'] }, { ...request, cli_version: [request.cli_version] }]) {
    assert.throws(() => checkRequest(r));
  }
});

function fakeRunner(calls, { connected = true, version = request.cli_version, methods = ['getCurrentProjectInfo', 'getReadyState'], sessions = [{sessionId:'17'}], invocation = raw(observed()) } = {}) {
  return async (_binary, args) => {
    calls.push(args);
    const index = calls.length - 1;
    if (index === 0) return { ...raw(null), stdout: `JLCEDA Pro ${version}\n` };
    if (index === 1) return raw({ connected, versionMatch: connected ? true : null });
    if (index === 2) return raw(connected ? sessions : []);
    if (index < 6) return raw({ callPath: ['dmt_Project','dmt_Schematic','dmt_Board'][index-3], methods: methods.map((name) => ({ name })) });
    if (index === 6) return raw({ query: 'waitForPersistReady', total: 0, matches: [] });
    if (index === 7) return raw({ query: 'waitForAllDocsConsistent', total: 0, matches: [] });
    return invocation;
  };
}

test('preflight blocks disconnected/version/API mismatch without invoke; successful fixed template report',
  { skip: process.platform !== 'win32' || !/^D:/i.test(resolve('.')) }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tree-test-'));
  try {
    const binary = join(dir, 'synthetic.exe'); await writeFile(binary, 'synthetic binary');
    for (const options of [{ connected: false }, { version: '4.1.118' }, { methods: [] },
      {sessions:[{sessionId:'other'}]}, {sessions:[{}]}, {sessions:[{sessionId:'17'},{sessionId:'17'}]}]) {
      const calls = []; const result = await observeProjectTree(binary, request, 1000, fakeRunner(calls, options));
      assert.equal(calls.length, 8); assert.equal(result.state, 'incomplete'); assert.equal(result.invocation, null); assert.equal(result.summary, null);
    }
    const calls = [];
    const report = await observeProjectTree(binary, request, 1000, fakeRunner(calls));
    assert.equal(calls.length, 9); assert.equal(report.state, 'observed');
    assert.deepEqual(calls.slice(0,8), Object.values(OPERATIONS));
    assert.equal(calls[8][0], 'invoke'); assert.equal(calls[8][4], PROJECT_TREE_SOURCE);
    assert.deepEqual(JSON.parse(calls[8][6]), { project_uuid: request.project_uuid });
    const out = resolve('../../.runtime/jlceda-r2-ci'); await mkdir(out, { recursive: true });
    await writeFile(join(out, 'synthetic-tree-report.json'), JSON.stringify(report));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('false success, stale tree and timeout produce incomplete raw evidence without retry',
  { skip: process.platform !== 'win32' || !/^D:/i.test(resolve('.')) }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tree-errors-'));
  try {
    const binary = join(dir, 'synthetic.exe'); await writeFile(binary, 'synthetic binary');
    const changed = observed(); changed.after.data = [];
    for (const invocation of [raw(null), raw(false), raw(changed), { ...raw(observed()), transport: 'timeout' }]) {
      const calls = []; const result = await observeProjectTree(binary, request, 1000, fakeRunner(calls, { invocation }));
      assert.equal(calls.length, 9); assert.equal(result.state, 'incomplete'); assert.equal(result.summary, null);
      assert.equal(result.invocation.result.stdout, invocation.stdout);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});


test('observed schematic-only board preserves explicit null PCB; missing or malformed PCB still rejects',()=>{
 const v=observed();v.before.data[0].pcb=null;v.after=clone(v.before);
 assert.deepEqual(validateTree(v,'project-1').counts,{boards:1,schematics:1,pages:1,pcbs:0,panels:1});
 for(const invalid of [undefined,{},false,[],{itemType:'PCB'}]){
  const q=clone(v);q.before.data[0].pcb=invalid;q.after=clone(q.before);assert.throws(()=>validateTree(q,'project-1'));
 }
 const q=clone(v);q.before.data[0].schematic=null;q.after=clone(q.before);assert.throws(()=>validateTree(q,'project-1'));
});
