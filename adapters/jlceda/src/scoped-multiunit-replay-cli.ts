/** Read-only replay: the source witness comes from a separate, pinned full project. */
import {basename, dirname} from 'node:path';
import {parseEnvelope} from './probe.js';
import {inventory} from './project-inventory.js';
import {readSourceInput, recheckSourceInput} from './source-input.js';
import {observeScopedPagePreflight} from './scoped-page-preflight.js';
import {verifyScopedMultiunitHistoricalPageCapture} from './historical-page-capture.js';

async function main() {
  const [manifestArg,captureArg,board_uuid,page_uuid,inventory_sha256,project_uuid,session_id,...extra]=process.argv.slice(2);
  if(!manifestArg||!captureArg||!board_uuid||!page_uuid||!inventory_sha256||!project_uuid||!session_id||extra.length)
    throw Error('Expected: <pinned .eprj3 manifest> <editor-observation.json> <board UUID> <page UUID> <pinned inventory SHA-256> <host project UUID> <host session ID>');
  const manifest=await readSourceInput(manifestArg,16*1024*1024);
  if(!/\.eprj3$/i.test(manifest.path))throw Error('Expected full EPRJ3 project with sibling source files');
  const files=await inventory(dirname(manifest.path));
  if(!files.get(basename(manifest.path))?.equals(manifest.bytes))throw Error('Manifest changed while inventorying source');
  const preflight=observeScopedPagePreflight(basename(manifest.path),files,{board_uuid,page_uuid,inventory_sha256,multiunit:true});
  if(!preflight.source_identity)throw Error('Independent source identity missing');
  const capture=await readSourceInput(captureArg,16*1024*1024);
  const text=new TextDecoder('utf-8',{fatal:true}).decode(capture.bytes);
  JSON.parse(text);
  const observation=parseEnvelope('{"ok":true,"value":'+text+'}') as Record<string,unknown>;
  if(observation.session_id!==session_id)throw Error('Editor observation session mismatch');
  const summary=verifyScopedMultiunitHistoricalPageCapture(observation.handshake,{project_uuid,page_uuid,session_id},preflight.selected,preflight.source_identity);
  await recheckSourceInput(capture);
  const after=await inventory(dirname(manifest.path));
  if(after.size!==files.size||[...files].some(([path,bytes])=>!after.get(path)?.equals(bytes)))throw Error('Source changed during replay');
  console.log(JSON.stringify({summary, inventory_sha256, source_page_sha256:preflight.selected.sha256},null,2));
}
main().catch(error=>{console.error(error instanceof Error?error.message:'Scoped multiunit replay failed');process.exitCode=1;});
