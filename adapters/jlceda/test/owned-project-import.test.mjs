import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {crc32, deflateRawSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import importApi from '../build/owned-project-import.cjs';
const {assertOwnedProjectImportReady, checkOwnedEpro2, invokeOwnedProjectImport, prepareOwnedProjectImport, observeOwnedProjectImport} = importApi;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const zip = (entries = [['project2.json', '{}'], ['Design.epru', 'record']]) => {
  const directory = [], local = [];
  let offset = 0;
  for (const [name, text] of entries) {
    const n = Buffer.from(name), data = Buffer.from(text), crc = crc32(data);
    const a = Buffer.alloc(30), b = Buffer.alloc(46);
    a.writeUInt32LE(0x04034b50); a.writeUInt16LE(20, 4); a.writeUInt32LE(crc, 14);
    a.writeUInt32LE(data.length, 18); a.writeUInt32LE(data.length, 22); a.writeUInt16LE(n.length, 26);
    b.writeUInt32LE(0x02014b50); b.writeUInt16LE(20, 4); b.writeUInt16LE(20, 6); b.writeUInt32LE(crc, 16);
    b.writeUInt32LE(data.length, 20); b.writeUInt32LE(data.length, 24); b.writeUInt16LE(n.length, 28); b.writeUInt32LE(offset, 42);
    local.push(a, n, data); directory.push(b, n); offset += a.length + n.length + data.length;
  }
  const cd = Buffer.concat(directory), footer = Buffer.alloc(22);
  footer.writeUInt32LE(0x06054b50); footer.writeUInt16LE(entries.length, 8); footer.writeUInt16LE(entries.length, 10);
  footer.writeUInt32LE(cd.length, 12); footer.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, cd, footer]);
};

test('offline archive admission rejects traversal, duplicates, mismatched local data, and a nonproject carrier', () => {
  assert.deepEqual(checkOwnedEpro2(zip()), {members: 2, expanded_bytes: 8});
  for (const entries of [
    [['project2.json', '{}'], ['../outside.epru', 'record']],
    [['project2.json', '{}'], ['CON.epru', 'record']],
    [['project2.json', '{}'], ['bad /Design.epru', 'record']],
    [['project2.json', '{}'], ['Design.epru', 'record'], ['DESIGN.EPRU', 'duplicate']],
    [['project2.json', '{}'], ['not-a-design.txt', 'record']],
  ]) assert.throws(() => checkOwnedEpro2(zip(entries)));
  const damaged = zip(); damaged[30 + 'project2.json'.length] = 0;
  assert.throws(() => checkOwnedEpro2(damaged), /CRC/);
  const nameMismatch = zip(); nameMismatch[30] = 0;
  assert.throws(() => checkOwnedEpro2(nameMismatch), /headers differ/);
  assert.throws(() => checkOwnedEpro2(Buffer.concat([zip(), Buffer.of(1)])), /end record/);
});

// The 4.1.128 exporter uses raw DEFLATE even for the empty IMAGE/ directory,
// leaves local sizes/CRC zero, and appends a signed 32-bit data descriptor.
function vendorDescriptorZip(flags = 0x000a) {
  const entries = [['IMAGE/', ''], ['project2.json', '{}'], ['Design.epru', 'record']];
  const central = [], local = [], descriptors = [];
  let offset = 0;
  for (const [name, text] of entries) {
    const n = Buffer.from(name), plain = Buffer.from(text), packed = deflateRawSync(plain), crc = crc32(plain);
    const a = Buffer.alloc(30), b = Buffer.alloc(46), d = Buffer.alloc(16);
    a.writeUInt32LE(0x04034b50); a.writeUInt16LE(20, 4); a.writeUInt16LE(flags, 6);
    a.writeUInt16LE(8, 8); a.writeUInt16LE(n.length, 26);
    d.writeUInt32LE(0x08074b50); d.writeUInt32LE(crc, 4);
    d.writeUInt32LE(packed.length, 8); d.writeUInt32LE(plain.length, 12);
    b.writeUInt32LE(0x02014b50); b.writeUInt16LE(20, 4); b.writeUInt16LE(20, 6);
    b.writeUInt16LE(flags, 8); b.writeUInt16LE(8, 10); b.writeUInt32LE(crc, 16);
    b.writeUInt32LE(packed.length, 20); b.writeUInt32LE(plain.length, 24);
    b.writeUInt16LE(n.length, 28); b.writeUInt32LE(offset, 42);
    descriptors.push(offset + a.length + n.length + packed.length);
    local.push(a, n, packed, d); central.push(b, n);
    offset += a.length + n.length + packed.length + d.length;
  }
  const cd = Buffer.concat(central), footer = Buffer.alloc(22);
  footer.writeUInt32LE(0x06054b50); footer.writeUInt16LE(entries.length, 8); footer.writeUInt16LE(entries.length, 10);
  footer.writeUInt32LE(cd.length, 12); footer.writeUInt32LE(offset, 16);
  return {bytes: Buffer.concat([...local, cd, footer]), descriptors};
}

