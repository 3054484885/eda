import {createHash, randomUUID} from 'node:crypto';
import {cp, lstat, mkdir, open, realpath, rm, writeFile} from 'node:fs/promises';
import {basename, dirname, isAbsolute, join, relative, resolve, win32} from 'node:path';
import {inventory} from './project-inventory.js';
import {auditFrozenCbbBlocks} from './source-project.js';
import {requireDPath} from './probe.js';
import {computeIndependentReadbackReceiptSha256, computeReadbackArtifactPayloadSha256, computeReadbackPayloadSha256, verifyIndependentHostReadback, verifyE5DualEnetReadback, inspectE5EnetDocumentScope, type E5EnetSource, type E5InventoryAudit, type E5InventoryObservation, type IndependentHostReadbackInput, type E5ReadbackArtifact, type E5ArtifactScope} from './independent-host-readback.js';

type ProcessIdentity = {run_id:string; pid:number; process_started_ms:number; isolation_root:string; project_root:string};
type HostReadback = {manifest_path:string; snapshot_id:string; artifacts:E5ReadbackArtifact[]; [field:string]:unknown};
type HostHandle = ProcessIdentity & {save():Promise<{result:'saved'}>; persist():Promise<{result:'ready'; pending_documents:[]}>; close():Promise<{result:'project-closed'}>; waitForExit():Promise<{exit_code:0; child_tree:'census-complete'; remaining_pids:[]}>; readback():Promise<HostReadback>; dispose():Promise<void>};
export type IndependentReadbackDriver = {
  /** Check launch prerequisites without starting the host or creating run directories. */
  preflight(input:{phase:'first'|'second'; runtimeRoot:string; isolationRoot:string}):Promise<void>;
  start(input:{runId:string; isolationRoot:string; projectRoot:string; sourceSnapshot:Map<string,Buffer>; phase:'first'|'second'; inputRoot:string; snapshotId:string}):Promise<HostHandle>;
};
export type IndependentReadbackRunnerOptions = {
  sourceRoot:string; manifestPath:string; runtimeRoot:string; firstIsolationRoot:string; secondIsolationRoot:string; outputRoot:string; expectedSourceInventorySha256?:string; scope:readonly E5ArtifactScope[]; driver:IndependentReadbackDriver;
  /** Supervisor-owned export captures; separate from the host JSON observation. */
  captureEnet?(handle:Readonly<ProcessIdentity>,phase:'saved'|'reopened'):Promise<E5EnetSource|undefined>;
};

const sha=(b:Buffer|string)=>createHash('sha256').update(b).digest('hex');
const now=()=>Date.now();
const dpath=(p:string)=>{
  requireDPath(p);
  const path=resolve(p);
  if (path===win32.parse(path).root) throw new Error('A D: subdirectory is required');
  return path;
};
async function checkDirectory(path:string, allowMissing:boolean):Promise<void> {
  try {
    const stat=await lstat(path);
    const actual=requireDPath(await realpath(path));
    if (!stat.isDirectory() || stat.isSymbolicLink() || actual.toLowerCase()!==path.toLowerCase())
      throw new Error('Canonical D: directory required: '+path);
  } catch (error) {
    if (!allowMissing || (error as NodeJS.ErrnoException).code!=='ENOENT') throw error;
    await checkDirectory(dirname(path), true);
  }
}
async function checkFreshDirectory(path:string):Promise<void> {
  await checkDirectory(dirname(path), true);
  try { await lstat(path); }
  catch (error) { if ((error as NodeJS.ErrnoException).code==='ENOENT') return; throw error; }
  throw new Error('Fresh directory required: '+path);
}
const snap=(id:string, root:string, files:Map<string,Buffer>)=>({id,scope:'complete-project' as const,manifest_path:basename(root),files:[...files].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([path,b])=>({path,bytes:b.byteLength,sha256:sha(b)}))});
const sameFiles=(left:Map<string,Buffer>,right:Map<string,Buffer>)=>
  left.size===right.size && [...left].every(([path,bytes])=>right.get(path)?.equals(bytes));
