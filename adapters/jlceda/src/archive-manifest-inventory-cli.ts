import { basename } from 'node:path';
import { readSourceInput,recheckSourceInput } from './source-input.js';
import { archiveManifestInventory } from './source-project.js';

async function main() {
  const [requested,...extra]=process.argv.slice(2);
  if(!requested||extra.length) throw new Error('Expected one absolute D: .eprj3 manifest path');
  const input=await readSourceInput(requested,16*1024*1024);
  const report=archiveManifestInventory(basename(input.path),input.bytes);
  await recheckSourceInput(input);
  console.log(JSON.stringify(report));
}

main().catch((error:unknown)=>{
  console.error(JSON.stringify({error:error instanceof Error?error.message:String(error)}));
  process.exitCode=1;
});
