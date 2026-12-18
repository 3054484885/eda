import {createHash} from 'node:crypto';
import {existsSync, readFileSync, realpathSync} from 'node:fs';
import {join, win32} from 'node:path';
import {RA6E2_INVENTORY_SHA, replayRa6e2Pcb2PinControls, replayRa6e2Pcb2PinSweep} from './scoped-pin-controls-replay.js';

import {inventory} from './project-inventory.js';
import {observeRa6e2PinLocatorCandidates, ra6e2PinSweepCases} from './ra6e2-pin-locator-candidates.js';

const [run, reference, engineSha, frozenSource, ...rest] = process.argv.slice(2);
if (!run || !reference || !engineSha || rest.length)
  throw Error('Usage: node scoped-pin-controls-replay-cli.js RUN_DIR FROZEN_REFERENCE_JSON EXPECTED_ENGINE_SHA256 [FROZEN_SOURCE_DIR]');
const root = realpathSync(run);
const inputRoot = join(root, 'input', 'project');
if (process.platform !== 'win32' || !/^D:\\/iu.test(root) || realpathSync(inputRoot) !== inputRoot)
  throw Error('Replay requires the original canonical D: run location');
if (existsSync(join(root, 'supervisor-failure.json'))) throw Error('Run has a supervisor failure receipt');
const read = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
const fromRun = (name: string) => {
  const path = win32.join(root, name);
  if (realpathSync(path) !== path) throw Error('Run evidence path is not canonical');
  return read(path);
};
const input = {
  launch: fromRun('launch.json'), lifecycle: fromRun('lifecycle-observation.json'),
  before: fromRun('pre-launch-source-inventory.json'), after: fromRun('external-source-comparison.json'),
  probe: fromRun('probe-result.json'), build: fromRun('build-identity.json'), supervisor: fromRun('supervisor-result.json'),
};
const expected = {engineSha, inventorySha: RA6E2_INVENTORY_SHA, inventory: read(reference).inventory,
  projectUuid: createHash('sha256').update(inputRoot).digest('hex')};

if (frozenSource !== undefined) {
  if (!/^D:\\/iu.test(frozenSource) || realpathSync(frozenSource) !== frozenSource)
    throw Error('Sweep replay requires a canonical D: frozen source directory');
  const files = await inventory(frozenSource);
  const cases = ra6e2PinSweepCases(observeRa6e2PinLocatorCandidates(files));
  const after = await inventory(frozenSource);
  if (after.size !== files.size || [...files].some(([path, bytes]) => !after.get(path)?.equals(bytes)))
    throw Error('Frozen source changed during sweep replay');
  console.log(JSON.stringify(replayRa6e2Pcb2PinSweep(input, expected, cases)));
} else {
  console.log(JSON.stringify(replayRa6e2Pcb2PinControls(input, expected)));
}
