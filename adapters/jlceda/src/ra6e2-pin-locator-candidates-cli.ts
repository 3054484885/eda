import {resolve} from 'node:path';
import {realpath} from 'node:fs/promises';
import {inventory} from './project-inventory.js';
import {requireDPath} from './probe.js';
import {observeRa6e2PinLocatorCandidates} from './ra6e2-pin-locator-candidates.js';
import {validateOwnedPinSelectionRequest} from './owned-editor-probe.cjs';

async function main() {
  const [directory, mode, ...extra] = process.argv.slice(2);
  if (!directory || (mode !== undefined && mode !== '--pin-cases') || extra.length)
    throw Error('Usage: ra6e2-pin-locator-candidates-cli <frozen-source-directory> [--pin-cases]');
  const path = requireDPath(directory);
  if (path !== resolve(path) || await realpath(path) !== path) throw Error('Expected canonical D: source directory');
  const files = await inventory(path);
  const result = observeRa6e2PinLocatorCandidates(files);
  const after = await inventory(path);
  if (after.size !== files.size || [...files].some(([p,b]) => !after.get(p)?.equals(b))) throw Error('Frozen source changed during read');
  if (mode === '--pin-cases') {
    const cases = result.components.flatMap(({designator, rows}) => rows.map(({number}) => ({
      case_id: `${designator}/${number}`,
      designator,
      pin_number: number,
    })));
    // Apply the same request contract as the host. Only cases are written to stdout.
    const request = validateOwnedPinSelectionRequest({
      board_uuid: result.pcb_uuid,
      project_uuid: result.inventory_sha256,
      cases,
    });
    console.log(JSON.stringify({cases: request.cases}));
    return;
  }
  console.log(JSON.stringify(result));
}
main().catch((e: unknown) => {console.error(e instanceof Error ? e.message : String(e)); process.exitCode = 1;});
