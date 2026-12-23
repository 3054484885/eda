import { openSync, closeSync, fstatSync, readSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { ENET_V2_MAX_BYTES } from './build/enet-v2.js';
import { classifyEnetScope } from './build/enet-scope-experiment.js';
import { parseEnvelope } from './build/probe.js';

function readBounded(path, max) {
  const fd = openSync(path, 'r');
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > max) throw new Error('Invalid input size or type');
    const bytes = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const n = readSync(fd, bytes, offset, bytes.length - offset, null);
      if (n === 0) break;
      offset += n;
    }
    if (offset !== stat.size) throw new Error('Input size changed while reading');
    return bytes.subarray(0, offset);
  } finally { closeSync(fd); }
}

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const sha256 = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const text = value => typeof value === 'string' && value.trim().length > 0;
const json = value => parseEnvelope('{"ok":true,"value":'+value.replace(/^\uFEFF/, '')+'}');

function receiptCaptures(manifest, base) {
  const isolated = manifest.schema_version === 3;
  if (!(isolated ? !Object.hasOwn(manifest, 'project_uuid') : text(manifest.project_uuid)) ||
      !sha256(manifest.inventory_sha256) || !Array.isArray(manifest.pages))
    throw new Error('Missing independently pinned project or inventory');
  const pages = new Map(manifest.pages.map(p => [p.page,p.board]));
  const runs = new Set(), invocations = new Set(), projects = new Set();
  let engine;
  return manifest.captures.map((c,i) => {
    const expectedProject = isolated ? c.expectedProjectUuid : manifest.project_uuid;
    if (isolated && (!sha256(expectedProject) || projects.has(expectedProject)))
      throw new Error(`Capture ${i+1}: missing or repeated pinned isolated project ID`);
    projects.add(expectedProject);
    const path = resolve(base,c.receiptFile);
    const receiptBytes = readBounded(path, 64 * 1024);
    const r = json(utf8.decode(receiptBytes));
    if (r?.status !== 'scoped-project-archive-and-enet-observed' || r.process_exit_code !== 0 ||
        r.project_bytes_unchanged !== true || r.revision_authority !== 'unknown' || r.atomic_snapshot !== false ||
        r.enet_page_scope !== 'unknown' || r.archive_scope !== 'project-export' || r.engineering_verified !== false ||
        r.enet_byte_encoding !== 'utf-8-of-host-returned-string' || r.project_uuid !== expectedProject ||
        r.inventory_sha256 !== manifest.inventory_sha256 || !sha256(r.engine_sha256) || (engine && engine !== r.engine_sha256) ||
        ![r.page_uuid,r.board_uuid,r.schematic_uuid,r.enet_context_tab_id,r.session_id,r.owned_host_session_id,
          r.supervisor_run_id,r.invocation_id].every(text) || !Number.isSafeInteger(r.renderer_id) || r.renderer_id < 1 ||
        r.page_uuid !== c.activePage || r.board_uuid !== pages.get(c.activePage) ||
        runs.has(r.supervisor_run_id) || invocations.has(r.invocation_id)) throw new Error(`Capture ${i+1}: receipt context mismatch`);
    engine = r.engine_sha256;
    runs.add(r.supervisor_run_id); invocations.add(r.invocation_id);
    function sibling(name,max,size,hash) {
      const bytes = readBounded(resolve(dirname(path), name), max);
      if (!bytes.length || bytes.length !== size || digest(bytes) !== hash) throw new Error('Capture bytes do not match receipt: '+name);
      return bytes;
    }
    sibling('project-archive.epro2', 786432, r.archive_bytes, r.archive_sha256);
    const enet = utf8.decode(sibling('project-netlist.enet', 1048576, r.enet_bytes, r.enet_sha256));
    const parsed = json(enet);
    if (parsed?.projectId !== r.project_uuid || !parsed.components || typeof parsed.components !== 'object' ||
        Array.isArray(parsed.components) || Object.keys(parsed.components).length !== r.enet_component_count)
      throw new Error('ENET project identity or component count mismatch');
    return {activePage:c.activePage, enet, receipt_sha256:digest(receiptBytes), archive_sha256:r.archive_sha256};
  });
}

try {
  if (process.argv.length !== 3) throw new Error('Usage: node enet-scope-experiment.mjs <manifest.json>');
  const path = resolve(process.argv[2]);
  const manifest = json(utf8.decode(readBounded(path, 64 * 1024)));
  if (![1,2,3].includes(manifest?.schema_version) || !Array.isArray(manifest.captures) || manifest.captures.length !== 3)
    throw new Error('Expected schema_version 1, 2 or 3 and exactly three captures');
  const bound = manifest.schema_version !== 1;
  const captures = bound ? receiptCaptures(manifest, dirname(path)) : manifest.captures.map(c => ({activePage:c.activePage,
    enet:utf8.decode(readBounded(resolve(dirname(path), c.enetFile), ENET_V2_MAX_BYTES))}));
  const result = classifyEnetScope(manifest.pages, captures);
  console.log(JSON.stringify({...result, input_binding:bound ? 'receipt-byte-match' : 'caller-input',
    ...(bound && {receipt_digests:captures.map(c => ({active_page:c.activePage, receipt_sha256:c.receipt_sha256, archive_sha256:c.archive_sha256}))})}, null, 2));
  process.exitCode = result.observation === 'unknown' ? 1 : 0;
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
