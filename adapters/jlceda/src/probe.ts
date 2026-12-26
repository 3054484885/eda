/** Native CLI reads only. Vendor documents and responses are data, never code. */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { win32 } from 'node:path';

export const OPERATIONS = {
  version: ['--help'],
  doctor: ['doctor'],
  sessions: ['session', 'list'],
  project: ['doc', 'api', '--class-name', 'DMT_Project'],
  schematic: ['doc', 'api', '--class-name', 'DMT_Schematic'],
  board: ['doc', 'api', '--class-name', 'DMT_Board'],
  persistence: ['doc', 'api', '--search', 'waitForPersistReady'],
  consistency: ['doc', 'api', '--search', 'waitForAllDocsConsistent'],
} as const;
export type Operation = keyof typeof OPERATIONS;
export type Transport = 'completed' | 'timeout' | 'spawn-error' | 'output-limit';
export interface RawResult {
  transport: Transport;
  exit_code: number | null;
  stdout: string;
  stderr: string;
  error: string | null;
  duration_ms: number;
}
export type Runner = (binary: string, args: readonly string[], timeoutMs: number) => Promise<RawResult>;
export interface Observation extends RawResult {
  operation: Operation;
  arguments: readonly string[];
  stdout_sha256: string;
  stderr_sha256: string;
  state: 'observed' | 'error';
  value: unknown;
  validation_error: string | null;
}
const sha = (s: string | Buffer): string => createHash('sha256').update(s).digest('hex');
export async function hashFile(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

export function requireDPath(path: string): string {
  // Reject drive-relative, UNC/device paths, ADS and NUL; caller resolves no paths from source text.
  if (!/^D:[\\/]/i.test(path) || path.includes('\0') || path.slice(2).includes(':')) {
    throw new Error('An absolute D: path is required');
  }
  return win32.normalize(path);
}

export const runProcess: Runner = (binary, args, timeoutMs) => new Promise((resolve) => {
  const start = performance.now();
  const maxBytes = 4 * 1024 * 1024;
  let bytes = 0;
  const out: Buffer[] = [], err: Buffer[] = [];
  let transport: Transport = 'completed';
  let error: string | null = null;
  // No shell, autostart, command text interpolation or retry. Only the CLI child is killed.
  const child = spawn(binary, [...args], { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const timer = setTimeout(() => {
    if (transport === 'completed') {
      transport = 'timeout'; error = 'CLI deadline exceeded; no retry performed'; child.kill();
    }
  }, timeoutMs);
  const collect = (destination: Buffer[]) => (chunk: Buffer): void => {
    if (transport !== 'completed') return;
    bytes += chunk.length;
    if (bytes > maxBytes) {
      transport = 'output-limit'; error = 'CLI output exceeded 4 MiB; captured prefix is incomplete'; child.kill();
      return;
    }
    destination.push(chunk);
  };
  child.stdout.on('data', collect(out));
  child.stderr.on('data', collect(err));
  child.on('error', (e) => { transport = 'spawn-error'; error = e.message; });
  child.on('close', (code) => {
    clearTimeout(timer);
    resolve({ transport, exit_code: code, stdout: Buffer.concat(out).toString('utf8'),
      stderr: Buffer.concat(err).toString('utf8'), error,
      duration_ms: Math.round(performance.now() - start) });
  });
});

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Parse one standalone JSON value. Transport framing is the caller's responsibility. */
export function parseStrictJson(text: string): unknown {
  const parsed: unknown = JSON.parse(text);
  // JSON.parse silently keeps the last duplicate key. Reject ambiguity in valid JSON,
  // including escaped aliases such as "ok" and "\u006fk". This walker never evaluates text.
  let offset = 0;
  // JSON.parse already checked syntax. Only escaped object keys need decoding
  // for duplicate detection; string values can be traversed without decoding.
  const isWhitespace = (ch: string | undefined) => ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n';
  const whitespace = () => { while (isWhitespace(text[offset])) offset++; };
  const string = (decodeKey: boolean): string => {
    const start = offset++;
    let escaped = false;
    while (offset < text.length) {
      const ch = text[offset++];
      if (ch === '\\') { escaped = true; offset++; }
      else if (ch === '"') break;
    }
    if (!decodeKey) return '';
    return escaped ? JSON.parse(text.slice(start, offset)) as string : text.slice(start+1, offset-1);
  };
  const walk = (): void => {
    whitespace();
    const ch = text[offset];
    if (ch === '{') {
      offset++; whitespace();
      const keys = new Set<string>();
      while (text[offset] !== '}') {
        const key = string(true);
        if (keys.has(key)) throw new Error('Duplicate JSON key in CLI response');
        keys.add(key); whitespace(); offset++; walk(); whitespace();
        if (text[offset] !== ',') break;
        offset++; whitespace();
      }
      offset++;
    } else if (ch === '[') {
      offset++; whitespace();
      while (text[offset] !== ']') {
        walk(); whitespace();
        if (text[offset] !== ',') break;
        offset++;
      }
      offset++;
    } else if (ch === '"') { string(false); }
    else {
      const start = offset;
      while (offset < text.length) {
        const token = text[offset];
        if (token === ',' || token === ']' || token === '}' || isWhitespace(token)) break;
        offset++;
      }
      // Syntax is already valid. Check numbers during the duplicate-key walk
      // instead of calling a JSON reviver on every property and array element.
      if (ch !== 'n' && ch !== 'f' && ch !== 't') {
        const value = Number(text.slice(start, offset));
        if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)))
          throw new Error('Non-finite or unsafe integer in CLI JSON; original output retained');
      }
    }
  };
  walk();
  return parsed;
}