test('offline archive admission accepts the vendor signed descriptor profile', () => {
  for (const flags of [0x000a, 0x0008]) {
    const {bytes} = vendorDescriptorZip(flags);
    assert.deepEqual(checkOwnedEpro2(bytes), {members: 3, expanded_bytes: 8});
  }
});

test('offline archive admission rejects a descriptor whose signature, CRC or lengths differ', () => {
  for (const field of [0, 4, 8, 12]) {
    const {bytes, descriptors} = vendorDescriptorZip();
    bytes[descriptors[1] + field] ^= 1;
    assert.throws(() => checkOwnedEpro2(bytes), /descriptor/i, `descriptor field offset ${field}`);
  }
});

test('offline archive admission still rejects encrypted streaming members', () => {
  const {bytes} = vendorDescriptorZip(0x000b);
  assert.throws(() => checkOwnedEpro2(bytes), /flags|encrypt/i);
});

const winOwned = process.platform === 'win32' && /^D:\\/i.test(os.tmpdir());
test('D: owned file admission verifies the pinned SHA and refuses destination reuse; receipt alone has no disk authority', {skip: !winOwned}, async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'owned-archive-import-'));
  const input = path.join(root, 'input'), temp = path.join(root, 'temp'), source = path.join(input, 'source.epro2'), output = path.join(root, 'import-output');
  mkdirSync(input); mkdirSync(temp);
  const bytes = zip(); writeFileSync(source, bytes, {flag: 'wx'});
  try {
    assert.throws(() => prepareOwnedProjectImport(root, 'b'.repeat(64)), /SHA-256 mismatch/);
    const value = prepareOwnedProjectImport(root, sha(bytes));
    assert.equal(value.output, output);
    assert.equal(value.base64, bytes.toString('base64'));
    assert.throws(() => prepareOwnedProjectImport(root, sha(bytes)), {code: 'EEXIST'});
    const disk = await observeOwnedProjectImport(value, {status: 'api-returned', payload: {uuid: 'a'.repeat(64)}});
    assert.equal(disk.status, 'unknown');
    assert.equal(disk.source_bytes_unchanged, true);
    assert.deepEqual(disk.output_entries, []);
    assert.doesNotThrow(() => assertOwnedProjectImportReady(value));
    const unexpected = path.join(output, 'unexpected.txt');
    writeFileSync(unexpected, 'unexpected', {flag: 'wx'});
    try {assert.throws(() => assertOwnedProjectImportReady(value), /no longer empty/);} finally {unlinkSync(unexpected);}
    writeFileSync(source, zip([['project2.json', '{}'], ['Replacement.epru', 'changed']]));
    assert.throws(() => assertOwnedProjectImportReady(value), /changed before dispatch/);
    assert.equal(disk.process_exit, 'external-observation-required');
  } finally {
    unlinkSync(source); rmdirSync(input);
    try { rmdirSync(output); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    // Built-in attributes only; its optional module cache is not needed by the checker.
    try { unlinkSync(path.join(temp, 'ps-module-analysis')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    rmdirSync(temp); rmdirSync(root);
  }
});

const sourceSha = 'b'.repeat(64), request = {output: 'D:\\owned\\import-output', sourceSha, bytes: 1, base64: 'YQ=='};
const session = 'owned-work-session', renderer = 11;
const reply = (overrides = {}) => ({kind: 'owned-offline-project-import-reply', schema_version: 1, sourceSha,
  state: 'api-returned', uuid: 'a'.repeat(64), friendlyName: 'Test', ...overrides});
const invoke = async (action, beforeDispatch = () => {}, timeoutMs = 40) => {
  const ipc = new EventEmitter(); let body, attempts = 0;
  const ret = await invokeOwnedProjectImport(ipc, {id: renderer, executeJavaScript: async () => {
    attempts++;
    const emit = (senderId = renderer, patch = {}, value = reply()) => ipc.emit('cliResult', {sender: {id: senderId}}, JSON.stringify({
      sessionId: session, invocationId: body.invocationId, reply: {ok: true, json: JSON.stringify(value)}, ...patch,
    }));
    return action(emit, {ok: true, accepted: true, invocationId: body.invocationId});
  }}, input => {body = input; return 'fixed';}, session, request, beforeDispatch, timeoutMs);
  assert.equal(ipc.listenerCount('cliResult'), 0);
  return {ret, attempts, body};
};

test('offline import requires exact sender, session and invocation before accepting a receipt', async () => {
  const {ret, attempts, body} = await invoke((emit, ack) => {
    emit(45, {}, reply({friendlyName: 'wrong sender'}));
    emit(renderer, {sessionId: 'wrong'}); emit(renderer, {invocationId: 'wrong'});
    emit(); return ack;
  });
  assert.equal(ret.status, 'api-returned'); assert.equal(ret.payload.friendlyName, 'Test'); assert.equal(attempts, 1);
  assert.equal(body.extUuid, undefined); assert.equal(body.args.output, request.output);
  assert.match(body.code, /importProjectByProjectFile/); assert.match(body.code, /Offline Client Local Path/);
  assert.doesNotMatch(JSON.stringify(ret), /YQ==/);
});

test('disconnect, timeout, missing execution receipt and wrong identity remain unknown and are not retried', async () => {
  for (const action of [
    () => {throw Error('window disconnected');},
    (emit, ack) => {emit(45); return ack;},
    (emit, ack) => {emit(renderer, {}, reply({state: 'unknown', message: 'permission denied'})); return ack;},
    (emit, ack) => {emit(renderer, {}, reply({sourceSha: 'c'.repeat(64)})); return ack;},
    (emit, ack) => {emit(); return {...ack, accepted: false};},
  ]) {
    const {ret, attempts} = await invoke(action);
    assert.equal(ret.status, 'incomplete'); assert.equal(ret.mutation_state, 'unknown'); assert.equal(attempts, 1);
  }
});

test('no offline write is dispatched if its durable intent cannot be recorded', async () => {
  const {ret, attempts} = await invoke(() => assert.fail('must not dispatch'), () => {throw Error('write-ahead journal failed');});
  assert.equal(ret.mutation_state, 'not-started'); assert.equal(attempts, 0);
});

test('fixed template constructs the pinned File and calls only the official local EPRJ3 operation', async () => {
  const {body} = await invoke((emit, ack) => {emit(); return ack;});
  const {runInNewContext} = await import('node:vm');
  const calls = [];
  const eda = {sys_FileManager: {async importProjectByProjectFile(...args) {
    calls.push(args); return {uuid: 'a'.repeat(64), friendlyName: 'Imported'};
  }}};
  const execute = (api, args) => runInNewContext(`(async () => {${body.code}})()`, {eda: api, __CLI__: {args}, File, atob});
  const payload = await execute(eda, body.args);
  assert.equal(payload.state, 'api-returned');
  assert.equal(calls.length, 1);
  const [file, type, options, target] = calls[0];
  assert.equal(file.name, 'source.epro2'); assert.equal(await file.text(), 'a');
  assert.equal(type, 'EasyEDA Pro'); assert.equal(options, undefined);
  assert.deepEqual({...target}, {operation: 'Offline Client Local Path', folderPath: request.output, fileFormat: 'eprj3'});
  const invalid = await execute(eda, {...body.args, bytes: 2});
  assert.equal(invalid.state, 'not-invoked'); assert.equal(calls.length, 1);
  const denied = await execute({sys_FileManager:{importProjectByProjectFile(){throw Error('permission denied');}}}, body.args);
  assert.equal(denied.state, 'unknown'); assert.match(denied.message, /permission denied/);
});

test('supervisor rejects non-D temporary paths before creating a run directory', {skip: !winOwned}, async () => {
  const workspace = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
  const runtime = path.join(workspace, '.runtime/lceda-4128-runtime/app');
  const scratch = mkdtempSync(path.join(workspace, '.runtime', 'm41-path-gate-'));
  const source = path.join(scratch, 'source.epro2');
  const run = path.join(workspace, '.runtime', `m41-offline-import-${path.basename(scratch).replaceAll('m41-path-gate-', '').toLowerCase()}`);
  const previousTemp = process.env.TEMP;
  const previousTmp = process.env.TMP;
  const previousNpmCache = process.env.npm_config_cache;
  writeFileSync(source, zip(), {flag: 'wx'});
  try {
    assert.equal(path.parse(workspace).root.toLowerCase(), 'd:\\');
    process.env.TEMP = 'C:\\Windows\\Temp';
    process.env.TMP = previousTmp ?? path.join(scratch, 'tmp');
    process.env.npm_config_cache = previousNpmCache ?? path.join(scratch, 'npm-cache');
    const {launchOwnedProjectImport} = await import('../build/owned-project-import-launch.js');
    await assert.rejects(launchOwnedProjectImport(source, sha(readFileSync(source)), runtime, run), /Canonical existing D: path required/);
    assert.equal(existsSync(run), false);
  } finally {
    if (previousTemp === undefined) delete process.env.TEMP; else process.env.TEMP = previousTemp;
    if (previousTmp === undefined) delete process.env.TMP; else process.env.TMP = previousTmp;
    if (previousNpmCache === undefined) delete process.env.npm_config_cache; else process.env.npm_config_cache = previousNpmCache;
    unlinkSync(source);
    rmdirSync(scratch);
  }
});
