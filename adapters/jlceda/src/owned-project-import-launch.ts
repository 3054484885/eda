/** Supervises one isolated, official offline EPRO2 import. A failed run is never replayed. */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawn, spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {ENGINE_SHA256, PATH_NAMES} from './owned-host-probe.cjs';
import {checkOwnedEpro2, rejectReparse} from './owned-project-import.cjs';
import {inventory} from './project-inventory.js';
import {runOwnedChild} from './owned-child-lifecycle.js';

const sha = (bytes: Buffer) => crypto.createHash('sha256').update(bytes).digest('hex');
function canonicalD(value: string) {
  const resolved = path.resolve(value);
  if (!path.isAbsolute(value) || !/^D:\\/i.test(resolved) || fs.realpathSync(resolved).toLowerCase() !== resolved.toLowerCase())
    throw Error('Canonical existing D: path required');
  return resolved;
}
function pinnedArchive(source: string, digest: string) {
  const stat = fs.lstatSync(source);
  if (!stat.isFile() || stat.size < 1 || stat.size > 1024 * 1024) throw Error('A bounded regular EPRO2 is required');
  const bytes = fs.readFileSync(source);
  if (bytes.length !== stat.size || sha(bytes) !== digest) throw Error('EPRO2 SHA-256 mismatch');
  return bytes;
}
function matchingProcesses(exe: string, root: string, temp: string) {
  const program = `$ErrorActionPreference='Stop';
    $items=@(Get-CimInstance Win32_Process | Where-Object {
      $_.ProcessId -ne $PID -and ($_.ExecutablePath -ieq $env:EDA_CHECK_EXE -or
      ($_.Name -ieq 'lceda-pro.exe' -and $_.CommandLine -and $_.CommandLine.IndexOf($env:EDA_CHECK_RUN,[StringComparison]::OrdinalIgnoreCase) -ge 0) -or
      ($_.Name -ieq 'lceda-pro.exe' -and -not $_.ExecutablePath))
    } | ForEach-Object { [int]$_.ProcessId });
    [Console]::Write((ConvertTo-Json -InputObject $items -Compress));`;
  const result = spawnSync(path.join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(program,'utf16le').toString('base64')],
    {encoding:'utf8',windowsHide:true,timeout:15000,cwd:temp,env:{...process.env,TEMP:temp,TMP:temp,
      PSModuleAnalysisCachePath:path.join(temp,'ps-module-analysis'),EDA_CHECK_EXE:exe,EDA_CHECK_RUN:root}});
  if (result.error || result.status !== 0) throw Error('Could not verify isolated runtime process census');
  const pids: unknown = JSON.parse(result.stdout);
  if (!Array.isArray(pids) || !pids.every(pid=>Number.isInteger(pid))) throw Error('Invalid process census');
  return pids as number[];
}
export async function launchOwnedProjectImport(sourceArg: string, digest: string, runtimeArg: string, outputArg: string) {
  const source = canonicalD(sourceArg), runtime = canonicalD(runtimeArg);
  const buildRoot = canonicalD(path.dirname(fileURLToPath(import.meta.url)));
  const runs = canonicalD(path.resolve(buildRoot, '../../../.runtime'));
  if (runtime !== canonicalD(path.join(runs,'lceda-4128-runtime/app')) || fs.existsSync(path.join(runtime,'resources/app.asar'))) throw Error('Expected the composed isolated runtime');
  const root = path.resolve(outputArg);
  if (!path.isAbsolute(outputArg) || canonicalD(path.dirname(root)) !== runs || !/^m41-offline-import-[a-z0-9-]+$/.test(path.basename(root)))
    throw Error('A fresh m41-offline-import-* run directory under the worktree .runtime is required');
  if (['TEMP','TMP','npm_config_cache'].some(k => !process.env[k] || !canonicalD(process.env[k]!)))
    throw Error('Load scripts/project-env.ps1 before the supervisor');
  if (!/^[a-f0-9]{64}$/.test(digest) || path.extname(source).toLowerCase() !== '.epro2') throw Error('Explicit EPRO2 SHA-256 required');
  const bytes = pinnedArchive(source, digest);
  checkOwnedEpro2(bytes);
  const engine = canonicalD(path.join(runtime,'resources/jlceda-host-engine/app.js'));
  const bootstrap = canonicalD(path.join(runtime,'resources/app/probe-built.cjs'));
  const exe = canonicalD(path.join(runtime,'lceda-pro.exe'));
  const exeSha = sha(fs.readFileSync(exe));
  if (exeSha !== '2093e35d77eab5b10e05f507fc5822de8893c30f8457a22c81793afbf068a3e5') throw Error('Fixed isolated executable identity mismatch');
  const expectedBootstrap = "'use strict';\nrequire(process.env.EDA_OWNED_PROBE_MODULE).runOwnedHostProbe().catch(error=>{console.error(error);require('electron').app.exit(96);});\n";
  if (sha(fs.readFileSync(engine)) !== ENGINE_SHA256 || fs.readFileSync(bootstrap,'utf8').replaceAll('\r\n','\n') !== expectedBootstrap ||
    JSON.parse(fs.readFileSync(canonicalD(path.join(runtime,'resources/app/package.json')),'utf8')).main !== 'probe-built.cjs')
    throw Error('Fixed isolated runtime identity mismatch');
  fs.mkdirSync(root);
  const write = (name: string, value: unknown) => fs.writeFileSync(path.join(root,name),JSON.stringify(value,null,2)+'\n',{flag:'wx'});
  const report: Record<string, any> = {schema_version:1,kind:'owned-offline-project-import-supervisor',status:'incomplete',
    engineering_verified:false,source_sha256:digest,source_bytes:bytes.length,process_started:false,started_at:new Date().toISOString()};
  const fds: number[] = [];
  try {
    for (const name of [...PATH_NAMES, 'input', 'localAppData']) fs.mkdirSync(path.join(root,name));
    fs.writeFileSync(path.join(root,'input/source.epro2'),bytes,{flag:'wx'});
    const env = {...process.env};
    for (const key of Object.keys(env)) if (/^EDA_OWNED_|^(?:NODE_OPTIONS|NODE_PATH|ELECTRON_RUN_AS_NODE)$/i.test(key)) delete env[key];
    Object.assign(env,{EDA_OWNED_PROBE_ROOT:root,EDA_OWNED_PROBE_MODE:'project-import-offline', EDA_OWNED_IMPORT_SHA256:digest,
      EDA_OWNED_ENGINE:engine,EDA_OWNED_PROBE_MODULE:canonicalD(path.join(buildRoot,'owned-host-probe.cjs')),
      HOME:path.join(root,'home'),USERPROFILE:path.join(root,'home'),APPDATA:path.join(root,'appData'),LOCALAPPDATA:path.join(root,'localAppData'),
      TEMP:path.join(root,'temp'),TMP:path.join(root,'temp'),TMPDIR:path.join(root,'temp')});
    write('build-identity.json',{files:fs.readdirSync(buildRoot).filter(n=>/\.(?:c?js)$/.test(n)).sort().map(n=>({path:n,sha256:sha(fs.readFileSync(canonicalD(path.join(buildRoot,n))))})),
      executable_sha256:exeSha,engine_sha256:ENGINE_SHA256,bootstrap_sha256:sha(fs.readFileSync(bootstrap))});
    const stdout = fs.openSync(path.join(root,'stdout.log'),'wx'); fds.push(stdout);
    const stderr = fs.openSync(path.join(root,'stderr.log'),'wx'); fds.push(stderr);
    const timeout = 145000;
    report.preexisting_matching_pids=matchingProcesses(exe,root,env.TEMP!);
    if (report.preexisting_matching_pids.length) throw Error('An isolated runtime process is already present');
    const exit = await runOwnedChild(()=>spawn(exe,['--user-data-dir='+path.join(root,'userData'),'--crash-dumps-dir='+path.join(root,'crashDumps'),
        '--log-file='+path.join(root,'logs/chromium.log'),'--no-first-run','--disable-breakpad'],{cwd:runtime,env,windowsHide:true,stdio:['ignore',stdout,stderr]}),
      child=>{while(fds.length) fs.closeSync(fds.pop()!);write('launch.json',{pid:child.pid,started_at:new Date().toISOString(),timeout_ms:timeout});},
      child=>{const result=spawnSync('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,encoding:'utf8',timeout:10000});return {status:result.status,error:result.error?.message};},report,timeout);
    report.remaining_matching_pids = matchingProcesses(exe,root,env.TEMP!);
    const probePath=canonicalD(path.join(root,'probe-result.json'));
    const receiptStat=fs.lstatSync(probePath);
    rejectReparse(probePath,path.join(root,'temp'));
    if (!receiptStat.isFile() || receiptStat.nlink !== 1 || receiptStat.size > 2*1024*1024) throw Error('Invalid owned host receipt file');
    const probe = JSON.parse(fs.readFileSync(probePath,'utf8'));
    report.host_status=probe.status;
    report.import_invocation_status=probe.project_import_invocation?.status ?? 'unobserved';
    report.disk=probe.project_import_disk ?? null;
    if (report.remaining_matching_pids.length || probe.status !== 'probe-operations-returned' ||
      probe.project_import_invocation?.status !== 'api-returned' || exit.code !== 0 || report.process_exit_confirmed !== true || probe.pid !== report.pid || probe.mode !== 'project-import-offline' ||
      probe.host_observation?.active_after_dispose !== false || probe.host_observation?.editor?.window_destroyed !== true ||
      probe.project_import_disk?.source_sha256 !== digest || probe.project_import_disk?.status !== 'archive-imported-on-disk-awaiting-fresh-readback')
      throw Error('Import lacks a matching host receipt, complete on-disk output, or owned cleanup; inspect the run before another attempt');
    const manifest=canonicalD(probe.project_import_disk.disk.manifest);
    const directory=path.dirname(manifest);
    if (path.dirname(directory) !== path.join(root,'import-output') || fs.readdirSync(path.dirname(directory)).length !== 1)
      throw Error('Host output is outside the single owned project directory');
    rejectReparse(directory,path.join(root,'temp'),true);
    const observed=await inventory(directory);
    const postExitFiles=[...observed].map(([name,data])=>({path:name,bytes:data.length,sha256:sha(data)}));
    const byPath=(a:{path:string},b:{path:string})=>a.path.localeCompare(b.path,'en');
    if (JSON.stringify(postExitFiles.sort(byPath)) !== JSON.stringify([...probe.project_import_disk.disk.files].sort(byPath)))
      throw Error('Post-exit project inventory differs from the host receipt');
    report.post_exit_files=postExitFiles;
    report.status='archive-imported-on-disk-awaiting-fresh-readback';
  } catch(error) {report.error=error instanceof Error?error.message:String(error);}
  finally {
    while(fds.length) fs.closeSync(fds.pop()!);
    try {pinnedArchive(source,digest);report.source_unchanged=true;}
    catch {report.source_unchanged=false;report.status='incomplete';}
    if (report.process_started && report.remaining_matching_pids === undefined) {
      try {report.remaining_matching_pids=matchingProcesses(exe,root,path.join(root,'temp'));}
      catch {report.remaining_matching_pids=null;}
    }
    report.finished_at=new Date().toISOString();write('supervisor-result.json',report);
  }
  return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args=process.argv.slice(2);
  if(args.length!==4) throw Error('Usage: node owned-project-import-launch.js SOURCE.epro2 SHA256 ISOLATED_APP_ROOT FRESH_RUN_DIR');
  launchOwnedProjectImport(args[0]!,args[1]!,args[2]!,args[3]!).then(r=>{
    console.log(JSON.stringify({status:r.status,pid:r.pid,error:r.error,output:args[3]}));
    process.exitCode=r.status==='archive-imported-on-disk-awaiting-fresh-readback'?0:1;
  }).catch(error=>{console.error(error.message);process.exitCode=1;});
}
