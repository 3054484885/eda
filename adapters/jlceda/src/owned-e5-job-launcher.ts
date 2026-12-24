import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {parseStrictJson} from './probe.js';
import {lstat,realpath} from 'node:fs/promises';

// This pin changes only with an intentionally reviewed native runner revision.
export const E5_JOB_RUNNER_SHA256 = '5862ea16f4d3940dcf5bfa050a0f5665e37502cf3f3fda52c4fc5be16b0d753f';
const MAX_RECEIPT_BYTES = 16 * 1024;
// Real paired project export receipts contain repeated base64 payloads and can
// exceed 2 MiB (the observed RA6E2 receipt was about 2.43 MiB). Keep this
// independent from the native runner's much smaller stdout receipt budget.
export const MAX_E5_HOST_RECEIPT_BYTES = 16 * 1024 * 1024;

export function validateE5JobRunnerReceipt(value: unknown, expectedRunnerPid: number, expectedJobName?: string): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const parsed = value as Record<string, unknown>;
  return Number.isSafeInteger(expectedRunnerPid) && expectedRunnerPid > 0 &&
    parsed.kind === 'e5-job-runner' && parsed.state === 'candidate' && parsed.engineering_verified === false &&
    parsed.runner_pid === expectedRunnerPid && Number.isSafeInteger(parsed.root_pid) && (parsed.root_pid as number) > 0 &&
    parsed.assignment_complete === true && parsed.query_complete === true &&
    parsed.breakaway_ok_flag_set === false && parsed.silent_breakaway_ok_flag_set === false && parsed.active_process_count === 0 &&
    parsed.job_limit_flags === 0x2000 && typeof parsed.root_creation_filetime === 'string' && /^\d{1,20}$/.test(parsed.root_creation_filetime) && parsed.root_creation_filetime !== '0' &&
    typeof parsed.runner_creation_filetime === 'string' && /^\d{1,20}$/.test(parsed.runner_creation_filetime) && parsed.runner_creation_filetime !== '0' &&
    Number.isSafeInteger(parsed.exit_code) && (expectedJobName === undefined || parsed.job_name === expectedJobName);
}

export function validateE5HostReceiptAgainstJob(value: unknown, job: Record<string, unknown>, expectedMode: string): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const host=value as Record<string,unknown>;
  if(host.schema_version!==1||host.kind!=='owned-host-startup-probe'||host.status!=='probe-operations-returned'||
    host.pid!==job.root_pid||host.mode!==expectedMode||typeof host.engine_sha256!=='string'||! /^[a-f0-9]{64}$/.test(host.engine_sha256))return false;
  if(expectedMode==='paths-only')return host.path_probe_scope==='configured-process-and-electron-paths-only'&&
    host.vendor_engine_loaded===false&&host.data_directory_initialized===false&&host.host_started===false&&
    host.project_opened===false&&host.daemon_used===false;
  return host.host_started===true&&host.host_observation!==null&&typeof host.host_observation==='object'&&
    (host.host_observation as Record<string,unknown>).active_after_dispose===false;
}

async function independentlyReadRunnerCreationTime(runnerPath: string, targetPid: number, timeoutMs: number) {
  return await new Promise<{pid:number; targetPid:number; filetime:string}>( (resolve,reject) => {
    const inspector=spawn(runnerPath,['--inspect-process',String(targetPid)],{shell:false,windowsHide:true,stdio:['ignore','pipe','pipe']});
    const out:Buffer[]=[];let bytes=0,failed=false;
    const timer=setTimeout(()=>{failed=true;inspector.kill();reject(Error('Runner process identity query timed out'));},timeoutMs);
    inspector.stdout.on('data',(chunk:Buffer)=>{bytes+=chunk.length;if(bytes>MAX_RECEIPT_BYTES){failed=true;inspector.kill();reject(Error('Runner identity query output limit exceeded'));}else out.push(Buffer.from(chunk));});
    inspector.once('error',error=>{if(!failed){failed=true;clearTimeout(timer);reject(error);}});
    inspector.once('close',(code,signal)=>{
      if(failed)return;clearTimeout(timer);
      try {
        if(code!==0||signal!==null||!inspector.pid)throw Error('Runner process identity query failed');
        const value=parseStrictJson(Buffer.concat(out).toString('utf8')) as Record<string,unknown>;
        if(value.kind!=='e5-job-process-inspection'||value.state!=='candidate'||value.inspector_pid!==inspector.pid||value.target_pid!==targetPid||
           value.engineering_verified!==false||typeof value.target_creation_filetime!=='string'||!/^\d{1,20}$/.test(value.target_creation_filetime)||value.target_creation_filetime==='0')
          throw Error('Runner process identity query contract invalid');
        resolve({pid:inspector.pid,targetPid,filetime:value.target_creation_filetime});
      } catch(error){reject(error);}
    });
  });
}

