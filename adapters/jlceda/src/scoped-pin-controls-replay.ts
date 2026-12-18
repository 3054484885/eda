import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {RA6E2_PCB2_UUID, reviewRa6e2Pcb2PinControls, reviewRa6e2Pcb2PinSweep} from './scoped-pin-controls.js';

const BOARD = '0d6fdceced7bb345';
const PCB_PATH = 'pcb/PCB2.epcb2';
const PCB_SHA = 'b397d46b568a09f6f320fa3c85cfc04f8d581157b8225bfb5b79c50cb2985ba3';
export const RA6E2_INVENTORY_SHA = '247245260ba4d9d9fad1f3f52a76951e932f11cd28dd5be5c69987f8e20e9b0e';
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const object = (v: unknown): Record<string, unknown> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw Error('Expected an evidence object');
  return v as Record<string, unknown>;
};
const positiveInt = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const sha = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{64}$/u.test(v);
const uuid = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(v);
function fileInventory(value: unknown) {
  if (!Array.isArray(value) || value.length === 0) throw Error('Missing project file inventory');
  const rows = new Map<string, {bytes: unknown; sha256: unknown}>();
  const folded = new Set<string>();
  for (const entry of value) {
    const {path, bytes, sha256} = object(entry);
    if (typeof path !== 'string' || path.split('/').some(s => !s || s === '.' || s === '..' || /[\\:\x00-\x1f]/u.test(s)) ||
        folded.has(path.toLowerCase()) || typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < 0 || !sha(sha256))
      throw Error('Invalid project file inventory row');
    folded.add(path.toLowerCase());
    rows.set(path, {bytes, sha256});
  }
  return rows;
}

/** Saved evidence cross-check. Run files can be rewritten; the result is not authentication. */
function readSavedPinPayload(input: {
  launch: unknown; lifecycle: unknown; before: unknown; after: unknown; probe: unknown;
  build: unknown; supervisor: unknown;
}, expected: {projectUuid: string; engineSha: string; inventorySha: string; inventory: unknown}) {
  const {launch, lifecycle, before, after, probe, build, supervisor} = Object.fromEntries(
    Object.entries(input).map(([key, value]) => [key, object(value)]),
  ) as Record<keyof typeof input, Record<string, unknown>>;
  const pid = launch.pid, runId = launch.supervisor_run_id;
  if (!positiveInt(pid) || !uuid(runId) || !sha(expected.projectUuid) || !sha(expected.engineSha) || !sha(expected.inventorySha) ||
      launch.project_uuid !== expected.projectUuid || launch.board_uuid !== BOARD || launch.pcb_uuid !== RA6E2_PCB2_UUID ||
      launch.page_uuid !== null || launch.inventory_sha256 !== expected.inventorySha || build.engine_sha256 !== expected.engineSha ||
      lifecycle.pid !== pid || lifecycle.supervisor_run_id !== runId || lifecycle.exited !== true || lifecycle.exit_code !== 0 ||
      !Array.isArray(lifecycle.possible_residual_pids) || lifecycle.possible_residual_pids.length !== 0 || lifecycle.census_error !== null ||
      supervisor.pid !== pid || supervisor.supervisor_run_id !== runId || supervisor.process_exit_code !== 0 ||
      supervisor.status !== 'scoped-pcb-pin-selection-observed' || supervisor.project_bytes_unchanged !== true ||
      supervisor.pin_pad_authority !== 'unknown' || supervisor.engineering_verified !== false)
    throw Error('Saved pin control launch, lifecycle or supervisor mismatch');
  const host = object(probe.host_observation), editor = object(host.editor);
  const preflight = object(probe.scoped_pcb_pin_preflight), selected = object(preflight.selected);
  const projectFiles = object(probe.project_files);
  if (probe.pid !== pid || probe.pin_supervisor_run_id !== runId || probe.mode !== 'pcb-pin-selection' || probe.engine_sha256 !== expected.engineSha ||
      probe.status !== 'probe-operations-returned' || probe.host_started !== true || probe.design_write !== 'not-run' ||
      probe.project_bytes_unchanged !== true || host.active_before !== true || host.reused !== false ||
      host.active_after_dispose !== false || editor.window_destroyed !== true || !positiveInt(editor.renderer_id) ||
      preflight.inventory_sha256 !== expected.inventorySha || selected.manifest_board_uuid !== BOARD || selected.pcb_uuid !== RA6E2_PCB2_UUID ||
      selected.path !== PCB_PATH || selected.sha256 !== PCB_SHA || after.original !== 'equal' || after.copy !== 'equal' ||
      after.original_error !== null || after.copy_error !== null)
    throw Error('Saved pin control host or source preflight mismatch');
  const pinned = fileInventory(expected.inventory);
  if (hash(JSON.stringify(expected.inventory)) !== expected.inventorySha || pinned.get(PCB_PATH)?.sha256 !== PCB_SHA ||
      hash(JSON.stringify(preflight.inventory)) !== expected.inventorySha ||
      [before.original, before.copy, after.original_inventory, after.copy_inventory, projectFiles.before, projectFiles.after]
        .some(rows => !isDeepStrictEqual(fileInventory(rows), pinned)))
    throw Error('Saved pin control inventory differs from frozen RA6E2');
  const handshake = object(editor.handshake), ack = object(handshake.ack), frame = object(handshake.frame), reply = object(frame.reply);
  if (!uuid(editor.session_id) || frame.sessionId !== editor.session_id || !uuid(frame.invocationId) ||
      ack.invocationId !== frame.invocationId || ack.ok !== true || ack.accepted !== true || reply.ok !== true ||
      typeof reply.json !== 'string' || reply.json.length > 1024 * 1024 ||
      handshake.scope !== 'read-only-handshake' || handshake.design_write !== 'not-run')
    throw Error('Saved pin control renderer frame mismatch');
  const rendererResult = object(JSON.parse(reply.json));
  if (Object.keys(rendererResult).sort().join(',') !== '__ownedPinProbe,diagnostics,result' || rendererResult.__ownedPinProbe !== 1)
    throw Error('Saved pin control renderer success envelope mismatch');
  const diagnostics = object(rendererResult.diagnostics);
  if (Object.keys(diagnostics).sort().join(',') !== 'last_completed,stage' ||
      diagnostics.stage !== 'complete' || diagnostics.last_completed !== 'final-project-membership')
    throw Error('Saved pin control renderer stage mismatch');
  const payload = object(rendererResult.result);
  if (payload.project_uuid !== expected.projectUuid || !isDeepStrictEqual(payload, handshake.payload))
    throw Error('Saved pin control renderer payload mismatch');
  return {payload, supervisor_run_id: runId, source_authenticated: false as const};
}

type SavedPinInput = Parameters<typeof readSavedPinPayload>[0];
type SavedPinExpected = Parameters<typeof readSavedPinPayload>[1];

export function replayRa6e2Pcb2PinControls(input: SavedPinInput, expected: SavedPinExpected) {
  const {payload, ...receipt} = readSavedPinPayload(input, expected);
  return {...reviewRa6e2Pcb2PinControls(payload), ...receipt};
}

export function replayRa6e2Pcb2PinSweep(input: SavedPinInput, expected: SavedPinExpected,
  cases: Parameters<typeof reviewRa6e2Pcb2PinSweep>[1]) {
  const {payload, ...receipt} = readSavedPinPayload(input, expected);
  return {...reviewRa6e2Pcb2PinSweep(payload, cases), ...receipt};
}
