/** Filesystem boundary for the scoped A1 endpoint readback. No host calls or source writes. */
import {createHash} from 'node:crypto';
import {lstat, realpath} from 'node:fs/promises';
import {basename,dirname,join} from 'node:path';
import {inventory} from './project-inventory.js';
import {parseEnvelope,requireDPath} from './probe.js';
import {observeScopedPagePreflight} from './scoped-page-preflight.js';
import {readSourceInput,recheckSourceInput} from './source-input.js';
import {within} from './source-preflight.js';

const receiptNames = {
  editor:'editor-observation.json', launch:'launch.json', lifecycle:'lifecycle-observation.json',
  before:'pre-launch-source-inventory.json', after:'external-source-comparison.json',
  probe:'probe-result.json', supervisor:'supervisor-result.json', build:'build-identity.json',
} as const;
type Receipt = keyof typeof receiptNames;
const hash=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
const equalFiles=(a:ReadonlyMap<string,Buffer>, b:ReadonlyMap<string,Buffer>)=>
  a.size===b.size&&[...a].every(([path,bytes])=>b.get(path)?.equals(bytes));

async function directory(requested:string) {
  const path=requireDPath(requested);
  const stat=await lstat(path);
  const canonical=requireDPath(await realpath(path));
  if(!stat.isDirectory()||stat.isSymbolicLink()||canonical.toLowerCase()!==path.toLowerCase())
    throw Error('Canonical D: directory without symlink or junction required');
  return canonical;
}

export async function loadScopedEndpointInputs(request:{manifest:string;run:string;board_uuid:string;page_uuid:string;
  inventory_sha256:string;capture_sha256:string}) {
  if(request.capture_sha256.length!==64||/[^0-9a-f]/.test(request.capture_sha256)) throw Error('Explicit editor capture digest required');
  const manifest=await readSourceInput(request.manifest,16*1024*1024);
  const originalRoot=await directory(dirname(requireDPath(request.manifest)));
  if(manifest.path!==join(originalRoot,basename(manifest.path))||!/\.eprj3$/i.test(manifest.path))
    throw Error('Expected canonical complete EPRJ3 project');
  const run=await directory(request.run);
  if(within(originalRoot,run)||within(run,originalRoot)) throw Error('Run and original project directories must be disjoint');
  const project_root=await directory(join(run,'input','project'));
  const files=await inventory(originalRoot);
  if(!files.get(basename(manifest.path))?.equals(manifest.bytes)) throw Error('Original manifest changed while inventorying');
  const copy=await inventory(project_root);
  if(!equalFiles(files,copy)) throw Error('Retained run project does not match fixed original');
  const preflight=observeScopedPagePreflight(basename(manifest.path),files,{
    board_uuid:request.board_uuid,page_uuid:request.page_uuid,inventory_sha256:request.inventory_sha256,multiunit:true,
  });
  if(!preflight.source_identity) throw Error('Scoped multiunit source identity missing');
  const sources=await Promise.all((Object.keys(receiptNames) as Receipt[]).map(async key=>{
    const path=join(run,receiptNames[key]);
    const input=await readSourceInput(path,16*1024*1024);
    if(input.path!==path) throw Error(`Receipt path is not canonical: ${key}`);
    if(key==='editor'&&hash(input.bytes)!==request.capture_sha256) throw Error('Editor capture digest mismatch');
    const text=new TextDecoder('utf-8',{fatal:true}).decode(input.bytes);
    const value=parseEnvelope('{"ok":true,"value":'+text+'}');
    if(!value||typeof value!=='object'||Array.isArray(value)) throw Error(`Run receipt must be an object: ${key}`);
    return {key,input,value:value as Record<string,unknown>,sha256:hash(input.bytes)};
  }));
  const receipt=(key:Receipt)=>sources.find(entry=>entry.key===key)!.value;
  return {files, manifest_name:basename(manifest.path), project_root, run, preflight, source_identity:preflight.source_identity, receipt,
    receipt_digests:Object.fromEntries(sources.map(({key,sha256})=>[receiptNames[key],sha256])),
    async recheck(){
      if(await directory(originalRoot)!==originalRoot||await directory(project_root)!==project_root||await directory(run)!==run)
        throw Error('Scoped input directory changed');
      await Promise.all(sources.map(source=>recheckSourceInput(source.input)));
      const [originalAfter,copyAfter]=await Promise.all([inventory(originalRoot),inventory(project_root)]);
      if(!equalFiles(files,originalAfter)||!equalFiles(files,copyAfter)) throw Error('Original or retained project changed during replay');
    },
  };
}