async function independentlyReadJobActiveProcessCount(runnerPath: string, jobName: string, timeoutMs: number) {
  return await new Promise<{pid:number; activeProcessCount:number; jobName:string}>((resolve,reject)=>{
    const inspector=spawn(runnerPath,['--inspect-job',jobName],{shell:false,windowsHide:true,stdio:['ignore','pipe','pipe']});
    const out:Buffer[]=[];let bytes=0,failed=false;
    const timer=setTimeout(()=>{failed=true;inspector.kill();reject(Error('Job accounting query timed out'));},timeoutMs);
    inspector.stdout.on('data',(chunk:Buffer)=>{bytes+=chunk.length;if(bytes>MAX_RECEIPT_BYTES){failed=true;inspector.kill();reject(Error('Job accounting query output limit exceeded'));}else out.push(Buffer.from(chunk));});
    inspector.once('error',error=>{if(!failed){failed=true;clearTimeout(timer);reject(error);}});
    inspector.once('close',(code,signal)=>{
      if(failed)return;clearTimeout(timer);
      try{
        if(code!==0||signal!==null||!inspector.pid)throw Error('Job accounting inspector did not exit successfully');
        const value=parseStrictJson(Buffer.concat(out).toString('utf8')) as Record<string,unknown>;
        if(value.kind!=='e5-job-object-inspection'||value.state!=='candidate'||value.engineering_verified!==false||
           value.inspector_pid!==inspector.pid||value.job_name!==jobName||!Number.isSafeInteger(value.active_process_count)||
           (value.active_process_count as number)<0)throw Error('Job accounting inspector receipt invalid');
        resolve({pid:inspector.pid,activeProcessCount:value.active_process_count as number,jobName});
      }catch(error){reject(error);}
    });
  });
}

export interface OwnedE5JobResult {
  state: 'candidate' | 'blocked';
  evidence_trust: 'direct-child-capture-candidate';
  engineering_verified: false;
  runner_sha256: string;
  runner_pid: number | null;
  runner_exit_code: number | null;
  runner_signal: NodeJS.Signals | null;
  job_exit_observation?: {inspector_pid:number; active_process_count:0; job_name:string; evidence_trust:'separate-os-job-query-candidate'};
  receipt_bytes: number;
  raw_stdout_utf8: string;
  receipt?: Record<string, unknown>;
  error?: string;
}

const digestFile = async (file: string) => crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex');

/** Launches only the pinned native helper and retains stdout as raw evidence.
 * Direct-child capture binds transport to Node's spawn handle. It does not
 * authenticate OS Job internals, renderer identity, or EDA behavior. */
