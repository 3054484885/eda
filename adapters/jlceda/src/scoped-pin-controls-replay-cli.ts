import {createHash} from 'node:crypto';
import {existsSync, readFileSync, realpathSync} from 'node:fs';
import {join, win32} from 'node:path';
import {RA6E2_INVENTORY_SHA, replayRa6e2Pcb2PinControls} from './scoped-pin-controls-replay.js';

const [run, reference, engineSha, ...rest] = process.argv.slice(2);
if (!run || !reference || !engineSha || rest.length)
  throw Error('Usage: node scoped-pin-controls-replay-cli.js RUN_DIR FROZEN_REFERENCE_JSON EXPECTED_ENGINE_SHA256');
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
console.log(JSON.stringify(replayRa6e2Pcb2PinControls({
  launch: fromRun('launch.json'), lifecycle: fromRun('lifecycle-observation.json'),
  before: fromRun('pre-launch-source-inventory.json'), after: fromRun('external-source-comparison.json'),
  probe: fromRun('probe-result.json'), build: fromRun('build-identity.json'), supervisor: fromRun('supervisor-result.json'),
}, {engineSha, inventorySha: RA6E2_INVENTORY_SHA, inventory: read(reference).inventory,
  projectUuid: createHash('sha256').update(inputRoot).digest('hex')})));
