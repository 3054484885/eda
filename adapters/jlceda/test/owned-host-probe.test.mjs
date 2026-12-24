import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
const require = createRequire(import.meta.url);
const {PATH_NAMES, assertOwnedRoot, assertContained, configurePaths, configureOfflineSchemes, checkConfigPaths, configureOwnedTraceLog, inspectHost} = require('../build/owned-host-probe.cjs');
const {sanitizeObservedRequestUrl, isRelevantDiagnosticUrl} = require('../build/owned-editor-probe.cjs');

test('promise origin diagnostics observe rejections and stop without rewriting promises',async()=>{
  const {tracePromiseOrigins}=require('../build/owned-host-probe.cjs');
  const before=Promise.resolve('before'), trace=tracePromiseOrigins();
  try {
    assert.equal(trace.origin(before),undefined);
    const error=new Error('original failure'), promise=Promise.reject(error);
    await assert.rejects(promise,e=>e===error);
    assert.match(trace.origin(promise),/Promise creation origin/);
    assert.ok(trace.origin(promise).length<=8192);
    trace.stop();trace.stop();
    assert.equal(trace.origin(Promise.resolve('after')),undefined);
  } finally {trace.stop();}
});

test('offline schemes require pre-ready registration and exactly the observed vendor privileges',()=>{
  const calls=[], protocol={registerSchemesAsPrivileged:schemes=>calls.push(schemes)};
  assert.throws(()=>configureOfflineSchemes({isReady:()=>true},protocol),/before Electron ready/);
  assert.equal(calls.length,0);
  configureOfflineSchemes({isReady:()=>false},protocol);
  assert.deepEqual(calls,[[
    {scheme:'app',privileges:{supportFetchAPI:true,stream:true,corsEnabled:true,secure:true}},
    {scheme:'ftp',privileges:{supportFetchAPI:true,stream:true}},
  ]]);
});

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'eda-host-paths-'));
  for (const name of PATH_NAMES) fs.mkdirSync(path.join(root, name));
  return {root, cleanup:()=>fs.rmSync(root, {recursive:true,force:true})};
}
function appMock(ready=false, mismatch=false) {
  const values = {}, writes = [];
  return {values,writes,isReady:()=>ready,setPath:(k,v)=>{values[k]=v;writes.push(k);},
    getPath:k=>mismatch ? path.dirname(values[k]):values[k],setAppLogsPath:()=>{},
    whenReady:async()=>{},quit:()=>{},exit:()=>{}};
}

test('owned root rejects omitted, relative, C drive and drive-root input',()=>{
  for (const value of ['', '.', 'C:\\project', 'D:\\']) assert.throws(()=>assertOwnedRoot(value));
  const f=fixture();
  try {
    if(process.platform==='win32') assert.equal(assertOwnedRoot(f.root).toLowerCase(),f.root.toLowerCase());
    else assert.throws(()=>assertOwnedRoot(f.root), /D:/);
  } finally {f.cleanup();}
});

test('output containment rejects root itself, sibling-prefix, traversal, relative and non-string',()=>{
  const f=fixture();
  try {
    for (const value of [f.root,f.root+'-sibling',path.join(f.root,'..','escape'),'.',null,0])
      assert.throws(()=>assertContained(f.root,value));
    assert.equal(assertContained(f.root,path.join(f.root,'documents','new','web.db')),path.join(f.root,'documents','new','web.db'));
  } finally {f.cleanup();}
});

test('path preparation fails before any setter when a directory is absent or Electron already ready',()=>{
  const f=fixture();
  try {
    const ready=appMock(true); assert.throws(()=>configurePaths(ready,f.root),/before Electron ready/);assert.equal(ready.writes.length,0);
    fs.rmdirSync(path.join(f.root,'crashDumps'));
    const app=appMock();assert.throws(()=>configurePaths(app,f.root));assert.equal(app.writes.length,0);
  } finally {f.cleanup();}
});

test('path preparation rejects redirection and verifies setters before vendor load',()=>{
  const f=fixture(), outside=fixture();
  try {
    fs.rmdirSync(path.join(f.root,'home'));
    fs.symlinkSync(outside.root,path.join(f.root,'home'),process.platform==='win32'?'junction':'dir');
    const app=appMock();assert.throws(()=>configurePaths(app,f.root),/redirects/);assert.equal(app.writes.length,0);
    fs.rmSync(path.join(f.root,'home'));fs.mkdirSync(path.join(f.root,'home'));
    assert.throws(()=>configurePaths(appMock(false,true),f.root),/mismatch/);
    assert.equal(Object.keys(configurePaths(appMock(),f.root)).length,PATH_NAMES.length);
  } finally {f.cleanup();outside.cleanup();}
});

