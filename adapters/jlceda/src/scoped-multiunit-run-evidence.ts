/** Offline provenance join for one recorded read-only host run; not host authentication. */
import {createHash} from 'node:crypto';
import {win32} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import type {verifyScopedMultiunitHistoricalPageCapture} from './historical-page-capture.js';

export type ScopedMultiunitRunReceipts = {
  launch: unknown; lifecycle: unknown; pre_launch: unknown; external_comparison: unknown;
  probe: unknown; editor: unknown; supervisor: unknown;
};
export type ScopedMultiunitRunExpected = {
  project_uuid: string; session_id: string; board_uuid: string; page_uuid: string;
  inventory_sha256: string; inventory: unknown; project_root: string;
};
const contract = 'scoped-multiunit-page-read-v1';
const sha256 = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const digest = (value: unknown): value is string => typeof value === 'string' && value.length === 64 && !/[^0-9a-f]/.test(value);
const identity = (value: unknown): value is string => typeof value === 'string' && value.length >= 16 && value.length <= 64 && !/[^0-9a-f]/.test(value);
function obj(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype)
    throw new Error(`${label}: object required`);
  return value as Record<string, unknown>;
}
function text(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 4096 && !/[\x00-\x1f\x7f]/.test(value);
}
function clock(value: unknown, label: string): number {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3,7}Z$/.test(value)) throw new Error(`${label}: UTC timestamp required`);
  const time = Date.parse(value);
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 19) !== value.slice(0, 19))
    throw new Error(`${label}: invalid timestamp`);
  return time;
}
function inventory(value: unknown, label: string) {
  if (!Array.isArray(value) || value.length < 2 || value.length > 512) throw new Error(`${label}: complete inventory required`);
  const seen = new Set<string>();
  return Array.from(value, raw => {
    const row = obj(raw, label);
    const path = row.path, bytes = row.bytes, sha = row.sha256;
    if (Object.keys(row).length !== 3 || !text(path) || /[\\:]/.test(path) || path.split('/').some(part => !part || part === '.' || part === '..') ||
        typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < 0 || !digest(sha) || seen.has(path.toLowerCase()))
      throw new Error(`${label}: invalid or repeated inventory row`);
    seen.add(path.toLowerCase());
    return {path, bytes, sha256: sha};
  }).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}
function pathOnD(value: unknown, label: string): string {
  if (!text(value) || !/^D:\\/i.test(value) || value.length <= 3 || win32.normalize(value) !== value)
    throw new Error(`${label}: canonical D-drive path required`);
  return value;
}
function editorUrl(value: unknown, label: string) {
  if (!text(value)) throw new Error(`${label}: missing editor URL`);
  let url: URL;
  try { url = new URL(value); } catch { throw new Error(`${label}: malformed editor URL`); }
  if (url.origin !== 'https://client' || url.pathname !== '/editor' || url.username || url.password || !url.hash)
    throw new Error(`${label}: unexpected editor URL`);
  const claims = new Map<string, string>();
  for (const token of url.hash.slice(1).split(',')) {
    const i = token.indexOf('=');
    const key = token.slice(0, i);
    if (i < 1 || !['prjPath', 'id', 'tab'].includes(key) || claims.has(key)) throw new Error(`${label}: ambiguous editor URL`);
    try { claims.set(key, decodeURIComponent(token.slice(i + 1))); } catch { throw new Error(`${label}: malformed editor URL encoding`); }
  }
  return claims;
}

