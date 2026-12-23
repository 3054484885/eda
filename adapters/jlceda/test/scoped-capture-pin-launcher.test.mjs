import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const root = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const runName = `unit-missing-capture-pin-${randomUUID().replaceAll('-', '').slice(0, 20)}`;
const runDir = resolve(root, '.runtime', `scoped-host-${runName}`);
const script = resolve(root, 'scripts/run-scoped-host-export.ps1');

test('ENET execution without its preflight project identity fails before creating a run directory', t => {
  const result = spawnSync('pwsh', [
    '-NoProfile', '-File', script,
    '-RunName', runName,
    '-SourceRoot', resolve(root, '.runtime', 'missing-source-fixture'),
    '-InventoryReceipt', resolve(root, '.runtime', 'missing-inventory.json'),
    '-ReferenceReport', resolve(root, '.runtime', 'missing-reference.json'),
    '-RuntimeRoot', resolve(root, '.runtime', 'missing-runtime'),
    '-ExecutableSha256', 'a'.repeat(64),
    '-EngineSha256', 'b'.repeat(64),
    '-AcquisitionRevision', 'c'.repeat(40),
    '-ManifestName', 'project.eprj3',
    '-BoardUuid', 'd'.repeat(16),
    '-PageUuid', 'e'.repeat(16),
    '-ArchiveOnly', '-CaptureEnet',
  ], { encoding: 'utf8', windowsHide: true, timeout: 10_000 });
  if (result.error?.code === 'ENOENT') {
    t.skip('PowerShell 7 is unavailable on this host');
    return;
  }
  assert.ifError(result.error);
  assert.notEqual(result.status, 0, result.stdout);
  assert.match(result.stderr, /CaptureEnet execution requires the preflight project identity pin/);
  assert.equal(existsSync(runDir), false, 'failure must occur before creating the private run directory');
});