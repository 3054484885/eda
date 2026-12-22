import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../build/independent-revision-witness-cli.js', import.meta.url));
const sha = (value) => createHash('sha256').update(value).digest('hex');
const artifact = (kind, locator, content) => ({
  kind, locator, bytes: Buffer.byteLength(content), sha256: sha(content),
  revision: 'rev-1', run_id: 'run-1', snapshot_id: 'snap-1', project_uuid: 'project-1', root_sha256: sha('root'),
  authority_evidence_id: 'auth-1', coverage: 'complete'
});
const witness = () => {
  const sourceArtifacts = [
    artifact('manifest', 'P.eprj3', 'project'),
    artifact('schematic-page', 'sch/P1.esch2', 'schematic'),
    artifact('pcb-page', 'pcb/PCB1.epcb2', 'PCB')
  ];
  const inventory = sourceArtifacts.map(({ locator: path, bytes, sha256 }) => ({ path, bytes, sha256 }))
    .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return {
    snapshot: { snapshot_id: 'snap-1', project_uuid: 'project-1', root_sha256: sha('root'), inventory_sha256: sha(JSON.stringify(inventory)), inventory },
    authority: [{ evidence_id: 'auth-1', run_id: 'run-1', snapshot_id: 'snap-1', project_uuid: 'project-1', root_sha256: sha('root'), authority: 'host-readback', observed_value: 'rev-1', locator: 'host/revision', verification_state: 'observed' }],
    artifacts: [...sourceArtifacts, artifact('enet', 'page.enet', 'netlist')],
    runs: [{ run_id: 'run-1', snapshot_id: 'snap-1', project_uuid: 'project-1', root_sha256: sha('root'), host_session_id: 'session-1' }],
    expected_run_id: 'run-1'
  };
};
const invoke = (input, maxBytes) => spawnSync(process.execPath, [cli], {
  input,
  encoding: 'utf8',
  maxBuffer: maxBytes ?? 2 * 1024 * 1024,
  windowsHide: true,
});
const request = (input) => JSON.stringify({ schema_version: 1, kind: 'jlceda-independent-revision-witness-request', input });

test('valid structural witness stays blocked and returns a distinct nonzero gate status', () => {
  const run = invoke(request(witness()));
  assert.equal(run.status, 3);
  const result = JSON.parse(run.stdout);
  assert.equal(result.ok, true);
  assert.equal(result.authority_verifier_available, false);
  assert.equal(result.result.state, 'blocked');
  assert.equal(result.result.statuses.authority, 'unknown');
  assert.ok(result.result.unknowns.includes('trusted authority verifier unavailable'));
});

test('duplicate JSON members are rejected at any nesting level', () => {
  const run = invoke('{"schema_version":1,"schema_version":1,"kind":"jlceda-independent-revision-witness-request","input":{}}');
  assert.equal(run.status, 2);
  assert.equal(JSON.parse(run.stdout).error, 'duplicate-json-member');
});

test('trailing JSON data and non-finite tokens are rejected', () => {
  const trailing = invoke(`${request(witness())} false`);
  const nonFinite = invoke('{"schema_version":1,"kind":"jlceda-independent-revision-witness-request","input":{"x":NaN}}');
  assert.equal(trailing.status, 2);
  assert.equal(JSON.parse(trailing.stdout).error, 'trailing-data');
  assert.equal(nonFinite.status, 2);
  assert.equal(JSON.parse(nonFinite.stdout).error, 'invalid-json');
});

test('caller cannot add a top-level state assertion to the request schema', () => {
  const run = invoke(JSON.stringify({ schema_version: 1, kind: 'jlceda-independent-revision-witness-request', state: 'verified', input: witness() }));
  assert.equal(run.status, 2);
  assert.equal(JSON.parse(run.stdout).error, 'invalid-request-shape');
});

test('oversized input is rejected before JSON parsing', () => {
  const run = invoke(' '.repeat(1024 * 1024 + 1));
  assert.equal(run.status, 2);
  assert.equal(JSON.parse(run.stdout).error, 'input-too-large');
});

test('same request produces byte-identical canonical output', () => {
  const input = request(witness());
  const first = invoke(input);
  const second = invoke(input);
  assert.equal(first.status, 3);
  assert.equal(first.stdout, second.stdout);
});

test('oversized streaming stdin is rejected before the producer finishes', async () => {
  const child = spawn(process.execPath, [cli], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const stdout = [];
  const stderr = [];
  child.stdout.on('data', (chunk) => stdout.push(chunk));
  child.stderr.on('data', (chunk) => stderr.push(chunk));
  let written = 0;
  let didClose = false;
  let unexpectedPipeError = null;
  child.stdin.on('error', (error) => { if (error.code !== 'EPIPE') unexpectedPipeError = error; });
  const producerBytes = 64 * 1024 * 1024;
  const chunk = Buffer.alloc(16 * 1024, 0x20);
  const closed = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => { didClose = true; resolve({ code, signal }); });
  });
  while (written < producerBytes && !didClose) {
    const size = Math.min(chunk.length, producerBytes - written);
    let accepted;
    try { accepted = child.stdin.write(chunk.subarray(0, size)); }
    catch (error) {
      if (error.code === 'EPIPE') break;
      throw error;
    }
    written += size;
    if (!accepted) {
      await Promise.race([
        new Promise((resolve) => child.stdin.once('drain', resolve)),
        closed,
      ]);
    }
  }
  if (!child.stdin.destroyed) child.stdin.end();
  const outcome = await closed;
  assert.equal(outcome.code, 2);
  assert.equal(outcome.signal, null);
  assert.ok(written < producerBytes, `producer wrote ${written} bytes before CLI stopped reading`);
  assert.equal(unexpectedPipeError, null);
  assert.deepEqual(stderr, []);
  assert.equal(JSON.parse(Buffer.concat(stdout).toString('utf8')).error, 'input-too-large');
});
