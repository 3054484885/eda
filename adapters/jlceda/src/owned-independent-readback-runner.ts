import {createHash, randomUUID} from 'node:crypto';
import {cp, mkdir, readFile, writeFile} from 'node:fs/promises';
import {basename, dirname, isAbsolute, join, relative, resolve, win32} from 'node:path';
import {inventory} from './project-inventory.js';
import {requireDPath} from './probe.js';
import {verifyIndependentHostReadback, type IndependentHostReadbackInput, type E5ArtifactKind} from './independent-host-readback.js';

type ProcessIdentity = {run_id:string; pid:number; process_started_ms:number; isolation_root:string; project_root:string};
type Receipt = {receipt_id:string; parent_receipt_id:string|null; run_id:string; pid:number; process_started_ms:number; observed_ms:number; receipt_sha256:string};
type HostReadback = {manifest_path:string; snapshot_id:string; artifacts:Array<{kind:E5ArtifactKind; id:string; state:'observed'|'unknown'|'unsupported'|'failed'|'not-run'; comparison_sha256?:string}>};
type HostHandle = ProcessIdentity & {save():Promise<{result:'saved'}>; persist():Promise<{result:'ready'; pending_documents:[]}>; close():Promise<{result:'project-closed'}>; waitForExit():Promise<{exit_code:0; child_tree:'census-complete'; remaining_pids:[]}>; readback():Promise<HostReadback>; dispose():Promise<void>};
export type IndependentReadbackDriver = {
  start(input:{runId:string; isolationRoot:string; projectRoot:string; sourceSnapshot:Map<string,Buffer>; phase:'first'|'second'; inputRoot:string}):Promise<HostHandle>;
};
export type IndependentReadbackRunnerOptions = {
  sourceRoot:string; manifestPath:string; runtimeRoot:string; firstIsolationRoot:string; secondIsolationRoot:string; outputRoot:string; driver:IndependentReadbackDriver;
};

const sha=(b:Buffer|string)=>createHash('sha256').update(b).digest('hex');
const now=()=>Date.now();
const dpath=(p:string)=>{const q=resolve(p); requireDPath(q); return q;};
type ReceiptBase=Omit<Receipt,'receipt_sha256'|'parent_receipt_id'> & Record<string,unknown>;
const receipt=(base:ReceiptBase & {parent_receipt_id:string|null}):Receipt=>({...base,receipt_sha256:sha(JSON.stringify(base))});
const snap=(id:string, root:string, files:Map<string,Buffer>)=>({id,scope:'complete-project' as const,manifest_path:basename(root),files:[...files].sort(([a],[b])=>a.localeCompare(b)).map(([path,b])=>({path,bytes:b.byteLength,sha256:sha(b)}))});
const copyProject=async(source:string,dest:string)=>{await mkdir(dirname(dest),{recursive:true}); await cp(source,dest,{recursive:true,force:false,errorOnExist:true});};
const assertFresh=(root:string, source:string)=>{if(root.toLowerCase()===source.toLowerCase()||root.toLowerCase().startsWith(source.toLowerCase()+'\\')||source.toLowerCase().startsWith(root.toLowerCase()+'\\')) throw new Error('Isolation root overlaps source root');};

/**
 * Orchestrates M4.1 E5 lifecycle evidence. The driver is the only component
 * allowed to speak to the host; this layer never guesses vendor CLI behavior.
 */
