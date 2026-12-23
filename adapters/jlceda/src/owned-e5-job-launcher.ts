import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {parseStrictJson} from './probe.js';

// This pin changes only with an intentionally reviewed native runner revision.
export const E5_JOB_RUNNER_SHA256 = '730c86f033580a7c772d821c959e60a7f0fc35097c9bae6aeab89060e42cf870';
const MAX_RECEIPT_BYTES = 16 * 1024;

export interface OwnedE5JobResult {
  state: 'candidate' | 'blocked';
  evidence_trust: 'direct-child-capture-candidate';
  engineering_verified: false;
  runner_sha256: string;
  runner_pid: number | null;
  runner_exit_code: number | null;
  runner_signal: NodeJS.Signals | null;
  receipt_bytes: number;
  raw_stdout_utf8: string;
  receipt?: Record<string, unknown>;
  error?: string;
}

const digestFile = async (file: string) => crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex');

/** Launches only the pinned native helper and retains stdout as raw evidence.
 * Direct-child capture binds transport to Node's spawn handle. It does not
 * authenticate OS Job internals, renderer identity, or EDA behavior. */
export async function runOwnedE5JobChild(options: {runnerPath: string; executablePath: string; args?: string[]; timeoutMs?: number}): Promise<OwnedE5JobResult> {
  const timeoutMs = options.timeoutMs ?? 200000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 210000) throw Error('E5 job timeout invalid');
  const runnerPath = path.resolve(options.runnerPath), executablePath = path.resolve(options.executablePath);
  if (!path.isAbsolute(runnerPath) || !path.isAbsolute(executablePath) || process.platform !== 'win32') throw Error('E5 native runner requires absolute Windows paths');
  const runnerSha = await digestFile(runnerPath);
  if (runnerSha !== E5_JOB_RUNNER_SHA256) throw Error('Pinned E5 native runner identity mismatch');
  if (!Array.isArray(options.args) || options.args.length > 64 || options.args.some(a => typeof a !== 'string' || a.includes('\0'))) throw Error('E5 child argument list invalid');

  return await new Promise(resolve => {
    const child = spawn(runnerPath, [executablePath, ...(options.args ?? [])], {shell:false, windowsHide:true, stdio:['ignore','pipe','pipe']});
    const stdout: Buffer[] = [], stderr: Buffer[] = [];
    let stdoutBytes = 0, stderrBytes = 0, overflow = false, settled = false, timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (code: number | null, signal: NodeJS.Signals | null, error?: string) => {
      if (settled) return; settled = true; if (timer) clearTimeout(timer);
      const raw = Buffer.concat(stdout).toString('utf8');
      const result: OwnedE5JobResult = {state:'blocked',evidence_trust:'direct-child-capture-candidate',engineering_verified:false,
        runner_sha256:runnerSha,runner_pid:child.pid ?? null,runner_exit_code:code,runner_signal:signal,receipt_bytes:stdoutBytes,raw_stdout_utf8:raw};
      if (error) result.error = error;
      else if (timedOut) result.error = 'Native runner timeout, outcome unknown, do not replay';
      else if (overflow || stderrBytes > MAX_RECEIPT_BYTES) result.error = 'Native runner output exceeded capture limits';
      else if (code !== 0 || signal !== null || !child.pid) result.error = 'Native runner did not exit successfully';
      else {
        try {
          const parsed = parseStrictJson(raw) as Record<string, unknown>;
          if (parsed.kind !== 'e5-job-runner' || parsed.state !== 'candidate' || parsed.engineering_verified !== false ||
              parsed.runner_pid !== child.pid || !Number.isSafeInteger(parsed.root_pid) || (parsed.root_pid as number) < 1 ||
              parsed.assignment_complete !== true || parsed.query_complete !== true ||
              parsed.breakaway_ok_flag_set !== false || parsed.silent_breakaway_ok_flag_set !== false || parsed.active_process_count !== 0 ||
              parsed.job_limit_flags !== 0x2000 || typeof parsed.root_creation_filetime !== 'string' || !/^\d{1,20}$/.test(parsed.root_creation_filetime) || parsed.root_creation_filetime === '0' ||
              typeof parsed.runner_creation_filetime !== 'string' || !/^\d{1,20}$/.test(parsed.runner_creation_filetime) || parsed.runner_creation_filetime === '0' ||
              !Number.isSafeInteger(parsed.exit_code)) throw Error('Native Job receipt failed strict contract');
          result.state = 'candidate'; result.receipt = parsed;
        } catch (cause) { result.error = cause instanceof Error ? cause.message : String(cause); }
      }
      resolve(result);
    };
    child.stdout.on('data', (chunk: Buffer) => {stdoutBytes += chunk.length;if(stdoutBytes <= MAX_RECEIPT_BYTES) stdout.push(Buffer.from(chunk));else overflow = true;});
    child.stderr.on('data', (chunk: Buffer) => {stderrBytes += chunk.length;});
    child.once('error', error => finish(null,null,error.message));
    child.once('close', (code,signal) => finish(code,signal));
    timer = setTimeout(() => {timedOut = true;try {child.kill();} catch {/* preserve unknown outcome */}},timeoutMs);
  });
}