/** Caller obtains the history from the same editor receipt with independent source witness, and rechecks all input file bytes. */
export function verifyScopedMultiunitRunEvidence(receipts: ScopedMultiunitRunReceipts, expected: ScopedMultiunitRunExpected,
  history: ReturnType<typeof verifyScopedMultiunitHistoricalPageCapture>) {
  if (!expected || !identity(expected.project_uuid) || !identity(expected.board_uuid) || !identity(expected.page_uuid) ||
      !text(expected.session_id) || !digest(expected.inventory_sha256)) throw new Error('Explicit scoped run identity required');
  const pinned = inventory(expected.inventory, 'Pinned original');
  if (sha256(JSON.stringify(pinned)) !== expected.inventory_sha256) throw new Error('Pinned source inventory digest mismatch');
  const projectRoot = pathOnD(expected.project_root, 'Isolated project root');
  const manifests = pinned.filter(row => !row.path.includes('/') && /\.eprj3$/i.test(row.path));
  if (manifests.length !== 1) throw new Error('Exactly one root EPRJ3 manifest required');
  const copiedManifest = win32.join(projectRoot, manifests[0]!.path);
  const matchInventory = (value: unknown, label: string) => {
    if (!isDeepStrictEqual(pinned, inventory(value, label))) throw new Error(`${label}: inventory does not match pinned source`);
  };
  const launch = obj(receipts.launch, 'Launch');
  const pid = launch.pid;
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid < 1 || launch.project_uuid !== expected.project_uuid ||
      launch.board_uuid !== expected.board_uuid || launch.page_uuid !== expected.page_uuid || launch.inventory_sha256 !== expected.inventory_sha256)
    throw new Error('Launch identity mismatch');
  pathOnD(launch.exe, 'Launch executable');
  const launched = clock(launch.started_utc, 'Launch');
  const lifecycle = obj(receipts.lifecycle, 'Lifecycle');
  if (lifecycle.pid !== pid || lifecycle.exited !== true || lifecycle.exit_code !== 0 ||
      !Array.isArray(lifecycle.possible_residual_pids) || lifecycle.possible_residual_pids.length !== 0 || lifecycle.census_error !== null)
    throw new Error('Clean exit or completed residual census not observed');
  const stopped = clock(lifecycle.observed_utc, 'Lifecycle');
  const supervisor = obj(receipts.supervisor, 'Supervisor');
  if (supervisor.status !== 'scoped-readback-observed' || supervisor.pid !== pid || supervisor.process_exit_code !== 0 ||
      supervisor.project_bytes_unchanged !== true || supervisor.engineering_verified !== false)
    throw new Error('Supervisor result does not confirm scoped run');

  const before = obj(receipts.pre_launch, 'External before inventory');
  matchInventory(before.original, 'External original before');
  matchInventory(before.copy, 'External copy before');
  const after = obj(receipts.external_comparison, 'External after inventory');
  if (after.original !== 'equal' || after.copy !== 'equal' || after.original_error !== null || after.copy_error !== null)
    throw new Error('External post-exit comparison failed or incomplete');
  matchInventory(after.original_inventory, 'External original after');
  matchInventory(after.copy_inventory, 'External copy after');

  const probe = obj(receipts.probe, 'Host probe');
  if (probe.schema_version !== 1 || probe.kind !== 'owned-host-startup-probe' || probe.pid !== pid || probe.mode !== 'page-readonly' ||
      probe.design_write !== 'not-run' || probe.status !== 'probe-operations-returned' || probe.host_started !== true ||
      probe.project_bytes_unchanged !== true || probe.window_all_closed_observed !== true || !digest(probe.engine_sha256))
    throw new Error('Host probe result mismatch');
  const first = clock(probe.started_at, 'Host probe started');
  const last = clock(probe.finished_at, 'Host probe finished');
  // The parent timestamps launch after Start-Process returns, so the child may start first.
  if (first > last || launched > last || stopped < last) throw new Error('Launch, host and exit chronology mismatch');
  const preflight = obj(probe.scoped_page_preflight, 'Host preflight');
  if (preflight.schema_version !== 1 || preflight.kind !== 'isolated-scoped-page-preflight' ||
      preflight.inventory_sha256 !== expected.inventory_sha256 || preflight.host_verification !== 'not-run' || preflight.engineering_verified !== false)
    throw new Error('Host preflight identity mismatch');
  matchInventory(preflight.inventory, 'Host preflight');
  const projectFiles = obj(probe.project_files, 'Host project files');
  matchInventory(projectFiles.before, 'Host copy before');
  matchInventory(projectFiles.after, 'Host copy after');
  const selected = obj(preflight.selected, 'Host selected page');
  const page = pinned.find(row => row.path === selected.path);
  const source = obj(preflight.source_identity, 'Host source identity');
  if (selected.board_uuid !== expected.board_uuid || selected.page_uuid !== expected.page_uuid || !identity(selected.schematic_uuid) ||
      !page || !/\.esch2$/i.test(page.path) || selected.sha256 !== page.sha256 || source.page_sha256 !== page.sha256 ||
      source.path !== page.path || source.board_uuid !== expected.board_uuid || source.page_uuid !== expected.page_uuid ||
      source.schematic_uuid !== selected.schematic_uuid || source.inventory_sha256 !== expected.inventory_sha256 || source.contract !== contract ||
      !digest(source.source_identity_sha256) || !Array.isArray(source.groups) || !source.groups.length)
    throw new Error('Host selected page or source witness mismatch');
  const {source_identity_sha256, ...sourceBody} = source;
  if (sha256(JSON.stringify(sourceBody)) !== source_identity_sha256) throw new Error('Host source witness digest mismatch');

  const host = obj(probe.host_observation, 'Host observation');
  if (host.active_before !== true || host.reused !== false || host.active_after_dispose !== false || obj(host.mode, 'Host mode').mode !== 'OFFLINE')
    throw new Error('Fresh offline host disposal not observed');
  const editor = obj(receipts.editor, 'Editor observation');
  if (!isDeepStrictEqual(obj(host.editor, 'Probe editor'), editor) || editor.session_id !== expected.session_id ||
      obj(editor.ui, 'Editor UI').session !== expected.session_id || editor.ui_scope !== 'existing-schematic-page' ||
      editor.design_write !== 'not-run' || editor.window_destroyed !== true)
    throw new Error('Editor session, duplicate observation or disposition mismatch');
  const startUrl = editorUrl(editor.start_url, 'Initial editor');
  const finalUrl = editorUrl(editor.final_url, 'Final editor');
  if (startUrl.size !== 1 || startUrl.get('prjPath') !== copiedManifest || finalUrl.size !== 3 ||
      finalUrl.get('prjPath') !== copiedManifest || finalUrl.get('id') !== expected.project_uuid || finalUrl.get('tab') !== `*${expected.page_uuid}@${expected.project_uuid}`)
    throw new Error('Editor URL does not bind the isolated copy and exact tab');

  const runReceipts = {launch, lifecycle, pre_launch: before, external_comparison: after, probe, supervisor};
  let declaredRun: string | null = null;
  let taggedReceipts = 0;
  function bindRunId(value: unknown, label: string) {
    if (typeof value !== 'string' || value.length !== 36 || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value) ||
        (declaredRun !== null && value !== declaredRun)) throw new Error(`${label}: contradictory or invalid run identity`);
    declaredRun = value;
  }
  for (const [label, receipt] of Object.entries(runReceipts)) {
    const keys = ['run_id', 'supervisor_run_id'].filter(key => Object.hasOwn(receipt, key));
    for (const key of keys) bindRunId(receipt[key], `${label}.${key}`);
    if (keys.length) taggedReceipts++;
  }
  if (Object.hasOwn(supervisor, 'host_export')) {
    const hostExport = obj(supervisor.host_export, 'Supervisor host export');
    if (Object.hasOwn(hostExport, 'run_id')) bindRunId(hostExport.run_id, 'supervisor.host_export.run_id');
  }
  const run_identity_state = taggedReceipts === Object.keys(runReceipts).length ? 'matched' : 'unknown';
  const run_id = run_identity_state === 'matched' ? declaredRun : null;

  const handshake = obj(editor.handshake, 'Editor handshake');
  const frame = obj(handshake.frame, 'Editor frame');
  const reply = obj(frame.reply, 'Editor frame reply');
  const ack = obj(handshake.ack, 'Editor acknowledgement');
  if (!history || history.status !== 'historical-consistency-only' || history.contract !== contract || history.sample_count !== 2 ||
      history.project_uuid !== expected.project_uuid || history.session_id !== expected.session_id || history.board_uuid !== expected.board_uuid ||
      history.page_uuid !== expected.page_uuid || history.schematic_uuid !== selected.schematic_uuid || history.source_identity_sha256 !== source_identity_sha256 ||
      history.tab_id !== `${expected.page_uuid}@${expected.project_uuid}` || history.source_authenticated !== false ||
      history.engineering_verified !== false || history.atomic_snapshot !== false || !text(history.invocation_id) ||
      frame.invocationId !== history.invocation_id || frame.sessionId !== expected.session_id || reply.ok !== true ||
      ack.invocationId !== history.invocation_id || ack.ok !== true || ack.accepted !== true ||
      handshake.design_write !== 'not-run' || handshake.scope !== 'read-only-handshake')
    throw new Error('Independent historical replay does not match the run');
  const rawFrame = reply.json;
  if (typeof rawFrame !== 'string' || rawFrame.length === 0 || Buffer.byteLength(rawFrame, 'utf8') > 16 * 1024 * 1024)
    throw new Error('Raw frame required');
  const rawPayload = obj(JSON.parse(rawFrame), 'Raw page payload');
  const decodedPayload = obj(handshake.payload, 'Decoded page payload');
  const enet = rawPayload.netlist;
  for (const payload of [rawPayload, decodedPayload]) {
    if (payload.netlist !== enet || !Array.isArray(payload.samples) || payload.samples.length !== 2 ||
        payload.samples.some(sample => obj(sample, 'Sample').netlist !== enet)) throw new Error('Recorded raw ENET samples differ');
  }
  if (typeof enet !== 'string' || !enet.trim() || /[\uD800-\uDFFF]/u.test(enet)) throw new Error('Raw ENET has no exact UTF-8 representation');
  const enet_bytes = Buffer.from(enet, 'utf8');
  const enet_sha256 = sha256(enet_bytes);
  if (enet_bytes.length !== history.enet_bytes || enet_sha256 !== history.enet_sha256) throw new Error('Raw ENET does not match independent replay');
  return {enet_bytes, provenance: {
    kind: 'scoped-multiunit-run-provenance-v1', status: 'recorded-run-consistency-only', pid,
    project_uuid: expected.project_uuid, session_id: expected.session_id, board_uuid: expected.board_uuid,
    schematic_uuid: selected.schematic_uuid, page_uuid: expected.page_uuid, inventory_sha256: expected.inventory_sha256,
    source_page_sha256: page.sha256, source_identity_sha256, invocation_id: history.invocation_id,
    observed_file_count: pinned.length, enet_byte_count: enet_bytes.length, enet_sha256,
    observed_exit_code: 0, observed_residual_pid_count: 0, run_id, run_identity_state, source_authenticated: false,
    engineering_verified: false, atomic_snapshot: false,
  }} as const;
}