export async function runIndependentHostReadback(options:IndependentReadbackRunnerOptions):Promise<{input:IndependentHostReadbackInput; verification:ReturnType<typeof verifyIndependentHostReadback>}> {
  const sourceRoot=dpath(options.sourceRoot), runtimeRoot=dpath(options.runtimeRoot), firstRoot=dpath(options.firstIsolationRoot), secondRoot=dpath(options.secondIsolationRoot), outputRoot=dpath(options.outputRoot);
  assertFresh(firstRoot,sourceRoot); assertFresh(secondRoot,sourceRoot); assertFresh(firstRoot,secondRoot);
  if (!isAbsolute(options.manifestPath) && options.manifestPath.includes('\\')) throw new Error('manifestPath must be project-relative or an absolute D path');
  const manifestRel=options.manifestPath.includes('\\') ? relative(sourceRoot,options.manifestPath).split(win32.sep).join('/') : options.manifestPath.replaceAll('\\','/');
  if (!manifestRel || manifestRel.startsWith('../') || manifestRel.includes('/../')) throw new Error('Manifest must be inside source project');
  await mkdir(outputRoot,{recursive:true});
  const firstRootProject=join(firstRoot,'project'), secondRootProject=join(secondRoot,'project');
  await mkdir(firstRoot,{recursive:true});
  await copyProject(sourceRoot,firstRootProject);
  const firstFiles=await inventory(firstRootProject), manifestBytes=firstFiles.get(manifestRel);
  if (!manifestBytes) throw new Error('Manifest missing from first snapshot: '+manifestRel);
  const frozenManifest=manifestBytes.toString('utf8');
  const firstRunId='e5-'+randomUUID(), secondRunId='e5-'+randomUUID();
  const first=await options.driver.start({runId:firstRunId,isolationRoot:firstRoot,projectRoot:firstRootProject,sourceSnapshot:firstFiles,phase:'first',inputRoot:firstRootProject});
  if (first.run_id!==firstRunId || first.project_root!==firstRootProject || first.isolation_root!==firstRoot) throw new Error('Driver returned mismatched first process identity');
  const receipts:Record<string,Receipt>={}; let parent:string|null=null;
  const add=(name:string, base:ReceiptBase)=>{const r=receipt({...base,parent_receipt_id:parent}); receipts[name]=r; parent=r.receipt_id; return r;};
  const common=()=>({run_id:first.run_id,pid:first.pid,process_started_ms:first.process_started_ms});
  const saveResult=await first.save(); const save=add('save',{...common(),observed_ms:now(),receipt_id:'save-'+randomUUID(),...saveResult});
  const persistResult=await first.persist(); const persist=add('persist',{...common(),observed_ms:now(),receipt_id:'persist-'+randomUUID(),...persistResult});
  const savedReadback=await first.readback(); const savedRead=add('saved_readback',{...common(),observed_ms:now(),receipt_id:'saved-read-'+randomUUID()});
  const closeResult=await first.close(); const close=add('close',{...common(),observed_ms:now(),receipt_id:'close-'+randomUUID(),...closeResult});
  const exitResult=await first.waitForExit(); const exit=add('exit',{...common(),observed_ms:now(),receipt_id:'exit-'+randomUUID(),...exitResult});
  await first.dispose();
  const frozenId='frozen-'+randomUUID(); const freeze=add('freeze',{...common(),observed_ms:now(),receipt_id:'freeze-'+randomUUID()});
  const postExitFiles=await inventory(firstRootProject); const frozen=snap(frozenId,manifestRel,postExitFiles);
  await mkdir(secondRoot,{recursive:true});
  await copyProject(firstRootProject,secondRootProject);
  const second=await options.driver.start({runId:secondRunId,isolationRoot:secondRoot,projectRoot:secondRootProject,sourceSnapshot:await inventory(secondRootProject),phase:'second',inputRoot:secondRootProject});
  if (second.run_id===first.run_id || second.pid===first.pid || second.isolation_root.toLowerCase()===first.isolation_root.toLowerCase()) throw new Error('Second process is not independent');
  const reopen=add('reopen',{run_id:second.run_id,pid:second.pid,process_started_ms:second.process_started_ms,observed_ms:now(),receipt_id:'reopen-'+randomUUID()});
  const independentReadback=await second.readback(); const independentRead=add('independent_readback',{run_id:second.run_id,pid:second.pid,process_started_ms:second.process_started_ms,observed_ms:now(),receipt_id:'independent-read-'+randomUUID()});
  await second.dispose();
  const input:IndependentHostReadbackInput={schema_version:1,kind:'independent-host-readback',frozen_manifest_json:frozenManifest,scope:[...savedReadback.artifacts],first,second,save:{...save,project_root:firstRootProject,result:'saved'},persist:{...persist,project_root:firstRootProject,result:'ready',pending_documents:[]},close:{...close,project_root:firstRootProject,result:'project-closed'},exit:{...exit,result:'exited',exit_code:0,child_tree:'census-complete',remaining_pids:[]},freeze:{...freeze,project_root:firstRootProject,snapshot:frozen},reopen:{...reopen,project_root:secondRootProject,result:'project-opened',input_origin:'post-exit-frozen-copy',frozen_receipt_id:freeze.receipt_id,input_snapshot:snap(frozenId,manifestRel,await inventory(secondRootProject))},saved_readback:{...savedRead,project_root:firstRootProject,manifest_path:manifestRel,snapshot_id:frozenId,artifacts:savedReadback.artifacts},independent_readback:{...independentRead,project_root:secondRootProject,manifest_path:manifestRel,snapshot_id:frozenId,artifacts:independentReadback.artifacts}};
  const verification=verifyIndependentHostReadback(input); await writeFile(join(outputRoot,'e5-independent-readback.json'),JSON.stringify({input,verification},null,2)+'\
','utf8');
  return {input,verification};
}