test('config output validation preserves unknowns but rejects unsafe declared values',()=>{
  const f=fixture();
  try {
    assert.deepEqual(checkConfigPaths(f.root,{}),{});
    assert.deepEqual(checkConfigPaths(f.root,{APP_PROJECT_DIR:[path.join(f.root,'documents','projects')]}),
      {APP_PROJECT_DIR:[path.join(f.root,'documents','projects')]});
    for(const config of [{LIB_DIR:null},{APP_PROJECT_DIR:[]},{exportFilePath:''},{TMP_BACKUP_DIR:f.root+'-escape'}])
      assert.throws(()=>checkConfigPaths(f.root,config));
  } finally {f.cleanup();}
});

function mockHost(root, options={}) {
  let active=true, disposed=0;
  const host={isActive:()=>active,reused:!!options.reused,
    mode:{query:async()=>({mode:'OFFLINE'})},doctor:async()=>{
      if(options.doctorError) throw new Error('doctor failed');
      return {endpoint:'unknown',resultChannel:null};
    },dispose:async()=>{disposed++;if(!options.keepActive)active=false;},get disposed(){return disposed;}};
  for(const key of ['APP_BASE_DIR','APP_PROJECT_DIR','APP_LIB_DIR','APP_EXAMPLE_PROJECT_DIR','APP_CONFIG','APP_WEB_DB','APP_LOGS_DIR']) host[key]=path.join(root,key);
  return host;
}

test('host milestones retain the failed boundary and subsequent cleanup without inventing returns',async()=>{
  const f=fixture();
  try {
    const steps=[];
    await assert.rejects(inspectHost(f.root,mockHost(f.root,{doctorError:true}),undefined,s=>steps.push(s)),/doctor failed/);
    assert.deepEqual(steps,['mode-query-started','mode-query-returned','doctor-started','dispose-started','dispose-returned']);
    steps.length=0;
    await assert.rejects(inspectHost(f.root,mockHost(f.root),async()=>{throw new Error('editor failed');},s=>steps.push(s)),/editor failed/);
    assert.deepEqual(steps,['mode-query-started','mode-query-returned','doctor-started','doctor-returned','editor-started','dispose-started','dispose-returned']);
  } finally {f.cleanup();}
});

test('partial observation preserves editor and disposal errors together',async()=>{
  const f=fixture();
  try {
    const host=mockHost(f.root), observation={};
    host.dispose=async()=>{throw new Error('dispose failed');};
    await assert.rejects(inspectHost(f.root,host,async()=>{throw new Error('handshake failed');},()=>{},observation),error=>{
      assert.ok(error instanceof AggregateError);
      assert.deepEqual(error.errors.map(e=>e.message),['handshake failed','dispose failed']);return true;
    });
    assert.deepEqual(observation.doctor,{endpoint:'unknown',resultChannel:null});
    assert.equal(observation.operation_error,'handshake failed');
    assert.equal(observation.dispose_error,'dispose failed');
    assert.equal(observation.active_after_dispose,undefined);
  } finally {f.cleanup();}
});

test('host inspection always disposes after path/doctor failure and rejects active or reused hosts',async()=>{
  const f=fixture();
  try {
    const wrong=mockHost(f.root);wrong.APP_WEB_DB=f.root+'-escape';
    await assert.rejects(inspectHost(f.root,wrong),/escapes/);assert.equal(wrong.disposed,1);
    const failed=mockHost(f.root,{doctorError:true});await assert.rejects(inspectHost(f.root,failed),/doctor failed/);assert.equal(failed.disposed,1);
    const online=mockHost(f.root);online.mode.query=async()=>({mode:'ONLINE'});
    await assert.rejects(inspectHost(f.root,online),/OFFLINE/);assert.equal(online.disposed,1);
    const editorFailed=mockHost(f.root);
    await assert.rejects(inspectHost(f.root,editorFailed,async()=>{throw new Error('editor initialization failed');}),/editor initialization/);
    assert.equal(editorFailed.disposed,1);
    const reused=mockHost(f.root,{reused:true});await assert.rejects(inspectHost(f.root,reused),/fresh/);assert.equal(reused.disposed,1);
    await assert.rejects(inspectHost(f.root,mockHost(f.root,{keepActive:true})),/remained active/);
    const result=await inspectHost(f.root,mockHost(f.root));
    assert.equal(result.active_after_dispose,false);
    assert.deepEqual(result.doctor,{endpoint:'unknown',resultChannel:null});
    assert.equal(result.design_write,undefined); // No inferred design/bridge success.
  } finally {f.cleanup();}
});