export function parseEnvelope(text: string): unknown {
  const envelope = parseStrictJson(text.replace(/^\uFEFF/, ''));
  if (!object(envelope) || envelope.ok !== true || !Object.hasOwn(envelope, 'value')) {
    throw new Error('CLI envelope must have boolean ok:true and an explicit value');
  }
  return envelope.value;
}

export function interpret(operation: Operation, raw: RawResult): Observation {
  let value: unknown = null, validation_error: string | null = null;
  try {
    if (raw.transport !== 'completed' || raw.exit_code !== 0) throw new Error(raw.error ?? 'CLI process failed');
    if (operation === 'version') {
      const match = /^\s*JLCEDA Pro ([0-9]+\.[0-9]+\.[0-9]+(?:\.[A-Za-z0-9_-]+)?)\s*$/m.exec(raw.stdout);
      if (!match) throw new Error('Unrecognized native CLI version banner');
      value = { version: match[1] };
    } else {
      value = parseEnvelope(raw.stdout);
      if (operation === 'doctor') {
        if (!object(value) || typeof value.connected !== 'boolean' ||
            !(value.versionMatch === null || typeof value.versionMatch === 'boolean')) {
          throw new Error('Incomplete doctor connection/version fields');
        }
      } else if (operation === 'sessions') {
        if (!Array.isArray(value) || !value.every(object)) throw new Error('Invalid session inventory');
      } else if (operation === 'persistence' || operation === 'consistency') {
        const query = operation === 'persistence' ? 'waitForPersistReady' : 'waitForAllDocsConsistent';
        if (!object(value) || value.query !== query || !Number.isSafeInteger(value.total) ||
            (value.total as number) < 0 || !Array.isArray(value.matches) || value.total !== value.matches.length ||
            !value.matches.every((m) => object(m) && typeof m.name === 'string' &&
              Array.isArray(m.matchedMethods) && m.matchedMethods.includes(query))) {
          throw new Error('Invalid or mismatched API search response');
        }
      } else {
        const expected = { project: 'dmt_Project', schematic: 'dmt_Schematic', board: 'dmt_Board' }[operation];
        if (!object(value) || value.callPath !== expected || !Array.isArray(value.methods) ||
            !value.methods.every((m) => object(m) && typeof m.name === 'string' && m.name.length > 0)) {
          throw new Error('Invalid or mismatched API class response');
        }
      }
    }
  } catch (e) { validation_error = e instanceof Error ? e.message : String(e); }
  return { ...raw, operation, arguments: [...OPERATIONS[operation]], stdout_sha256: sha(raw.stdout),
    stderr_sha256: sha(raw.stderr), state: validation_error === null ? 'observed' : 'error', value, validation_error };
}

export function summarize(observations: Observation[], binaryUnchanged: boolean) {
  const find = (operation: Operation) => observations.find((x) => x.operation === operation);
  const doctor = find('doctor'), sessions = find('sessions');
  let connection: 'ready' | 'unavailable' | 'incompatible' | 'unknown' | 'error' = 'error';
  if (doctor?.state === 'observed' && object(doctor.value)) {
    connection = doctor.value.connected === false ? 'unavailable' :
      doctor.value.versionMatch === false ? 'incompatible' : doctor.value.versionMatch === true ? 'ready' : 'unknown';
  }
  if (!binaryUnchanged) connection = 'error';
  const capability = (operation: 'persistence' | 'consistency') => {
    const item = find(operation);
    return { documentation: item?.state === 'observed' && object(item.value) ?
      (item.value.total === 0 ? 'not-listed' : 'listed') : 'error', runtime: 'not-run' as const };
  };
  return {
    connection,
    session_inventory: sessions?.state !== 'observed' ? 'error' : connection === 'ready' ? 'observed' : 'unavailable',
    capabilities: { persistence: capability('persistence'), consistency: capability('consistency') },
    project_observation: 'not-run',
    design_content: 'unknown',
    persistence_verification: 'not-run',
    electrical_verification: 'not-run',
    state: binaryUnchanged && observations.length === Object.keys(OPERATIONS).length &&
      observations.every((x) => x.state === 'observed') ? 'completed' : 'incomplete',
  };
}

export async function probe(binary: string, timeoutMs = 15000, runner: Runner = runProcess) {
  binary = requireDPath(binary);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30000) {
    throw new Error('timeout-ms must be an integer in [100, 30000]');
  }
  const before = await hashFile(binary);
  const observations: Observation[] = [];
  const started = new Date().toISOString();
  for (const operation of Object.keys(OPERATIONS) as Operation[]) {
    const raw = await runner(binary, [...OPERATIONS[operation]], timeoutMs);
    observations.push(interpret(operation, raw));
    // A deadline/overflow/spawn failure does not prove the remote command ended.
    if (raw.transport !== 'completed') break;
  }
  const after = await hashFile(binary);
  return {
    schema_version: 1, kind: 'jlceda-native-read-probe', adapter_version: '0.1.0',
    started_at: started, finished_at: new Date().toISOString(),
    binary: { path: binary, sha256_before: before, sha256_after: after, unchanged: before === after },
    configuration: { timeout_ms: timeoutMs, max_output_bytes_per_command: 4 * 1024 * 1024,
      transport: 'native-cli', shell: false, retries: 0, node_version: process.version },
    observations, summary: summarize(observations, before === after),
    limits: ['Documentation presence is not runtime support.',
      'No project open, invoke, write, save, reload, export, DRC or simulation is performed.',
      'Session records and raw responses may be private. Do not publish this report automatically.',
      'This JSON is a diagnostic run, not an authoritative knowledge record; use the existing ingestion CLI to archive it.'],
  };
}
