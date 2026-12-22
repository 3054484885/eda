import { readSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { verifyIndependentRevisionWitness, type IndependentRevisionWitnessInput } from './independent-revision-witness-verifier.js';

const REQUEST_KIND = 'jlceda-independent-revision-witness-request' as const;
const RESPONSE_KIND = 'jlceda-independent-revision-witness-cli-response' as const;
const MAX_INPUT_BYTES = 1024 * 1024;
const MAX_DEPTH = 64;
const MAX_NODES = 100_000;

class InputError extends Error {
  constructor(readonly code: string) { super(code); }
}

function parseStrictJson(text: string): unknown {
  let offset = 0;
  let nodes = 0;
  const fail = (code: string): never => { throw new InputError(code); };
  const whitespace = (): void => {
    while (offset < text.length && (text[offset] === ' ' || text[offset] === '\t' || text[offset] === '\n' || text[offset] === '\r')) offset++;
  };
  const stringValue = (): string => {
    if (text[offset] !== '"') fail('invalid-json');
    const start = offset++;
    while (offset < text.length) {
      const char = text.charCodeAt(offset);
      if (char === 0x22) {
        offset++;
        try { return JSON.parse(text.slice(start, offset)) as string; }
        catch { fail('invalid-json'); }
      }
      if (char < 0x20) fail('invalid-json');
      if (char === 0x5c) {
        offset++;
        if (offset >= text.length) fail('invalid-json');
        const escaped = text[offset];
        if (escaped === 'u') {
          if (!/^[0-9a-fA-F]{4}$/.test(text.slice(offset + 1, offset + 5))) fail('invalid-json');
          offset += 5;
          continue;
        }
        if (escaped !== '"' && escaped !== '\\' && escaped !== '/' && escaped !== 'b' && escaped !== 'f' && escaped !== 'n' && escaped !== 'r' && escaped !== 't') fail('invalid-json');
      }
      offset++;
    }
    return fail('invalid-json');
  };
  const value = (depth: number): unknown => {
    if (depth > MAX_DEPTH) fail('input-too-deep');
    if (++nodes > MAX_NODES) fail('input-too-complex');
    whitespace();
    const current = text[offset];
    if (current === '"') return stringValue();
    if (current === '{') {
      offset++;
      whitespace();
      const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
      const keys = new Set<string>();
      if (text[offset] === '}') { offset++; return result; }
      while (offset < text.length) {
        whitespace();
        if (text[offset] !== '"') fail('invalid-json');
        const key = stringValue();
        if (keys.has(key)) fail('duplicate-json-member');
        keys.add(key);
        whitespace();
        if (text[offset] !== ':') fail('invalid-json');
        offset++;
        result[key] = value(depth + 1);
        whitespace();
        if (text[offset] === '}') { offset++; return result; }
        if (text[offset] !== ',') fail('invalid-json');
        offset++;
      }
      return fail('invalid-json');
    }
    if (current === '[') {
      offset++;
      whitespace();
      const result: unknown[] = [];
      if (text[offset] === ']') { offset++; return result; }
      while (offset < text.length) {
        result.push(value(depth + 1));
        whitespace();
        if (text[offset] === ']') { offset++; return result; }
        if (text[offset] !== ',') fail('invalid-json');
        offset++;
      }
      return fail('invalid-json');
    }
    if (current === 't' && text.slice(offset, offset + 4) === 'true') { offset += 4; return true; }
    if (current === 'f' && text.slice(offset, offset + 5) === 'false') { offset += 5; return false; }
    if (current === 'n' && text.slice(offset, offset + 4) === 'null') { offset += 4; return null; }
    const number = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y;
    number.lastIndex = offset;
    const match = number.exec(text);
    if (match) {
      offset = number.lastIndex;
      const parsed = Number(match[0]);
      if (!Number.isFinite(parsed)) fail('non-finite-number');
      return parsed;
    }
    return fail('invalid-json');
  };

  const result = value(0);
  whitespace();
  if (offset !== text.length) fail('trailing-data');
  return result;
}

function canonicalJson(value: unknown): string {
  const canonicalize = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(canonicalize);
    if (item && typeof item === 'object') {
      const sorted: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
      for (const key of Object.keys(item).sort()) sorted[key] = canonicalize((item as Record<string, unknown>)[key]);
      return sorted;
    }
    return item;
  };
  return `${JSON.stringify(canonicalize(value))}\n`;
}

