/** Offline source diagnostics only; caller-trusted tools, no path/process sandbox. */
import { createHash } from 'node:crypto';
import { lstat, readdir, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { hashFile, parseEnvelope, requireDPath, runProcess, type Runner, type RawResult } from './probe.js';

export type ToolKind = 'installed-cli' | 'format-skill';
export interface PreflightOptions { kind: ToolKind; tool: string; input: string; timeoutMs?: number; onlyD?: boolean }
interface FileIdentity { path: string; bytes: number; sha256: string }
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const object = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const nonempty = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const message = (e: unknown) => e instanceof Error ? e.message : String(e);

export function within(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..'+sep));
}

async function checkedPath(path: string, onlyD: boolean): Promise<string> {
  if (onlyD) requireDPath(path);
  const actual = await realpath(path);
  if (onlyD) requireDPath(actual);
  return actual;
}

async function identity(path: string, maximum: number): Promise<FileIdentity> {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maximum) throw new Error('Regular bounded file required: '+path);
  return { path, bytes: stat.size, sha256: await hashFile(path) };
}

export async function inventory(directory: string, onlyD = false): Promise<FileIdentity[]> {
  const files: FileIdentity[] = [];
  let bytes = 0, entries = 0;
  async function visit(path: string): Promise<void> {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      if (++entries > 2048) throw new Error('Tool inventory exceeds 2048 entries');
      const child = join(path, entry.name);
      const stat = await lstat(child);
      if (stat.isSymbolicLink()) throw new Error('Tool symlink/junction unsupported: '+child);
      const actual = await checkedPath(child, onlyD);
      if (!within(directory, actual)) throw new Error('Tool entry escaped dependency directory');
      if (stat.isDirectory()) await visit(child);
      else {
        const item = await identity(child, 64*1024*1024);
        bytes += item.bytes;
        if (bytes > 64*1024*1024) throw new Error('Tool inventory exceeds 64 MiB');
        files.push(item);
      }
    }
  }
  await visit(directory);
  return files.sort((a,b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

/** Validate complete diagnostic counts, never just the process success flag. */
export function validateDiagnostics(value: unknown, raw: RawResult, input: FileIdentity): void {
  if (raw.transport !== 'completed' || raw.error !== null || raw.stderr !== '') throw new Error('Incomplete transport or nonempty stderr');
  if (!object(value) || typeof value.ok !== 'boolean') throw new Error('Strict boolean diagnostic ok required');
  if (raw.exit_code !== (value.ok ? 0 : 1)) throw new Error('Diagnostic exit/ok contradiction');
  const summary=value.summary;
  if (!object(summary) || !['error','warning','info'].every(k => count(summary[k])) || !object(summary.byCode)) {
    throw new Error('Invalid diagnostic summary');
  }
  if (!object(value.input) || value.input.kind !== 'file' || value.input.path !== input.path || value.input.bytes !== input.bytes ||
      !count(value.input.records) || typeof value.input.bom !== 'boolean' || typeof value.input.crlf !== 'boolean' || !Array.isArray(value.docs)) {
    throw new Error('Diagnostic input identity or document shape mismatch');
  }
  for (const doc of value.docs) {
    if (!object(doc) || !['index','records','atoms'].every(k => count(doc[k])) ||
        typeof doc.uuid !== 'string' || typeof doc.docType !== 'string' || typeof doc.deleted !== 'boolean' ||
        !count(doc.startLine) || doc.startLine < 1) throw new Error('Invalid diagnostic document');
  }
  if (!Array.isArray(value.problems) || value.problems.length > 200) throw new Error('Invalid/truncated problems inventory');
  const severities: Record<string,number> = { error:0, warning:0, info:0 };
  const byCode = new Map<string,number>();
  for (const problem of value.problems) {
    if (!object(problem) || !['error','warning','info'].includes(String(problem.severity)) || typeof problem.severity !== 'string' ||
        !nonempty(problem.code) || !nonempty(problem.message) ||
        (Object.hasOwn(problem,'type') && !nonempty(problem.type))) throw new Error('Invalid diagnostic problem');
    severities[problem.severity] = (severities[problem.severity] ?? 0)+1;
    byCode.set(problem.code,(byCode.get(problem.code) ?? 0)+1);
  }
  for (const severity of ['error','warning','info']) {
    if (summary[severity] !== severities[severity]) throw new Error('Summary/problem count mismatch or truncation');
  }
  if (Object.keys(summary.byCode).length !== byCode.size ||
      Object.entries(summary.byCode).some(([code,n]) => !nonempty(code) || !count(n) || n !== byCode.get(code))) {
    throw new Error('byCode/problem count mismatch');
  }
  if (value.ok !== (summary.error === 0)) throw new Error('Diagnostic ok/error contradiction');
}

export async function sourcePreflight(options: PreflightOptions, runner: Runner = runProcess) {
  if (!['installed-cli','format-skill'].includes(options.kind)) throw new Error('Unknown tool kind');
  const timeoutMs=options.timeoutMs ?? 15000, onlyD=options.onlyD ?? false;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30000) throw new Error('timeout-ms must be in [100,30000]');
  const tool=await checkedPath(options.tool,onlyD), input=await checkedPath(options.input,onlyD);
  if (!tool.endsWith('.js')) throw new Error('Explicit JavaScript tool file required');
  const node=await realpath(process.execPath), toolDirectory=dirname(tool);
  const started=new Date().toISOString();
  const before={node:await identity(node,256*1024*1024), source:await identity(input,16*1024*1024),
    tool:await inventory(toolDirectory,onlyD)};
  if (!before.tool.some(f => f.path === tool)) throw new Error('Tool absent from dependency inventory');
  const args=options.kind === 'installed-cli' ? [tool,'validate','--file',input,'--max-problems','200'] :
    [tool,input,'--json','--max-problems','200'];
  let raw: RawResult;
  try { raw=await runner(node,args,timeoutMs); }
  catch(e) { raw={transport:'spawn-error',exit_code:null,stdout:'',stderr:'',error:message(e),duration_ms:0}; }
  let value: unknown=null;
  const diagnostics: string[]=[];
  try {
    if (Buffer.byteLength(raw.stdout)+Buffer.byteLength(raw.stderr)>4*1024*1024) throw new Error('Captured output exceeds byte budget');
    // Existing strict parser checks duplicate escaped keys and unsafe numbers;
    // wrapper is adapter-owned and does not treat the validator's ok:false as an envelope failure.
    const stdout=raw.stdout.replace(/^\uFEFF/,'');
    JSON.parse(stdout); // Require one complete value before adding our trusted wrapper.
    value=parseEnvelope('{"ok":true,"value":'+stdout+'}');
    validateDiagnostics(value,raw,before.source);
  } catch(e) { diagnostics.push(message(e)); }
  let after: typeof before | null=null;
  try {
    if (await checkedPath(options.tool,onlyD) !== tool || await checkedPath(options.input,onlyD) !== input ||
        await realpath(process.execPath) !== node) throw new Error('Resolved path changed');
    after={node:await identity(node,256*1024*1024),source:await identity(input,16*1024*1024),tool:await inventory(toolDirectory,onlyD)};
    if (JSON.stringify(before) !== JSON.stringify(after)) diagnostics.push('Node/source/tool inventory changed during validation');
  } catch(e) { diagnostics.push('Postcheck failed: '+message(e)); }
  const completed=diagnostics.length===0;
  return {schema_version:1,kind:'jlceda-source-preflight',started_at:started,finished_at:new Date().toISOString(),
    configuration:{tool_kind:options.kind,tool,input,node,tool_directory:toolDirectory,arguments:args,
      timeout_ms:timeoutMs,max_output_bytes:4*1024*1024,max_source_bytes:16*1024*1024,
      max_tool_entries:2048,max_tool_bytes:64*1024*1024,shell:false,retries:0,node_version:process.version,only_d_enforced:onlyD},
    before,after,raw:{...raw,stdout_sha256:sha(raw.stdout),stderr_sha256:sha(raw.stderr)},value,diagnostics,
    summary:{state:completed?'completed':'incomplete',format_result:completed&&object(value)?(value.ok?'passed':'failed'):'unknown',
      host_verification:'not-run',electrical_verification:'not-run',record:'unverified'},
    limits:['Offline format diagnostics only; no effective-state/log replay, netlist, design generation, host or electrical verification.',
      'D-only enforcement applies to project paths; preinstalled Node may be read from another drive. Caller trusts tool source and Node runtime; no process or filesystem sandbox.',
      'Hashes/inventory establish observations, not publisher authentication or freedom from transient changes.',
      'Raw diagnostics may be private; this report is unverified data, not an authoritative knowledge record.']};
}

export async function checkedOutput(tool: string, input: string, output: string): Promise<string> {
  requireDPath(output);
  const parent=requireDPath(await realpath(dirname(output)));
  const target=resolve(parent,basename(output));
  const toolDir=dirname(requireDPath(await realpath(tool))), inputDir=dirname(requireDPath(await realpath(input)));
  if (within(toolDir,target) || within(inputDir,target)) throw new Error('Output must be outside tool and input directories');
  return requireDPath(target);
}
