import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { OPERATIONS, interpret, parseEnvelope, parseStrictJson, probe, requireDPath, runProcess, summarize } from '../build/probe.js';

const raw = (value, extra = {}) => ({ transport: 'completed', exit_code: 0,
  stdout: JSON.stringify({ ok: true, value }), stderr: '', error: null, duration_ms: 0, ...extra });
const replies = {
  version: { ...raw(null), stdout: 'JLCEDA Pro 4.1.117.3627a1cf\n' },
  doctor: raw({ connected: false, bridgeVersion: null, versionMatch: null }),
  sessions: raw([]),
  project: raw({ callPath: 'dmt_Project', methods: [{ name: 'getCurrentProjectInfo' }] }),
  schematic: raw({ callPath: 'dmt_Schematic', methods: [{ name: 'getAllSchematicsInfo' }] }),
  board: raw({ callPath: 'dmt_Board', methods: [{ name: 'getAllBoardsInfo' }] }),
  persistence: raw({ query: 'waitForPersistReady', total: 1, matches: [
    { name: 'SCH_SourceDocument', matchedMethods: ['waitForPersistReady'] }] }),
  consistency: raw({ query: 'waitForAllDocsConsistent', total: 0, matches: [] }),
};
const all = () => Object.keys(OPERATIONS).map((op) => interpret(op, replies[op]));

test('disconnected successful process is unavailable, no design inferred from empty sessions', () => {
  const summary = summarize(all(), true);
  assert.equal(summary.state, 'completed');
  assert.equal(summary.connection, 'unavailable');
  assert.equal(summary.session_inventory, 'unavailable');
  assert.equal(summary.design_content, 'unknown');
  assert.deepEqual(summary.capabilities.persistence, { documentation: 'listed', runtime: 'not-run' });
  assert.deepEqual(summary.capabilities.consistency, { documentation: 'not-listed', runtime: 'not-run' });
});

test('connected host still requires exact boolean version match', () => {
  for (const [versionMatch, expected] of [[true, 'ready'], [false, 'incompatible'], [null, 'unknown']]) {
    const obs = all();
    obs[1] = interpret('doctor', raw({ connected: true, versionMatch }));
    assert.equal(summarize(obs, true).connection, expected);
    assert.equal(summarize(obs, true).project_observation, 'not-run');
  }
});

test('bad envelope, booleans, missing values, unsafe numbers and malformed JSON fail closed', () => {
  for (const text of ['{"ok":false,"value":[]}', '{"ok":"true","value":[]}', '{"ok":true}',
    '{"ok":true,"value":{"id":9007199254740993}}', '{"ok":true,"value":1e999}', 'garbage',
    '{"ok":false,"ok":true,"value":[]}', '{"ok":true,"value":{"x":1,"x":2}}',
    '{"ok":true,"value":{"ok":1,"\\u006fk":2}}']) {
    assert.throws(() => parseEnvelope(text));
  }
  assert.deepEqual(parseEnvelope('\uFEFF{"ok":true,"value":{"id":"9007199254740993"}}'), { id: '9007199254740993' });
  assert.deepEqual(parseEnvelope('{"ok":true,"value":[{},[],true,{"q":"a\\\"b","nested":{"q":"x"}}]}'),
    [{}, [], true, { q: 'a"b', nested: { q: 'x' } }]);
});

test('JSON scanning skips escaped values but still checks nested keys after primitive values', () => {
  const prefix = String.raw`{"ok":true,"value":[null, false, -1.25e-2, "escaped\" , ] \\ string",`+'\r\n\t';
  assert.deepEqual(parseEnvelope(prefix+'{"κ":"\u0061"}]}'),
    [null, false, -0.0125, 'escaped" , ] \\ string', { κ: 'a' }]);
  assert.throws(() => parseEnvelope(prefix+'{"κ":1,"\\u03ba":2}]}'), /Duplicate JSON key/);
});

