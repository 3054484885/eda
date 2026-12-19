import test from 'node:test';
import assert from 'node:assert/strict';
import {lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {runIndependentHostReadback} from '../build/owned-independent-readback-runner.js';
import {computeIndependentReadbackReceiptSha256} from '../build/independent-host-readback.js';
import {
  createRealIndependentReadbackDriver,
  RealReadbackStartupBlockedError,
} from '../build/real-independent-readback-driver.js';

for (const phase of ['first', 'second']) {
  test(`real E5 ${phase} startup stays blocked even with a D: project and snapshot`, async () => {
    const root = `D:/gptwork/e5-not-created/${phase}`;
    const project = `${root}/project`;
    const sourceSnapshot = new Map([['Fixture.eprj3', Buffer.from('{}')]]);
    await assert.rejects(
      createRealIndependentReadbackDriver().start({
        runId: `e5-${phase}`,
        isolationRoot: root,
        projectRoot: project,
        sourceSnapshot,
        phase,
        inputRoot: project,
      }),
      error => error instanceof RealReadbackStartupBlockedError
        && error.code === 'E5_HOST_ISOLATION_UNVERIFIED'
        && error.phase === phase,
    );
  });
}

test('real E5 supervisor rejects unverified isolation before allocating run directories', {
  skip: process.platform !== 'win32' && 'requires Windows and a D: project temp directory',
}, async t => {
  const temp = await realpath(tmpdir());
  assert.match(temp, /^D:\\/i, 'load scripts/project-env.ps1 before running this test');
  const root = await mkdtemp(join(temp, 'm41-e5-real-preflight-'));
  t.after(async () => {
    const resolvedRoot = await realpath(root);
    assert.equal(resolvedRoot.toLowerCase(), root.toLowerCase());
    assert.equal(dirname(resolvedRoot).toLowerCase(), temp.toLowerCase());
    await rm(resolvedRoot, {recursive: true, force: true});
  });

  const sourceRoot = join(root, 'source');
  const runRoot = join(root, 'run');
  const firstIsolationRoot = join(runRoot, 'first');
  const secondIsolationRoot = join(runRoot, 'second');
  const outputRoot = join(runRoot, 'output');
  const manifestPath = 'Fixture.eprj3';
  const manifest = Buffer.from('{"format":"folder"}\n');
  const sheet = Buffer.from([0x00, 0xff, 0x0a]);
  const sheetPath = join(sourceRoot, 'sch', 'Main', 'Page.esch2');
  await mkdir(dirname(sheetPath), {recursive: true});
  await writeFile(join(sourceRoot, manifestPath), manifest);
  await writeFile(sheetPath, sheet);

  await assert.rejects(runIndependentHostReadback({
    sourceRoot, manifestPath, firstIsolationRoot, secondIsolationRoot, outputRoot,
    runtimeRoot: join(root, 'runtime'),
    scope: [{kind: 'manifest', id: manifestPath}],
    driver: createRealIndependentReadbackDriver(),
  }), error => error instanceof RealReadbackStartupBlockedError
    && error.code === 'E5_HOST_ISOLATION_UNVERIFIED'
    && error.phase === 'first');

  for (const path of [runRoot, firstIsolationRoot, secondIsolationRoot, outputRoot]) {
    await assert.rejects(lstat(path), {code: 'ENOENT'});
  }
  assert.deepEqual(await readdir(root), ['source']);
  assert.deepEqual(await readFile(join(sourceRoot, manifestPath)), manifest);
  assert.deepEqual(await readFile(sheetPath), sheet);
});

test('E5 second preflight refusal preserves completed first-stage evidence and never reports full success', {
  skip: process.platform !== 'win32' && 'requires Windows and a D: project temp directory',
}, async t => {
  const temp = await realpath(tmpdir());
  assert.match(temp, /^D:\\/i, 'load scripts/project-env.ps1 before running this test');
  const root = await mkdtemp(join(temp, 'm41-e5-second-preflight-'));
  t.after(async () => {
    const resolvedRoot = await realpath(root);
    assert.equal(resolvedRoot.toLowerCase(), root.toLowerCase());
    assert.equal(dirname(resolvedRoot).toLowerCase(), temp.toLowerCase());
    await rm(resolvedRoot, {recursive: true, force: true});
  });

  const {createHash} = await import('node:crypto');
  const sha = bytes => createHash('sha256').update(bytes).digest('hex');
  const sourceRoot = join(root, 'source');
  const firstRoot = join(root, 'first');
  const secondRoot = join(root, 'second');
  const outputRoot = join(root, 'output');
  const manifestPath = 'Fixture.eprj3';
  const manifest = Buffer.from('{"format":"folder"}\n');
  const page = Buffer.from([0x00, 0xff, 0x0a, 0x7f]);
  const expectedFiles = new Map([
    [manifestPath, manifest],
    ['sch/Main/Page.esch2', page],
  ]);
  await mkdir(join(sourceRoot, 'sch', 'Main'), {recursive: true});
  await writeFile(join(sourceRoot, manifestPath), manifest);
  await writeFile(join(sourceRoot, 'sch', 'Main', 'Page.esch2'), page);

  const preflightPhases = [];
  const startPhases = [];
  const lifecycle = [];
  let firstStartInput;
  let firstStageEvidence;
  let resolvedResult;
  const driver = {
    async preflight({phase}) {
      preflightPhases.push(phase);
      if (phase !== 'second') return;

      assert.deepEqual(preflightPhases, ['first', 'second']);
      assert.deepEqual(startPhases, ['first']);
      assert.deepEqual(lifecycle, ['save', 'persist', 'readback', 'close', 'exit', 'dispose']);
      assert.equal(firstStartInput.phase, 'first');
      assert.equal(firstStartInput.projectRoot, join(firstRoot, 'project'));
      assert.equal(firstStartInput.isolationRoot, firstRoot);
      assert.deepEqual(firstStartInput.sourceSnapshot, expectedFiles);
      assert.deepEqual(firstStageEvidence, {
        save: {result: 'saved'},
        persist: {result: 'ready', pending_documents: []},
        readback: {
          manifest_path: manifestPath,
          snapshot_id: firstStartInput.snapshotId,
          artifacts: [{
            kind: 'manifest',
            id: manifestPath,
            state: 'observed',
            comparison_sha256: sha(manifest),
          }],
        },
        close: {result: 'project-closed'},
        exit: {exit_code: 0, child_tree: 'census-complete', remaining_pids: []},
      });
      assert.deepEqual(await readFile(join(firstRoot, 'project', manifestPath)), manifest);
      assert.deepEqual(await readFile(join(firstRoot, 'project', 'sch', 'Main', 'Page.esch2')), page);
      await assert.rejects(lstat(secondRoot), {code: 'ENOENT'});

      throw new RealReadbackStartupBlockedError('second');
    },
    async start(input) {
      startPhases.push(input.phase);
      assert.equal(input.phase, 'first', 'the second host must never start');
      firstStartInput = input;
      return {
        run_id: input.runId,
        pid: 1201,
        process_started_ms: 123456,
        isolation_root: input.isolationRoot,
        project_root: input.projectRoot,
        async save() {
          lifecycle.push('save');
          const evidence = {result: 'saved'};
          firstStageEvidence = {...firstStageEvidence, save: evidence};
          return evidence;
        },
        async persist() {
          lifecycle.push('persist');
          const evidence = {result: 'ready', pending_documents: []};
          firstStageEvidence = {...firstStageEvidence, persist: evidence};
          return evidence;
        },
        async readback() {
          lifecycle.push('readback');
          const evidence = {
            manifest_path: manifestPath,
            snapshot_id: input.snapshotId,
            artifacts: [{
              kind: 'manifest',
              id: manifestPath,
              state: 'observed',
              comparison_sha256: sha(manifest),
            }],
          };
          firstStageEvidence = {...firstStageEvidence, readback: evidence};
          return evidence;
        },
        async close() {
          lifecycle.push('close');
          const evidence = {result: 'project-closed'};
          firstStageEvidence = {...firstStageEvidence, close: evidence};
          return evidence;
        },
        async waitForExit() {
          lifecycle.push('exit');
          const evidence = {exit_code: 0, child_tree: 'census-complete', remaining_pids: []};
          firstStageEvidence = {...firstStageEvidence, exit: evidence};
          return evidence;
        },
        async dispose() {
          lifecycle.push('dispose');
        },
      };
    },
  };

  const pending = runIndependentHostReadback({
    sourceRoot,
    manifestPath,
    firstIsolationRoot: firstRoot,
    secondIsolationRoot: secondRoot,
    outputRoot,
    runtimeRoot: join(root, 'runtime'),
    scope: [{kind: 'manifest', id: manifestPath}],
    driver,
  }).then(result => {
    resolvedResult = result;
    return result;
  });
  await assert.rejects(pending, error => error instanceof RealReadbackStartupBlockedError
    && error.code === 'E5_HOST_ISOLATION_UNVERIFIED'
    && error.phase === 'second');

  assert.equal(resolvedResult, undefined, 'a rejected second phase cannot return a complete E5 verification');
  assert.deepEqual(preflightPhases, ['first', 'second']);
  assert.deepEqual(startPhases, ['first']);
  assert.deepEqual(await readFile(join(sourceRoot, manifestPath)), manifest);
  assert.deepEqual(await readFile(join(sourceRoot, 'sch', 'Main', 'Page.esch2')), page);
  assert.deepEqual(await readFile(join(firstRoot, 'project', manifestPath)), manifest);
  assert.deepEqual(await readFile(join(firstRoot, 'project', 'sch', 'Main', 'Page.esch2')), page);
  await assert.rejects(lstat(secondRoot), {code: 'ENOENT'});

  const report = JSON.parse(await readFile(join(outputRoot, 'e5-independent-readback.json'), 'utf8'));
  assert.equal(report.kind, 'independent-host-readback-checkpoint');
  assert.equal(report.status, 'blocked');
  assert.equal(report.completed_phase, 'first');
  assert.deepEqual(report.blocked_at, {
    phase: 'second',
    operation: 'preflight',
    code: 'E5_HOST_ISOLATION_UNVERIFIED',
  });
  assert.deepEqual(report.second, {
    run_id: report.second.run_id,
    phase: 'second',
    preflight: 'rejected',
    start: 'not-run',
  });
  assert.equal(report.verification, undefined, 'a partial checkpoint must never be represented as successful E5 verification');
  assert.equal(report.independent_readback, undefined, 'the second process never produced an independent readback');
  assert.equal(report.frozen_manifest_json, manifest.toString('utf8'));
  assert.equal(report.saved_readback.readback_observation.snapshot_id, firstStartInput.snapshotId);

  let parentReceiptId = null;
  for (const key of ['save', 'persist', 'saved_readback', 'close', 'exit', 'freeze']) {
    const receipt = report[key];
    assert.equal(receipt.parent_receipt_id, parentReceiptId, `${key} must remain in the first-run receipt chain`);
    assert.equal(receipt.receipt_sha256, computeIndependentReadbackReceiptSha256(receipt), `${key} receipt digest must remain verifiable`);
    parentReceiptId = receipt.receipt_id;
  }
});
