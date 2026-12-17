import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {validatePathsOnlyReceipt, launchOwnedElectronPaths} from '../build/owned-electron-path-launch.js';
import {PATH_NAMES} from '../build/owned-host-probe.cjs';

const windowsOnly = process.platform === 'win32';
const root = path.resolve(process.cwd(), '.paths-only-receipt-fixture');
const expectedPaths = Object.fromEntries(PATH_NAMES.map(name => [name, path.join(root, name)]));

function validReceipt() {
  return {
    mode: 'paths-only',
    status: 'probe-operations-returned',
    path_probe_scope: 'configured-process-and-electron-paths-only',
    pid: 4321,
    vendor_engine_loaded: false,
    data_directory_initialized: false,
    host_started: false,
    project_opened: false,
    daemon_used: false,
    electron_paths: {...expectedPaths},
    path_environment: {
      HOME: path.join(root, 'home'),
      USERPROFILE: path.join(root, 'home'),
      APPDATA: path.join(root, 'appData'),
      LOCALAPPDATA: path.join(root, 'localAppData'),
      TEMP: path.join(root, 'temp'),
      TMP: path.join(root, 'temp'),
      TMPDIR: path.join(root, 'temp'),
    },
    global_home: path.join(root, 'home'),
    os_temp_dir: path.join(root, 'temp'),
    versions: {node: '22.0.0', electron: '36.0.0'},
  };
}

test('paths-only receipt accepts the complete expected D-drive observation', {skip: !windowsOnly}, () => {
  const receipt = validReceipt();
  assert.equal(validatePathsOnlyReceipt(receipt, 4321, root, expectedPaths), receipt);
});

test('paths-only receipt rejects a mismatch in any Electron path', {skip: !windowsOnly}, () => {
  for (const name of PATH_NAMES) {
    const receipt = validReceipt();
    receipt.electron_paths[name] = path.join(root, 'unexpected', name);
    assert.throws(() => validatePathsOnlyReceipt(receipt, 4321, root, expectedPaths), new RegExp('Electron path receipt mismatch: ' + name));
  }
});

test('paths-only receipt rejects claims that initialization crossed the observation boundary', {skip: !windowsOnly}, () => {
  for (const [field, value] of [
    ['vendor_engine_loaded', true],
    ['data_directory_initialized', true],
    ['host_started', true],
    ['project_opened', true],
    ['daemon_used', true],
  ]) {
    const receipt = validReceipt();
    receipt[field] = value;
    assert.throws(() => validatePathsOnlyReceipt(receipt, 4321, root, expectedPaths), /crossed its allowed initialization boundary/);
  }
});

test('paths-only receipt rejects an incorrect OS path environment alias', {skip: !windowsOnly}, () => {
  for (const key of ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'TMPDIR']) {
    const receipt = validReceipt();
    receipt.path_environment[key] = path.join(root, 'outside', key);
    assert.throws(() => validatePathsOnlyReceipt(receipt, 4321, root, expectedPaths), /environment receipt mismatch/);
  }
  const receipt = validReceipt();
  receipt.global_home = path.join(root, 'outside-home');
  assert.throws(() => validatePathsOnlyReceipt(receipt, 4321, root, expectedPaths), /Node OS path receipt mismatch/);
  const tempReceipt = validReceipt();
  tempReceipt.os_temp_dir = path.join(root, 'outside-temp');
  assert.throws(() => validatePathsOnlyReceipt(tempReceipt, 4321, root, expectedPaths), /Node OS path receipt mismatch/);
});

test('launcher rejects a runtime root outside D before creating output', {skip: !windowsOnly}, async () => {
  const outputRoot = 'C:\\Windows\\Temp\\paths-only-invalid-root-' + process.pid;
  await assert.rejects(launchOwnedElectronPaths({runtimeRoot: process.cwd(), outputRoot}), /D: path/);
  assert.equal(fs.existsSync(outputRoot), false);
});

test('launcher rejects a noncanonical D-drive runtime root before creating output', {skip: !windowsOnly}, async t => {
  const parent = fs.mkdtempSync(path.join(process.cwd(), '.paths-only-symlink-fixture-'));
  const alias = path.join(parent, 'runtime-alias');
  const outputRoot = path.join(parent, 'output');
  try {
    try {
      fs.symlinkSync(process.cwd(), alias, 'junction');
    } catch (error) {
      t.skip('Windows junction creation is unavailable in this environment');
      return;
    }
    await assert.rejects(launchOwnedElectronPaths({runtimeRoot: alias, outputRoot}), /Canonical existing D: path/);
    assert.equal(fs.existsSync(outputRoot), false);
  } finally {
    fs.rmSync(parent, {recursive: true, force: true});
  }
});