async function writeSnapshot(root:string, files:Map<string,Buffer>):Promise<void> {
  await mkdir(root);
  for (const [path,bytes] of files) {
    const dest=join(root,path);
    await mkdir(dirname(dest),{recursive:true});
    await writeFile(dest,bytes,{flag:'wx'});
  }
}
const copySnapshot=(files:Map<string,Buffer>)=>new Map([...files].map(([path,bytes])=>[path,Buffer.from(bytes)]));
const copyProject=async(source:string,dest:string)=>{await mkdir(dirname(dest),{recursive:true}); await cp(source,dest,{recursive:true,force:false,errorOnExist:true});};
const overlaps=(left:string,right:string)=>{const a=left.toLowerCase(),b=right.toLowerCase(); return a===b||a.startsWith(b+'\\')||b.startsWith(a+'\\');};
const assertDisjointRoots=(roots:ReadonlyArray<[string,string]>)=>{for(let i=0;i<roots.length;i++) for(let j=i+1;j<roots.length;j++) if(overlaps(roots[i]![1],roots[j]![1])) throw new Error(`${roots[i]![0]} overlaps ${roots[j]![0]}`);};
const disposeOnce=(handle:HostHandle)=>{let disposed=false; return async()=>{if(disposed) return; disposed=true; await handle.dispose();};};

/**
 * Orchestrates M4.1 E5 lifecycle evidence. The driver is the only component
 * allowed to speak to the host; this layer never guesses vendor CLI behavior.
 */
