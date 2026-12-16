import {createHash} from 'node:crypto';

const object = (value: unknown): Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('Missing scoped export evidence');
  return value as Record<string, unknown>;
};
const nonempty = (value: unknown) => typeof value === 'string' && value.trim().length > 0;
const positiveInt = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const sha = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

/** Cross-checks a blocked export against independently supplied launch expectations.
 * It does not authenticate who wrote the artifacts or establish source revision. */
export function verifyScopedExport(expectedInput: unknown, probeInput: unknown, bytes: Uint8Array) {
  const expected = object(expectedInput), probe = object(probeInput), obs = object(probe.host_export_observation);
  const editor = object(object(probe.host_observation).editor);
  const handshake = object(editor.handshake), ack = object(handshake.ack), frame = object(handshake.frame);
  const payload = object(handshake.payload), enet = object(obs.enet);
  if (!nonempty(expected.supervisor_run_id) || !positiveInt(expected.pid) || !sha(expected.engine_sha256) ||
      !sha(expected.inventory_sha256) || !nonempty(expected.project_uuid) || !nonempty(expected.board_uuid) || !nonempty(expected.page_uuid) ||
      probe.supervisor_run_id !== expected.supervisor_run_id || obs.supervisor_run_id !== expected.supervisor_run_id ||
      probe.pid !== expected.pid || obs.host_pid !== expected.pid ||
      probe.engine_sha256 !== expected.engine_sha256 || obs.engine_sha256 !== expected.engine_sha256 ||
      obs.inventory_sha256 !== expected.inventory_sha256 || obs.host_project_uuid !== expected.project_uuid ||
      obs.board_uuid !== expected.board_uuid || obs.page_uuid !== expected.page_uuid ||
      object(payload.project).uuid !== expected.project_uuid || payload.board_uuid !== expected.board_uuid ||
      object(payload.after).uuid !== expected.page_uuid) throw new Error('Scoped export launch identity mismatch');
  if (!positiveInt(editor.renderer_id) || !nonempty(editor.session_id) || !nonempty(frame.invocationId) ||
      obs.renderer_id !== editor.renderer_id || obs.renderer_session_id !== editor.session_id ||
      frame.sessionId !== editor.session_id || ack.invocationId !== frame.invocationId ||
      obs.invocation_id !== frame.invocationId || obs.export_id !== frame.invocationId ||
      ack.ok !== true || ack.accepted !== true || object(frame.reply).ok !== true || editor.window_destroyed !== true ||
      payload.scope !== 'one-existing-page-read' || payload.stability !== 'two-consecutive-samples-equal' ||
      payload.atomic_snapshot !== false || !Array.isArray(payload.samples) || payload.samples.length !== 2)
    throw new Error('Scoped export renderer handshake mismatch');
  if (typeof payload.netlist !== 'string' || !payload.netlist.trim() ||
      new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes) !== payload.netlist ||
      enet.path !== 'host-readback.enet' || enet.bytes !== bytes.length ||
      enet.sha256 !== createHash('sha256').update(bytes).digest('hex')) throw new Error('Scoped export ENET bytes mismatch');
  const attempt = object(obs.receipt_attempt), binding = object(obs.binding), revision = object(obs.revision);
  const codes = Array.isArray(attempt.issues) ? attempt.issues.map(issue => object(issue).code) : [];
  if (obs.kind !== 'jlceda-scoped-host-export-observation' || obs.schema_version !== 1 ||
      attempt.state !== 'blocked' || Object.hasOwn(attempt, 'receipt') || codes.length !== 2 ||
      !codes.includes('run-revision-missing') || !codes.includes('run-revision-authority-missing') ||
      binding.state !== 'blocked' || binding.enet_binding !== 'unbound' || revision.state !== 'unknown' ||
      obs.source_authenticated !== false || obs.engineering_verified !== false)
    throw new Error('Scoped export receipt state mismatch');
  return obs;
}
