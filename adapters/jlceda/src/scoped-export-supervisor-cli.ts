import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {verifyScopedExport} from './scoped-export-supervisor.js';

const [root, engineSha, ...rest] = process.argv.slice(2);
if (!root || !engineSha || rest.length) throw new Error('Usage: node scoped-export-supervisor-cli.js RUN_DIR EXPECTED_ENGINE_SHA256');
const read = (name: string) => JSON.parse(readFileSync(join(root, name), 'utf8'));
const launch = read('launch.json');
const life = read('lifecycle-observation.json');
const comparison = read('external-source-comparison.json');
if (life.supervisor_run_id !== launch.supervisor_run_id || life.pid !== launch.pid || life.exited !== true ||
    life.exit_code !== 0 || !Array.isArray(life.possible_residual_pids) || life.possible_residual_pids.length !== 0 ||
    life.census_error !== null || comparison.supervisor_run_id !== launch.supervisor_run_id ||
    comparison.pid !== launch.pid || comparison.original !== 'equal' || comparison.copy !== 'equal') {
  throw new Error('Scoped export lifecycle or inventory observation mismatch');
}
const observation = verifyScopedExport({...launch, engine_sha256: engineSha}, read('probe-result.json'),
  readFileSync(join(root, 'host-readback.enet')));
console.log(JSON.stringify({status: 'scoped-export-consistent', run_id: observation.supervisor_run_id, receipt: null, enet: observation.enet,
  source_authenticated: false, engineering_verified: false}));