export async function runOwnedE5JobChild(options: {runnerPath: string; executablePath: string; args?: string[]; cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number; signal?: AbortSignal}): Promise<OwnedE5JobResult> {
  const timeoutMs = options.timeoutMs ?? 200000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 210000) throw Error('E5 job timeout invalid');
  const runnerPath = path.resolve(options.runnerPath);
  let executablePath = path.resolve(options.executablePath);
  if (!path.isAbsolute(options.runnerPath)||!path.isAbsolute(options.executablePath)||!/^D:\\/i.test(runnerPath)||! /^[A-Z]:\\/i.test(executablePath)||process.platform!=='win32')
    throw Error('E5 native runner requires D: and child requires a local absolute Windows path');
  if(await realpath(runnerPath)!==runnerPath)throw Error('E5 native runner must be a canonical D: file');
  executablePath=await realpath(executablePath);
  if(!/^[A-Z]:\\/i.test(executablePath))throw Error('E5 child executable must resolve to a local Windows path');
  const runnerStat=await lstat(runnerPath),executableStat=await lstat(executablePath);
  if(!runnerStat.isFile()||runnerStat.isSymbolicLink()||runnerStat.nlink!==1||!executableStat.isFile()||executableStat.isSymbolicLink()||executableStat.nlink<1)
    throw Error('E5 executable file boundary invalid');
  if (options.cwd !== undefined) {
    const cwd=path.resolve(options.cwd);
    if(!/^D:\\/i.test(cwd)||await realpath(cwd)!==cwd||!(await fs.stat(cwd)).isDirectory())throw Error('E5 child working directory must be an existing canonical D: directory');
  }
  if(options.env!==undefined){
    if(!options.cwd||typeof options.env!=='object'||options.env===null||Object.entries(options.env).some(([key,value])=>typeof value!=='string'||/^(?:NODE_OPTIONS|NODE_PATH|ELECTRON_RUN_AS_NODE)$/i.test(key)))
      throw Error('E5 child environment is invalid or contains a Node/Electron injection switch');
    const cwd=path.resolve(options.cwd);
    for(const name of ['HOME','USERPROFILE','APPDATA','LOCALAPPDATA','TEMP','TMP','TMPDIR']){
      const value=options.env[name];
      if(!value||!/^D:\\/i.test(path.resolve(value)))throw Error('E5 child environment path must be explicit on D:');
      const resolved=path.resolve(value),relative=path.relative(cwd,resolved);
      if(relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative)||await realpath(resolved)!==resolved||!(await fs.stat(resolved)).isDirectory())
        throw Error('E5 child environment path must be a canonical directory contained by its D: cwd');
    }
  }
  const runnerSha = await digestFile(runnerPath);
  if (runnerSha !== E5_JOB_RUNNER_SHA256) throw Error('Pinned E5 native runner identity mismatch');
  if (!Array.isArray(options.args) || options.args.length > 64 || options.args.some(a => typeof a !== 'string' || a.includes('\0'))) throw Error('E5 child argument list invalid');

  return await new Promise(resolve => {
    if (options.signal?.aborted) throw Error('E5 cancellation requested before spawn');
    const jobName = 'EDA-E5-' + crypto.randomUUID();
    const child = spawn(runnerPath, ['--owned-job',jobName,'--',executablePath, ...(options.args ?? [])], {shell:false, windowsHide:true,
      ...(options.cwd?{cwd:path.resolve(options.cwd)}:{}),...(options.env?{env:options.env}:{}),stdio:['pipe','pipe','pipe']});
    const stdout: Buffer[] = [], stderr: Buffer[] = [];
    let stdoutBytes = 0, stderrBytes = 0, overflow = false, settled = false, timedOut = false, identityCheckStarted = false, identityVerified = false;
    let resultIdentityError: string | undefined;
    let jobExitObservation: OwnedE5JobResult['job_exit_observation'];
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancellationRequested = false;
    const abort = () => { cancellationRequested = true; try { child.kill(); } catch {/* wait for close and preserve unknown outcome */} };
    if (options.signal?.aborted) abort();
    else options.signal?.addEventListener('abort', abort, {once:true});
    const finish = (code: number | null, signal: NodeJS.Signals | null, error?: string) => {
      if (settled) return; settled = true; if (timer) clearTimeout(timer); options.signal?.removeEventListener('abort',abort);
      const raw = Buffer.concat(stdout).toString('utf8');
      const result: OwnedE5JobResult = {state:'blocked',evidence_trust:'direct-child-capture-candidate',engineering_verified:false,
        runner_sha256:runnerSha,runner_pid:child.pid ?? null,runner_exit_code:code,runner_signal:signal,receipt_bytes:stdoutBytes,raw_stdout_utf8:raw};
      if (error) result.error = error;
      else if (resultIdentityError) result.error = resultIdentityError;
      else if (cancellationRequested) result.error = 'Native runner cancellation requested; runner closed, job drain unconfirmed';
      else if (timedOut) result.error = 'Native runner timeout, outcome unknown, do not replay';
      else if (overflow || stderrBytes > MAX_RECEIPT_BYTES) result.error = 'Native runner output exceeded capture limits';
      else if (code !== 0 || signal !== null || !child.pid) result.error = 'Native runner did not exit successfully';
      else if (!identityVerified) result.error = 'Native runner process identity was not independently queried';
      else if (!jobExitObservation) result.error = 'Independent OS Job active-process query was not observed';
      else {
        try {
          const parsed = parseStrictJson(raw) as Record<string, unknown>;
          if (!validateE5JobRunnerReceipt(parsed, child.pid, jobName)) throw Error('Native Job receipt failed strict contract');
          result.state = 'candidate'; result.receipt = parsed; result.job_exit_observation = jobExitObservation;
        } catch (cause) { result.error = cause instanceof Error ? cause.message : String(cause); }
      }
      resolve(result);
    };
    child.stdin.once('error', error => { if (!settled && !cancellationRequested && !timedOut) { resultIdentityError = error.message; child.kill(); } });
    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.length;
      if(stdoutBytes > MAX_RECEIPT_BYTES){overflow=true;return;}
      stdout.push(Buffer.from(chunk));
      if(identityCheckStarted||!child.pid||!Buffer.concat(stdout).includes(10))return;
      identityCheckStarted=true;
      try {
        const prefix=Buffer.concat(stdout).toString('utf8').trimEnd();
        const parsed=parseStrictJson(prefix) as Record<string,unknown>;
        if(!validateE5JobRunnerReceipt(parsed,child.pid,jobName))throw Error('Native Job receipt failed strict contract');
        void independentlyReadRunnerCreationTime(runnerPath,child.pid,Math.min(timeoutMs,10000)).then(identity=>{
          if(identity.targetPid!==child.pid||identity.filetime!==parsed.runner_creation_filetime)throw Error('Runner PID creation identity mismatch');
          if (settled || cancellationRequested || timedOut) throw Error('Runner inspection interrupted');
          identityVerified=true;
          return independentlyReadJobActiveProcessCount(runnerPath,jobName,Math.min(timeoutMs,10000));
        }).then(job=>{
          if (settled) return;
          if(job.activeProcessCount!==0)throw Error('Independent OS Job query found residual processes');
          jobExitObservation={inspector_pid:job.pid,active_process_count:0,job_name:job.jobName,evidence_trust:'separate-os-job-query-candidate'};
          if(cancellationRequested||timedOut){try { child.kill(); } catch {/* wait for Job runner close */}}
          else if(child.stdin&&!child.stdin.destroyed){child.stdin.end('ACK\n');}
        }).catch(error=>{if(settled || cancellationRequested || timedOut)return;resultIdentityError=error instanceof Error?error.message:String(error);child.kill();});
      } catch(error) {resultIdentityError=error instanceof Error?error.message:String(error);child.kill();}
    });
    child.stderr.on('data', (chunk: Buffer) => {stderrBytes += chunk.length;});
    child.once('error', error => finish(null,null,error.message));
    child.once('close', (code,signal) => finish(code,signal));
    timer = setTimeout(() => {timedOut = true;try {child.kill();} catch {/* preserve unknown outcome */}},timeoutMs);
  });
}