test('owned trace logging is explicit, bounded, and config-preserving',()=>{
  const f=fixture();
  try {
    const configPath=path.join(f.root,'documents','config.json');
    fs.writeFileSync(configPath,JSON.stringify({type:'OFFLINE',logEnable:false,logLevel:'warn',custom:'keep'}));
    assert.equal(configureOwnedTraceLog(f.root,configPath,undefined),false);
    assert.equal(JSON.parse(fs.readFileSync(configPath,'utf8')).logLevel,'warn');
    assert.throws(()=>configureOwnedTraceLog(f.root,configPath,'debug'),/Only explicit trace/);
    assert.equal(configureOwnedTraceLog(f.root,configPath,'trace'),true);
    assert.deepEqual(JSON.parse(fs.readFileSync(configPath,'utf8')),{type:'OFFLINE',logEnable:true,logLevel:'trace',custom:'keep'});
    assert.throws(()=>configureOwnedTraceLog(f.root,f.root+'-escape/config.json','trace'));
  } finally {f.cleanup();}
});

test('request URL observation strips query and rejects malformed input',()=>{
  assert.equal(sanitizeObservedRequestUrl('https://client/api/categories?path=C%3A%5Cx&token=secret'),'https://client/api/categories');
  assert.equal(sanitizeObservedRequestUrl('https://client/api/v5/devices/id#fragment'),'https://client/api/v5/devices/id');
  assert.equal(sanitizeObservedRequestUrl('not-a-url'),null);
  assert.equal(sanitizeObservedRequestUrl('data:image/svg+xml;base64,PHN2Zz4='),null);
  assert.equal(sanitizeObservedRequestUrl('file:///D:/secret.txt'),null);
  assert.equal(sanitizeObservedRequestUrl('https://client/'+ 'x'.repeat(2049)),null);
  assert.equal(isRelevantDiagnosticUrl('https://client/api/categories'),true);
  assert.equal(isRelevantDiagnosticUrl('https://client/api/v5/devices/abc'),true);
  assert.equal(isRelevantDiagnosticUrl('https://client/api/v5/components/abc'),true);
  assert.equal(isRelevantDiagnosticUrl('https://client/api/user'),false);
  assert.equal(isRelevantDiagnosticUrl('https://client/api/categories-malformed'),false);
  assert.equal(isRelevantDiagnosticUrl(null),false);
  assert.equal(sanitizeObservedRequestUrl('x'.repeat(4097)),null);
});

test('PCB pin supervisor identity is mandatory only on the pin route', () => {
  const {validatePinSupervisorRunId} = require('../build/owned-host-probe.cjs');
  const run = '145c8eb2-1470-45aa-8365-c472fb39e784';
  assert.equal(validatePinSupervisorRunId(true, run), run);
  assert.equal(validatePinSupervisorRunId(false, undefined), undefined);
  for (const invalid of [undefined, '', 'legacy-run', run.toUpperCase(), run + '\n'])
    assert.throws(() => validatePinSupervisorRunId(true, invalid), /required only in dedicated pin mode/);
  assert.throws(() => validatePinSupervisorRunId(false, run), /required only in dedicated pin mode/);
});

const writerIdentity = () => ({run_id: 'writer-run-1', project_uuid: 'a'.repeat(64), board_uuid: 'b'.repeat(16),
  page_uuid: 'c'.repeat(32), inventory_sha256: 'd'.repeat(64)});
const writerRequest = () => ({schema_version: 1, kind: 'owned-e5-writer-request', operation: 'save-close-schematic', ...writerIdentity()});
const {validateOwnedE5WriterRequest, validateE5WriterMode, readOwnedE5WriterRequest, observeOwnedProjectFiles} = require('../build/owned-host-probe.cjs');

test('dedicated writer launch produces an isolated frozen scalar request', () => {
  const original = writerRequest(), validated = validateOwnedE5WriterRequest(original, writerIdentity());
  assert.deepEqual(validated, original);
  assert.ok(Object.isFrozen(validated));
  assert.notEqual(validated, original);
  original.page_uuid = 'e'.repeat(32);
  assert.equal(validated.page_uuid, 'c'.repeat(32));
  assert.throws(() => {validated.page_uuid = 'e'.repeat(32);}, TypeError);
});

for (const key of ['run_id', 'project_uuid', 'board_uuid', 'page_uuid', 'inventory_sha256']) {
  test(`writer refuses cross-launch ${key} substitution`, () => {
    const request = writerRequest();
    request[key] = key === 'run_id' ? 'other-run' : 'f'.repeat(key === 'board_uuid' ? 16 : 64);
    assert.throws(() => validateOwnedE5WriterRequest(request, writerIdentity()), /identity mismatch/);
  });
}

test('writer request rejects arbitrary actions, nested options, absent pins and identity coercion', () => {
  for (const change of [
    r => {r.operation = 'run-code';}, r => {r.schema_version = 2;}, r => {r.kind = 'other';},
    r => {r.code = 'return true';}, r => {r.verified = true;}, r => {r.options = {code:'return true'};},
    r => {delete r.board_uuid;}, r => {r.run_id = 'writer-run-1\n';}, r => {r.run_id = 'run-';},
    r => {r.run_id = '-run';}, r => {r.project_uuid = ['a'.repeat(64)];}, r => {r.inventory_sha256 = 'D'.repeat(64);},
  ]) {
    const request = writerRequest(); change(request);
    assert.throws(() => validateOwnedE5WriterRequest(request, writerIdentity()));
  }
});