test('strict numeric checks include standalone, nested and exponent forms', () => {
  for (const n of ['9007199254740992','-9007199254740993','9.007199254740992e15','-1e999','1E+309']) {
    for (const raw of [n,'[null,true,false,'+n+' ]','{"a":[{"k":\r\n'+n+'\t}]}'])
      assert.throws(()=>parseStrictJson(raw), /Non-finite or unsafe integer/);
  }
  for (const n of ['-0','-1e-999','5e-324','9007199254740991','-9007199254740991','1.25E+2','0.0001']) {
    assert.ok(Object.is(parseStrictJson(' '+n+'\n'),JSON.parse(n)));
    assert.deepEqual(parseStrictJson('['+n+']'),[JSON.parse(n)]);
  }
});

test('numeric-looking strings and escaped keys remain data across nested containers', () => {
  const depth=64,wrap=s=>'['.repeat(depth)+s+']'.repeat(depth);
  const raw=wrap('{"1e999":"-9007199254740993","__proto__":[null,true,{"a":"\\"},\\""}]}');
  assert.deepEqual(parseStrictJson(raw),JSON.parse(raw));
  assert.throws(()=>parseStrictJson(wrap('{"1":-0,"\\u0031":true}')),/Duplicate JSON key/);
  assert.throws(()=>parseStrictJson(wrap('{"__proto__":1e999}')),/Non-finite/);
});

test('unknown or malformed doctor/session data is not empty/ready', () => {
  for (const value of [null, {}, { connected: 'false', versionMatch: null }, { connected: true }]) {
    assert.equal(interpret('doctor', raw(value)).state, 'error');
  }
  for (const value of [null, {}, [null], ['session-id']]) assert.equal(interpret('sessions', raw(value)).state, 'error');
});

test('wrong class and wrong search identities/counts cannot establish documentation presence', () => {
  assert.equal(interpret('project', replies.schematic).state, 'error');
  for (const literal of ['1.0', '1e0']) {
    const response = { ...replies.persistence, stdout: replies.persistence.stdout.replace('"total":1', '"total":' + literal) };
    assert.equal(interpret('persistence', response).state, 'observed');
  }
  for (const literal of ['true', '1.5']) {
    const response = { ...replies.persistence, stdout: replies.persistence.stdout.replace('"total":1', '"total":' + literal) };
    assert.equal(interpret('persistence', response).state, 'error');
  }
  for (const value of [
    { query: 'wrong', total: 0, matches: [] },
    { query: 'waitForPersistReady', total: 1, matches: [] },
    { query: 'waitForPersistReady', total: 1, matches: [{ name: 'X', matchedMethods: ['wrong'] }] },
    { query: 'waitForPersistReady', total: -1, matches: [] },
  ]) assert.equal(interpret('persistence', raw(value)).state, 'error');
});

test('process exit, timeout and truncated captures retain raw evidence but fail', () => {
  for (const extra of [{ exit_code: 1 }, { transport: 'timeout' }, { transport: 'output-limit' }, { transport: 'spawn-error' }]) {
    const obs = interpret('doctor', { ...replies.doctor, ...extra });
    assert.equal(obs.state, 'error');
    assert.equal(obs.stdout, replies.doctor.stdout);
    assert.match(obs.stdout_sha256, /^[0-9a-f]{64}$/);
  }
  assert.equal(summarize(all(), false).connection, 'error');
  assert.equal(summarize(all().slice(0, 2), true).state, 'incomplete');
});

test('D-only absolute paths reject C, relative, drive-relative, UNC/device and ADS', () => {
  for (const path of ['C:/tmp/x', 'D:x', '../x', '\\\\server\\x', '\\\\?\\D:\\x', 'D:/x:stream', 'D:/x\0']) {
    assert.throws(() => requireDPath(path));
  }
  assert.equal(requireDPath('D:/project with spaces/x.exe'), 'D:\\project with spaces\\x.exe');
});

test('native transport handles split UTF8, stderr and metacharacters without shell', async () => {
  const result = await runProcess(process.execPath,
    ['-e', "process.stdout.write(Buffer.from([0xe4]));setTimeout(()=>{process.stdout.write(Buffer.from([0xb8,0xad]));process.stderr.write('err')},10)", '$(echo secret); &'], 2000);
  assert.equal(result.transport, 'completed');
  assert.equal(result.stdout, '中');
  assert.equal(result.stderr, 'err');
});