/** Runs one fixed host executable under the Job Object runner, then binds the
 * host's on-disk bridge receipt PID to the exact Job root PID. The result stays
 * candidate-only and does not certify tab, snapshot, revision, or EDA semantics. */
export async function runOwnedE5HostChild(options: {runnerPath:string; executablePath:string; expectedExecutableSha256:string; args?:string[]; cwd?:string; env?:NodeJS.ProcessEnv; hostReceiptPath:string; expectedMode:string; timeoutMs?:number; signal?:AbortSignal}) {
  if(!path.isAbsolute(options.hostReceiptPath))throw Error('Absolute host receipt path required');
  if(!options.cwd||!options.env)throw Error('E5 host launch requires an explicit isolated D: cwd and environment');
  if(!/^[a-f0-9]{64}$/.test(options.expectedExecutableSha256)||await digestFile(options.executablePath)!==options.expectedExecutableSha256)
    throw Error('E5 host executable SHA-256 mismatch');
  const receiptPath=path.resolve(options.hostReceiptPath), parent=path.dirname(receiptPath);
  if(!/^D:\\/i.test(receiptPath)||await realpath(parent)!==parent)throw Error('Canonical D: host receipt parent required');
  const receiptRelative=path.relative(path.resolve(options.cwd!),parent);
  if(receiptRelative==='..'||receiptRelative.startsWith('..'+path.sep)||path.isAbsolute(receiptRelative))throw Error('Host receipt must remain inside the owned E5 run directory');
  try { await lstat(receiptPath); throw Error('Fresh host receipt path required'); }
  catch(error) { if(error instanceof Error&&error.message==='Fresh host receipt path required')throw error; if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error; }
  const job=await runOwnedE5JobChild(options);
  const result:{state:'blocked'|'host-process-bound-candidate';engineering_verified:false;evidence_trust:string;job:OwnedE5JobResult;host_receipt?:Record<string,unknown>;host_receipt_sha256?:string;error?:string}=
    {state:'blocked',engineering_verified:false,evidence_trust:'candidate-unverified',job};
  if(job.state!=='candidate'||!job.receipt){result.error=job.error??'Job runner did not return a candidate';return result;}
  try {
    if (job.receipt.exit_code !== 0) throw Error('E5 host exited unsuccessfully');
    const file=receiptPath;
    if(await realpath(file)!==file)throw Error('Canonical D: host receipt required');
    const stat=await lstat(file);
    if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size<2||stat.size>MAX_E5_HOST_RECEIPT_BYTES)throw Error('Host receipt file boundary invalid');
    const bytes=await fs.readFile(file);
    const host=parseStrictJson(bytes.toString('utf8').replace(/^\uFEFF/,'')) as Record<string,unknown>;
    if(!validateE5HostReceiptAgainstJob(host,job.receipt,options.expectedMode))throw Error('Host bridge PID or receipt status does not match Job root');
    result.state='host-process-bound-candidate';result.host_receipt=host;result.host_receipt_sha256=crypto.createHash('sha256').update(bytes).digest('hex');
    return result;
  } catch(error) {result.error=error instanceof Error?error.message:String(error);return result;}
}
