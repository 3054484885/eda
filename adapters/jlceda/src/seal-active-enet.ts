import {createHash} from 'node:crypto';
import {closeSync, fstatSync, lstatSync, openSync, realpathSync, writeFileSync} from 'node:fs';
import {isAbsolute, join, normalize} from 'node:path';
import {ENET_V2_MAX_BYTES, normalizeEnetV2} from './enet-v2.js';
import type {ActiveEnetRequest} from './active-enet-export.js';

/** Input must be delivered by the live supervisor's pinned transport, never by a report. */
export function sealActiveEnet(root: string, request: Readonly<ActiveEnetRequest>,
  invocation: Readonly<{run_id: string; host_session_id: string; invocation_id: string}>, response: unknown) {
  const id = (v: unknown) => typeof v === 'string' && /^[a-z0-9][a-z0-9-]{0,127}$/iu.test(v);
  if (!id(invocation.invocation_id) || !id(invocation.run_id) || !id(invocation.host_session_id) ||
      (request.side !== 'schematic' && request.side !== 'pcb')) throw Error('Invalid ENET invocation identity');
  if (!response || typeof response !== 'object') throw Error('Missing active ENET response');
  const r = response as Record<string, unknown>;
  const size = r.byte_length as number;
  if (r.schema_version !== 1 || r.kind !== 'active-enet-file' || r.side !== request.side || r.project_uuid !== request.project_uuid ||
      r.document_uuid !== request.document_uuid || typeof r.tab_id !== 'string' || !r.tab_id || r.tab_id.length > 256 ||
      r.tab_id.trim() !== r.tab_id || /[\x00-\x1f\x7f]/u.test(r.tab_id) || !Number.isSafeInteger(size) ||
      size < 1 || size > ENET_V2_MAX_BYTES || typeof r.base64 !== 'string' || r.base64.length !== 4 * Math.ceil(size / 3))
    throw Error('Active ENET response identity or size mismatch');
  const bytes = Buffer.from(r.base64, 'base64');
  if (bytes.length !== size || bytes.toString('base64') !== r.base64) throw Error('Active ENET response encoding mismatch');
  const text = new TextDecoder('utf-8', {fatal:true, ignoreBOM:true}).decode(bytes);
  const report = normalizeEnetV2(text);
  if (!report.graph?.summary.pin_count || JSON.parse(text.replace(/^\uFEFF/u, '')).projectId !== request.project_uuid)
    throw Error('Active ENET lacks a matching project and supported endpoint graph');
  if (!isAbsolute(root) || (process.platform === 'win32' && !/^D:[\\/]/iu.test(root))) throw Error('Invalid ENET output directory');
  const directory = realpathSync.native(root);
  const same = (a: string,b: string) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  const anchor = lstatSync(directory, {bigint:true});
  if (!same(directory, normalize(root)) || !anchor.isDirectory() || anchor.ino === 0n) throw Error('Invalid ENET output directory');
  const name = `${request.side}.enet`;
  const path = join(directory, name);
  // The owned directory must have no concurrent writers. Never truncate a prior export.
  const fd = openSync(path, 'wx');
  try {
    writeFileSync(fd, bytes);
    const file = fstatSync(fd, {bigint:true});
    const entry = lstatSync(path, {bigint:true});
    const current = lstatSync(directory, {bigint:true});
    if (!file.isFile() || !entry.isFile() || file.ino === 0n || file.ino !== entry.ino || file.dev !== entry.dev ||
        file.size !== BigInt(size) || current.ino !== anchor.ino || current.dev !== anchor.dev) throw Error('ENET output identity changed');
    return {name, export_id: invocation.invocation_id, run_id: invocation.run_id, host_session_id: invocation.host_session_id,
      document_uuid: request.document_uuid, file_identity: `${file.dev}:${file.ino}`, byte_length: size,
      sha256: createHash('sha256').update(bytes).digest('hex')};
  } finally { closeSync(fd); }
}