export async function runIndependentHostReadback(options:IndependentReadbackRunnerOptions):Promise<{input:IndependentHostReadbackInput; inventory_audit:E5InventoryAudit; verification:ReturnType<typeof verifyE5DualEnetReadback>; structural_verification:ReturnType<typeof verifyIndependentHostReadback>}> {
  const sourceRoot=dpath(options.sourceRoot), runtimeRoot=dpath(options.runtimeRoot), firstRoot=dpath(options.firstIsolationRoot), secondRoot=dpath(options.secondIsolationRoot), outputRoot=dpath(options.outputRoot);
  assertDisjointRoots([['sourceRoot',sourceRoot],['runtimeRoot',runtimeRoot],['firstIsolationRoot',firstRoot],['secondIsolationRoot',secondRoot],['outputRoot',outputRoot]]);
  await checkDirectory(sourceRoot,false);
  await checkDirectory(runtimeRoot,true);
  await checkFreshDirectory(firstRoot);
  await checkFreshDirectory(secondRoot);
  await checkFreshDirectory(outputRoot);
  const scope=structuredClone([...options.scope]);
  if (!scope.length) throw new Error('Requested artifact scope is empty');
  const manifest=options.manifestPath;
  const manifestRel=isAbsolute(manifest) ? relative(sourceRoot,dpath(manifest)) : manifest;
  if (basename(manifestRel)!==manifestRel || !/^[^<>:"/\\|?*\x00-\x1f]+\.eprj3$/i.test(manifestRel))
    throw new Error('Manifest must be a root-level EPRJ3 file inside the source project');
  const expectedSource=options.expectedSourceInventorySha256;
  if (expectedSource!==undefined && !/^[a-f0-9]{64}$/.test(expectedSource))
    throw new Error('Expected source inventory SHA-256 must use 64 lowercase hex characters');
  const sourceFiles=await inventory(sourceRoot);
  if (!sourceFiles.has(manifestRel)) throw new Error('Manifest missing from source snapshot: '+manifestRel);
  const sourceInventorySha256=sha(JSON.stringify(snap('',manifestRel,sourceFiles).files));
  if (expectedSource!==undefined && sourceInventorySha256!==expectedSource)
    throw new Error('Source inventory SHA-256 does not match the expected fixture');
  if (options.captureEnet) {
    let manifestText:string;
    try { manifestText=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(sourceFiles.get(manifestRel)!); }
    catch { throw Object.assign(new Error('Source manifest is not valid UTF-8'),{code:'enet-evidence-unreadable'}); }
    const captureScope=inspectE5EnetDocumentScope(manifestText);
    if (captureScope.state==='blocked')
      throw Object.assign(new Error('Source manifest cannot be used for E5 dual ENET capture'),{code:captureScope.code});
  }
  await options.driver.preflight({phase:'first',runtimeRoot,isolationRoot:firstRoot});
  const reportPath=join(outputRoot,'e5-independent-readback.json');
  await mkdir(dirname(outputRoot),{recursive:true});
  await mkdir(outputRoot);
  const report=await open(reportPath,'wx');
  let reportWritten=false;
  const captureEnet=async(run:ProcessIdentity,phase:'saved'|'reopened')=>{
    try {
      return await options.captureEnet?.({...run},phase);
    } catch {
      // Capture errors may include private paths or raw exports. Keep only our own codes.
      const failure={schema_version:1,kind:'independent-host-readback-capture-failure',
        status:'blocked',phase,code:'E5_ENET_CAPTURE_FAILED'};
      const rejected=Object.assign(new Error(`ENET capture failed at ${phase}`),{code:failure.code});
      try {
        await report.writeFile(JSON.stringify(failure,null,2)+'\n','utf8');
        await report.sync(); reportWritten=true;
      } catch {
        throw Object.assign(new Error(`ENET capture failed at ${phase}; diagnostic could not be persisted`),
          {code:'E5_ENET_CAPTURE_DIAGNOSTIC_FAILED'});
      }
      throw rejected;
    }
  };
  try {
    const firstRootProject=join(firstRoot,'project'), secondRootProject=join(secondRoot,'project');
    await mkdir(dirname(firstRoot),{recursive:true});
    await mkdir(firstRoot);
    await writeSnapshot(firstRootProject, sourceFiles);
    const firstFiles=await inventory(firstRootProject);
    if (!sameFiles(sourceFiles,firstFiles)) throw new Error('First input does not match the source snapshot');
    const firstRunId='e5-'+randomUUID(), secondRunId='e5-'+randomUUID(), snapshotId='frozen-'+randomUUID();
    const first=await options.driver.start({runId:firstRunId,isolationRoot:firstRoot,projectRoot:firstRootProject,sourceSnapshot:copySnapshot(firstFiles),phase:'first',inputRoot:firstRootProject,snapshotId});
    const identity=(handle:HostHandle):ProcessIdentity=>({
      run_id:handle.run_id,pid:handle.pid,process_started_ms:handle.process_started_ms,
      isolation_root:handle.isolation_root,project_root:handle.project_root,
    });
    const firstRun=identity(first);
    const sourceInput={first_run_id:firstRunId, expected_inventory_sha256:expectedSource??null,
      observed_inventory_sha256:sourceInventorySha256, manifest_path:manifestRel,
      files:snap('',manifestRel,firstFiles).files};
    let parent:string|null=null;
    const add=<T extends Record<string,unknown>>(run:ProcessIdentity, label:string, payload:T)=>{
      const step={...payload,run_id:run.run_id,pid:run.pid,process_started_ms:run.process_started_ms,project_root:run.project_root,
        observed_ms:now(),receipt_id:label+'-'+randomUUID(),parent_receipt_id:parent};
      const signed={...step,receipt_sha256:computeIndependentReadbackReceiptSha256(step)};
      parent=signed.receipt_id;
      return signed;
    };
    const read=async(handle:HostHandle)=>{
      const observation=structuredClone(await handle.readback());
      return {manifest_path:observation.manifest_path,snapshot_id:observation.snapshot_id,artifacts:observation.artifacts,
        artifact_payload_sha256:computeReadbackArtifactPayloadSha256(observation.artifacts),
        readback_payload_sha256:computeReadbackPayloadSha256(observation),readback_observation:observation};
    };
    const observations:E5InventoryObservation[]=[];
    const requireStable=async(boundary:E5InventoryObservation["boundary"], before:Map<string,Buffer>, after:Map<string,Buffer>)=>{
      if (sameFiles(before,after)) {
        observations.push({boundary,snapshot:snap(snapshotId,manifestRel,after)});
        return;
      }
      await report.writeFile(JSON.stringify({schema_version:1,kind:'independent-host-readback-drift',status:'blocked',
        boundary,before:snap(snapshotId,manifestRel,before),after:snap(snapshotId,manifestRel,after)},null,2)+'\n','utf8');
      await report.sync(); reportWritten=true;
      throw new Error('Project inventory changed at '+boundary);
    };
    const firstSteps=await (async()=>{
      const dispose=disposeOnce(first);
      try {
        if (firstRun.run_id!==firstRunId || firstRun.project_root!==firstRootProject || firstRun.isolation_root!==firstRoot)
          throw new Error('Driver returned mismatched first process identity');
        const saved=await first.save();
        if (saved.result!=='saved') throw new Error('Save not confirmed');
        const save=add(firstRun,'save',saved);
        const persisted=await first.persist();
        if (persisted.result!=='ready' || !Array.isArray(persisted.pending_documents) || persisted.pending_documents.length!==0)
          throw new Error('Persistence not confirmed');
        const persist=add(firstRun,'persist',persisted);
        const afterPersist=await inventory(firstRootProject);
        const saved_readback=add(firstRun,'saved-read',await read(first));
        const savedEnet=await captureEnet(firstRun,'saved');
        await requireStable('first-export',afterPersist,await inventory(firstRootProject));
        const closed=await first.close();
        if (closed.result!=='project-closed') throw new Error('Project close not confirmed');
        const close=add(firstRun,'close',closed);
        const exited=await first.waitForExit();
        if (exited.exit_code!==0 || exited.child_tree!=='census-complete' || !Array.isArray(exited.remaining_pids) || exited.remaining_pids.length!==0)
          throw new Error('Process tree exit not confirmed');
        const exit=add(firstRun,'exit',{...exited,result:'exited' as const});
        return {steps:{save,persist,saved_readback,close,exit},afterPersist,savedEnet};
      } finally { await dispose(); }
    })();
    const postExitFiles=await inventory(firstRootProject);
    await requireStable('first-close-exit',firstSteps.afterPersist,postExitFiles);
    const manifestBytes=postExitFiles.get(manifestRel);
    if (!manifestBytes) throw new Error('Manifest missing from post-exit snapshot: '+manifestRel);
    const freeze=add(firstRun,'freeze',{snapshot:snap(snapshotId,manifestRel,postExitFiles)});
    const frozen_cbb_audit=auditFrozenCbbBlocks(manifestRel,postExitFiles,sha(JSON.stringify(freeze.snapshot.files)));
    try {
      await options.driver.preflight({phase:'second',runtimeRoot,isolationRoot:secondRoot});
    } catch (error) {
      const candidateCode = typeof error === 'object' && error !== null && 'code' in error
        ? (error as {code?:unknown}).code
        : undefined;
      const code = typeof candidateCode === 'string' && /^[A-Z0-9_]{1,80}$/.test(candidateCode)
        ? candidateCode
        : 'SECOND_PREFLIGHT_REJECTED';
      const checkpoint = {
        schema_version:1,
        kind:'independent-host-readback-checkpoint',
        status:'blocked',
        completed_phase:'first',source_input:sourceInput,frozen_cbb_audit,
        blocked_at:{phase:'second',operation:'preflight',code},
        frozen_manifest_json:manifestBytes.toString('utf8'),scope,first:firstRun,...firstSteps.steps,freeze,
        second:{run_id:secondRunId,phase:'second',preflight:'rejected',start:'not-run'},
      };
      try {
        await report.writeFile(JSON.stringify(checkpoint,null,2)+'\n','utf8');
        await report.sync(); reportWritten=true;
      } catch (checkpointError) {
        throw new AggregateError([error,checkpointError],'Second-stage preflight rejected and its blocked checkpoint could not be persisted');
      }
      throw error;
    }
    await mkdir(dirname(secondRoot),{recursive:true});
    await mkdir(secondRoot);
    await copyProject(firstRootProject,secondRootProject);
    const secondFiles=await inventory(secondRootProject);
    if (!sameFiles(postExitFiles,secondFiles))
      throw new Error('Second input does not match the post-exit snapshot');
    const inputSnapshot=snap(snapshotId,manifestRel,secondFiles);
    const second=await options.driver.start({runId:secondRunId,isolationRoot:secondRoot,projectRoot:secondRootProject,sourceSnapshot:copySnapshot(secondFiles),phase:'second',inputRoot:secondRootProject,snapshotId});
    const secondRun=identity(second);
    const secondSteps=await (async()=>{
      const dispose=disposeOnce(second);
      try {
        if (secondRun.run_id===firstRun.run_id || secondRun.pid===firstRun.pid || overlaps(secondRun.isolation_root,firstRun.isolation_root) ||
            secondRun.run_id!==secondRunId || secondRun.project_root!==secondRootProject || secondRun.isolation_root!==secondRoot)
          throw new Error('Second process is not independent or returned mismatched process identity');
        await requireStable('second-open',secondFiles,await inventory(secondRootProject));
        const reopen=add(secondRun,'reopen',{result:'project-opened' as const,input_origin:'post-exit-frozen-copy' as const,
          frozen_receipt_id:freeze.receipt_id,input_snapshot:inputSnapshot});
        const independent_readback=add(secondRun,'independent-read',await read(second));
        const reopenedEnet=await captureEnet(secondRun,'reopened');
        await requireStable('second-export',secondFiles,await inventory(secondRootProject));
        return {steps:{reopen,independent_readback},reopenedEnet};
      } finally { await dispose(); }
    })();
    await requireStable('second-dispose',secondFiles,await inventory(secondRootProject));
    let sourceAfter:Map<string,Buffer>;
    try { sourceAfter=await inventory(sourceRoot); }
    catch (error) {
      await report.writeFile(JSON.stringify({schema_version:1,kind:'independent-host-readback-drift',status:'blocked',
        boundary:'source-after-readback',reason:'source-inventory-unavailable',source_input:sourceInput},null,2)+'\n','utf8');
      await report.sync(); reportWritten=true;
      throw new Error('Source inventory could not be read after independent readback',{cause:error});
    }
    if (!sameFiles(sourceFiles,sourceAfter)) {
      await report.writeFile(JSON.stringify({schema_version:1,kind:'independent-host-readback-drift',status:'blocked',
        boundary:'source-after-readback',source_input:sourceInput,before:snap(snapshotId,manifestRel,sourceFiles),after:snap(snapshotId,manifestRel,sourceAfter)},null,2)+'\n','utf8');
      await report.sync(); reportWritten=true;
      throw new Error('Source project changed during independent readback');
    }
    const input:IndependentHostReadbackInput={schema_version:1,kind:'independent-host-readback',
      frozen_manifest_json:manifestBytes.toString('utf8'),scope,
      first:firstRun,second:secondRun,...firstSteps.steps,freeze,...secondSteps.steps};
    const structural_verification=verifyIndependentHostReadback(input,postExitFiles);
    const sources={...(firstSteps.savedEnet?{saved:firstSteps.savedEnet}:{}),
      ...(secondSteps.reopenedEnet?{reopened:secondSteps.reopenedEnet}:{})};
    const verification=verifyE5DualEnetReadback(input,sources,postExitFiles);
    const inventory_audit:E5InventoryAudit={schema_version:1,kind:'e5-inventory-endpoints',
      input_sha256:computeReadbackPayloadSha256(input),observations};
    await report.writeFile(JSON.stringify({input,verification,structural_verification,inventory_audit,frozen_cbb_audit,source_input:sourceInput},null,2)+'\n','utf8');
    await report.sync(); reportWritten=true;
    return {input,verification,structural_verification,inventory_audit};
  } finally {
    await report.close();
    if (!reportWritten) await rm(reportPath,{force:true});
  }
}