test('reader refuses writer launch inputs and dedicated writer refuses legacy save-close flag', () => {
  for (const mode of ['e5-tab-readonly', 'page-readonly', 'project-export', 'init-only']) {
    assert.equal(validateE5WriterMode(mode, undefined, undefined, undefined), false);
    assert.throws(() => validateE5WriterMode(mode, 'D:\\request.json', 'a'.repeat(64), undefined), /only in dedicated writer/);
    assert.throws(() => validateE5WriterMode(mode, undefined, 'a'.repeat(64), undefined), /only in dedicated writer/);
  }
  assert.equal(validateE5WriterMode('e5-writer', 'D:\\request.json', 'a'.repeat(64), undefined), true);
  for (const [file, sha, legacy] of [[undefined, 'a'.repeat(64)], ['D:\\request.json', undefined],
    ['D:\\request.json', 'bad'], ['D:\\request.json', 'a'.repeat(64), '1']])
    assert.throws(() => validateE5WriterMode('e5-writer', file, sha, legacy), /pinned request/);
});

test('writer request reading binds exact bytes and rejects malformed serialization before host use', async () => {
  const f = fixture(), file = path.join(f.root, 'writer-request.json');
  const {createHash} = await import('node:crypto');
  const digest = raw => createHash('sha256').update(raw).digest('hex');
  try {
    const raw = Buffer.from(JSON.stringify(writerRequest()));
    fs.writeFileSync(file, raw);
    const result = await readOwnedE5WriterRequest(f.root, file, digest(raw), writerIdentity());
    assert.equal(result.sha256, digest(raw));
    assert.equal(result.bytes, raw.length);
    assert.ok(Object.isFrozen(result)); assert.ok(Object.isFrozen(result.request));
    await assert.rejects(readOwnedE5WriterRequest(f.root, file, '0'.repeat(64), writerIdentity()), /digest mismatch/);
    for (const malformed of [Buffer.from('{"run_id":"x","run_id":"y"}'),
      Buffer.from('{"run_id":"x","run_\\u0069d":"y"}'), Buffer.from('\ufeff'+raw.toString('utf8')),
      Buffer.concat([raw, Buffer.from([0xff])]), Buffer.alloc(8193, 32)]) {
      fs.writeFileSync(file, malformed);
      await assert.rejects(readOwnedE5WriterRequest(f.root, file, digest(malformed), writerIdentity()));
    }
    fs.mkdirSync(path.join(f.root,'input'));
    const inside = path.join(f.root,'input','writer.json'); fs.writeFileSync(inside, raw);
    await assert.rejects(readOwnedE5WriterRequest(f.root, inside, digest(raw), writerIdentity()), /outside project input/);
    fs.writeFileSync(file, raw);
    const alias = path.join(f.root, 'writer-alias.json'); fs.linkSync(file, alias);
    await assert.rejects(readOwnedE5WriterRequest(f.root, file, digest(raw), writerIdentity()), /Canonical bounded/);
  } finally {f.cleanup();}
});

test('changed writer bytes retain complete before/after evidence while reader remains fail-closed', () => {
  const before = new Map([['P.eprj3', Buffer.from('manifest')], ['sch/page.esch2', Buffer.from('old')], ['removed.txt',Buffer.from('old')]]);
  const after = new Map([['P.eprj3', Buffer.from('manifest')], ['sch/page.esch2', Buffer.from('saved')], ['added.txt',Buffer.from('new')]]);
  const writer = observeOwnedProjectFiles(before, after, 'e5-writer');
  assert.equal(writer.read_only_violation, false);
  assert.equal(writer.observation.project_bytes_unchanged, false);
  assert.deepEqual(writer.observation.e5_writer_file_changes,
    {added:['added.txt'], removed:['removed.txt'], changed:['sch/page.esch2'], unchanged:false});
  assert.equal(writer.observation.project_files.before.length, 3);
  assert.equal(writer.observation.project_files.after.length, 3);
  assert.notEqual(writer.observation.project_files.before[1].sha256, writer.observation.project_files.after[1].sha256);
  for (const mode of ['e5-tab-readonly','page-readonly','project-export']) {
    const reader = observeOwnedProjectFiles(before, after, mode);
    assert.equal(reader.read_only_violation, true);
    assert.equal(reader.observation.e5_writer_file_changes, undefined);
    assert.deepEqual(reader.observation.project_files, writer.observation.project_files);
    assert.equal(observeOwnedProjectFiles(before,before,mode).read_only_violation,false);
  }
});