test('native transport bounds real hanging process, output flood and missing binary', async () => {
  assert.equal((await runProcess(process.execPath, ['-e', 'setInterval(()=>{},1000)'], 100)).transport, 'timeout');
  assert.equal((await runProcess(process.execPath, ['-e', "process.stdout.write('x'.repeat(5*1024*1024))"], 5000)).transport, 'output-limit');
  assert.equal((await runProcess(resolve('nonexistent-program.exe'), [], 1000)).transport, 'spawn-error');
});

test('ordered allowlist only; source documentation is never executed; report emitted for schema check',
  { skip: process.platform !== 'win32' || !/^D:/i.test(resolve('.')) }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jlceda-read-'));
  try {
    const binary = join(dir, 'fake.exe');
    await writeFile(binary, 'synthetic binary');
    const calls = [];
    let running = false;
    const report = await probe(binary, 1000, async (_binary, args) => {
      assert.equal(running, false); running = true;
      const index = calls.length; calls.push(args);
      await new Promise((r) => setTimeout(r, 1));
      running = false;
      return replies[Object.keys(OPERATIONS)[index]];
    });
    assert.deepEqual(calls, Object.values(OPERATIONS));
    assert.ok(calls.every((args) => !args.includes('invoke') && !args.includes('open')));
    assert.equal(report.summary.connection, 'unavailable');
    const outDir = resolve('../../.runtime/jlceda-r1-ci');
    await mkdir(outDir, { recursive: true });
    await writeFile(join(outDir, 'synthetic-report.json'), JSON.stringify(report));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('deadline stops sequence and binary mutation invalidates probe',
  { skip: process.platform !== 'win32' || !/^D:/i.test(resolve('.')) }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jlceda-deadline-'));
  try {
    const binary = join(dir, 'fake.exe'); await writeFile(binary, 'initial');
    let calls = 0;
    const timeout = await probe(binary, 1000, async () => { calls++; return { ...replies.version, transport: 'timeout' }; });
    assert.equal(calls, 1); assert.equal(timeout.summary.state, 'incomplete');
    calls = 0;
    const changed = await probe(binary, 1000, async () => {
      const result = replies[Object.keys(OPERATIONS)[calls++]];
      await writeFile(binary, 'replaced'); return result;
    });
    assert.equal(changed.binary.unchanged, false); assert.equal(changed.summary.state, 'incomplete');
    for (const deadline of [0, 99, 30001, NaN, 1.1]) await assert.rejects(probe(binary, deadline));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('CLI rejects unknown flags and C paths before native execution', async () => {
  const child = spawnSync(process.execPath, ['build/cli.js', '--cli', 'C:/x', '--output', 'C:/out.json'], { encoding: 'utf8' });
  assert.equal(child.status, 1); assert.match(child.stderr, /absolute D:/);
  const badFlag = spawnSync(process.execPath, ['build/cli.js', '--code', 'run this'], { encoding: 'utf8' });
  assert.equal(badFlag.status, 1); assert.match(badFlag.stderr, /Unknown/);
});

test('CLI refuses existing file, invalid deadline and parent junction outside D without calls',
  { skip: process.platform !== 'win32' || !/^D:/i.test(resolve('.')) }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jlceda-cli-'));
  try {
    const binary = join(dir, 'fake.exe'), output = join(dir, 'existing.json');
    await writeFile(binary, 'not an executable'); await writeFile(output, 'keep original');
    const call = (file, extra = []) => spawnSync(process.execPath,
      ['build/cli.js', '--cli', binary, '--output', file, ...extra], { encoding: 'utf8' });
    assert.match(call(output).stderr, /EEXIST/);
    assert.equal(await readFile(output, 'utf8'), 'keep original');
    const invalid = call(join(dir, 'invalid.json'), ['--timeout-ms', '99']);
    assert.match(invalid.stderr, /timeout-ms/);
    await assert.rejects(readFile(join(dir, 'invalid.json')));
    const { symlink } = await import('node:fs/promises');
    await symlink('C:\\Windows', join(dir, 'outside'), 'junction');
    assert.match(call(join(dir, 'outside', 'eda-must-not-write.json')).stderr, /absolute D:/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
