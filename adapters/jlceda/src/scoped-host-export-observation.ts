import {createHash} from 'node:crypto';
import {observeProjectReadOnly} from './source-project.js';
import {produceHostExportReceipt} from './source-revision-witness.js';

const obj = (value: unknown): Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('Missing scoped host observation');
  return value as Record<string, unknown>;
};

/** Called only after the owned handshake, disposal and unchanged-copy checks.
 * This route receives no independent revision authority from the host. */
export function observeScopedHostExport(input: {
  runId: string; hostSessionId: string; pid: number; engineSha: string;
  project: string; board: string; page: string; inventorySha: string;
  manifest: string; files: ReadonlyMap<string, Buffer>; host: unknown;
}) {
  const editor = obj(obj(input.host).editor);
  const handshake = obj(editor.handshake), ack = obj(handshake.ack), frame = obj(handshake.frame), payload = obj(handshake.payload);
  const session = editor.session_id, invocation = frame.invocationId, renderer = editor.renderer_id;
  const netlist = payload.netlist;
  if (typeof session !== 'string' || !session || typeof invocation !== 'string' || !invocation ||
      typeof renderer !== 'number' || !Number.isSafeInteger(renderer) || renderer < 1 ||
      frame.sessionId !== session || ack.invocationId !== invocation || ack.ok !== true || ack.accepted !== true ||
      obj(frame.reply).ok !== true || editor.window_destroyed !== true ||
      obj(payload.project).uuid !== input.project || payload.board_uuid !== input.board || obj(payload.after).uuid !== input.page ||
      payload.scope !== 'one-existing-page-read' || payload.stability !== 'two-consecutive-samples-equal' ||
      typeof netlist !== 'string' || !netlist.trim()) throw new Error('Scoped host export identity mismatch');
  const bytes = Buffer.from(netlist, 'utf8');
  if (bytes.toString('utf8') !== netlist) throw new Error('Scoped ENET cannot round-trip through UTF-8');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const {revision_witness: witness} = observeProjectReadOnly(input.manifest, input.files, {
    project_uuid: input.project, enet: {path: 'host-readback.enet', bytes},
  });
  if (!witness.manifest.sha256 || witness.inventory.sha256 !== input.inventorySha) throw new Error('Scoped source digest mismatch');
  const identity = {
    supervisor_run_id: input.runId, host_session_id: input.hostSessionId, host_pid: input.pid,
    renderer_id: renderer, renderer_session_id: session, invocation_id: invocation, export_id: invocation,
    engine_sha256: input.engineSha, host_project_uuid: input.project, board_uuid: input.board, page_uuid: input.page,
    source_snapshot_id: witness.source_snapshot_id, manifest_sha256: witness.manifest.sha256, inventory_sha256: input.inventorySha,
  };
  const attempt = produceHostExportReceipt({...identity, netlist: bytes});
  if (attempt.state !== 'blocked' || attempt.issues.some(issue => !['run-revision-missing', 'run-revision-authority-missing'].includes(issue.code)))
    throw new Error('Unexpected scoped host export receipt decision');
  return {bytes, report: {schema_version: 1, kind: 'jlceda-scoped-host-export-observation', ...identity,
    enet: {path: 'host-readback.enet', sha256, bytes: bytes.length}, receipt_attempt: attempt,
    binding: {state: 'blocked', enet_binding: 'unbound', reason: 'no-independent-revision-receipt'},
    revision: {state: witness.revision.state, blockers: witness.blockers.map(issue => issue.code)},
    source_authenticated: false, engineering_verified: false} as const};
}
