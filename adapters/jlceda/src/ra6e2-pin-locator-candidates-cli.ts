import {resolve} from 'node:path';
import {realpath} from 'node:fs/promises';
import {inventory} from './project-inventory.js';
import {requireDPath} from './probe.js';
import {observeRa6e2PinLocatorCandidates} from './ra6e2-pin-locator-candidates.js';

async function main() {
  if (process.argv.length !== 3) throw Error('Usage: ra6e2-pin-locator-candidates-cli <frozen-source-directory>');
  const path = requireDPath(process.argv[2]!);
  if (path !== resolve(path) || await realpath(path) !== path) throw Error('Expected canonical D: source directory');
  const files = await inventory(path);
  const result = observeRa6e2PinLocatorCandidates(files);
  const after = await inventory(path);
  if (after.size !== files.size || [...files].some(([p,b]) => !after.get(p)?.equals(b))) throw Error('Frozen source changed during read');
  console.log(JSON.stringify(result));
}
main().catch((e: unknown) => {console.error(e instanceof Error ? e.message : String(e)); process.exitCode = 1;});