function errorResponse(code: string): Record<string, unknown> {
  return {
    schema_version: 1,
    kind: RESPONSE_KIND,
    ok: false,
    authority_verifier_available: false,
    error: code,
    result: null,
  };
}

export function executeIndependentRevisionWitnessRequest(value: unknown): { response: Record<string, unknown>; exitCode: number } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { response: errorResponse('invalid-request'), exitCode: 2 };
  const request = value as Record<string, unknown>;
  const keys = Object.keys(request).sort();
  if (keys.length !== 3 || keys[0] !== 'input' || keys[1] !== 'kind' || keys[2] !== 'schema_version') return { response: errorResponse('invalid-request-shape'), exitCode: 2 };
  if (request.schema_version !== 1 || request.kind !== REQUEST_KIND || !request.input || typeof request.input !== 'object' || Array.isArray(request.input)) {
    return { response: errorResponse('unsupported-request'), exitCode: 2 };
  }
  try {
    // No production AuthorityVerifier is installed by this CLI. Caller data is
    // passed only as untrusted observation input; authority remains blocked.
    const result = verifyIndependentRevisionWitness(request.input as IndependentRevisionWitnessInput);
    return {
      response: {
        schema_version: 1,
        kind: RESPONSE_KIND,
        ok: true,
        authority_verifier_available: false,
        result,
      },
      // Exit 0 means the authoritative gate verified the result. A structurally
      // processed blocked/unknown result is distinct from malformed input (2).
      exitCode: result.state === 'verified' ? 0 : 3,
    };
  } catch {
    return { response: errorResponse('verification-input-rejected'), exitCode: 2 };
  }
}

export function runIndependentRevisionWitnessCli(stdin: Buffer): { stdout: string; exitCode: number } {
  if (stdin.byteLength > MAX_INPUT_BYTES) return { stdout: canonicalJson(errorResponse('input-too-large')), exitCode: 2 };
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(stdin); }
  catch { return { stdout: canonicalJson(errorResponse('invalid-utf8')), exitCode: 2 }; }
  try {
    const parsed = parseStrictJson(text);
    const result = executeIndependentRevisionWitnessRequest(parsed);
    return { stdout: canonicalJson(result.response), exitCode: result.exitCode };
  } catch (error) {
    const code = error instanceof InputError ? error.code : 'invalid-json';
    return { stdout: canonicalJson(errorResponse(code)), exitCode: 2 };
  }
}

function readBoundedStdin(fd = 0): Buffer | null {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  const chunk = Buffer.allocUnsafe(64 * 1024);
  while (true) {
    // Read at most one byte beyond the limit. Once that byte exists, stop
    // consuming stdin so an oversized producer cannot force unbounded buffering.
    const bytesToRead = Math.min(chunk.byteLength, MAX_INPUT_BYTES + 1 - totalBytes);
    const bytesRead = readSync(fd, chunk, 0, bytesToRead, null);
    if (bytesRead === 0) return Buffer.concat(chunks, totalBytes);
    if (totalBytes + bytesRead > MAX_INPUT_BYTES) return null;
    chunks.push(Buffer.from(chunk.subarray(0, bytesRead)));
    totalBytes += bytesRead;
  }
}

function main(): void {
  const stdin = readBoundedStdin();
  const result = stdin === null
    ? { stdout: canonicalJson(errorResponse('input-too-large')), exitCode: 2 }
    : runIndependentRevisionWitnessCli(stdin);
  process.stdout.write(result.stdout);
  process.exitCode = result.exitCode;
}

const invokedPath = process.argv[1];
if (invokedPath && import.meta.url === pathToFileURL(invokedPath).href) main();
