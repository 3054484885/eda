/** Pure fail-closed ordering for E5 writer, process-exit verification, snapshot
 * seal, and reader. Injected observations are candidate evidence only. This
 * harness cannot authenticate its own callbacks or authorize engineering pass.
 */
export interface E5SupervisorPorts {
  runWriter: (signal: AbortSignal) => Promise<unknown>;
  verifyWriterProcessTreeExit: (writer: unknown, signal: AbortSignal) => Promise<unknown>;
  sealSavedSnapshot: (writer: unknown, processExit: unknown, signal: AbortSignal) => Promise<unknown>;
  verifySnapshotSeal: (writer: unknown, processExit: unknown, seal: unknown, signal: AbortSignal) => Promise<unknown>;
  runFreshReader: (seal: unknown, signal: AbortSignal) => Promise<unknown>;
  verifyReaderProcessTreeExit: (reader: unknown, signal: AbortSignal) => Promise<unknown>;
  verifyReaderInputCopy: (seal: unknown, reader: unknown, signal: AbortSignal) => Promise<unknown>;
}

const object = (value: unknown): value is Record<string, any> => value !== null && typeof value === 'object' && !Array.isArray(value);
const affirmative = (value: unknown, key: string) => object(value) && value[key] === true;

/** A process list is diagnostic only. A future trusted collector must provide
 * a Windows Job Object witness that was attached at process creation, with
 * breakaway disabled and a complete active-process query after writer exit.
 * This shape checker does not authenticate a caller-supplied witness. */
export function validateE5JobExitWitness(value: unknown, writer: Record<string, any>) {
  if (!object(value) || value.kind !== 'windows-job-object-exit-witness' || value.state !== 'candidate' ||
      value.run_id !== writer.run_id || value.root_pid !== writer.process_identity?.pid ||
      value.root_instance_key !== writer.process_identity?.instance_key ||
      typeof value.job_instance_key !== 'string' || !value.job_instance_key.trim() ||
      value.breakaway_allowed !== false || value.assignment_complete !== true || value.query_complete !== true ||
      value.active_process_count !== 0 || !Array.isArray(value.residual_processes) || value.residual_processes.length !== 0 ||
      !Number.isSafeInteger(value.observed_at_unix_ms) || value.observed_at_unix_ms < 1 ||
      !Number.isSafeInteger(value.writer_exit_at_unix_ms) || value.writer_exit_at_unix_ms < 1 ||
      value.observed_at_unix_ms < value.writer_exit_at_unix_ms ||
      typeof value.collector_build_id !== 'string' || !value.collector_build_id.trim())
    return {accepted: false, evidence_trust: 'candidate-unverified', reason: 'Incomplete or inconsistent Windows Job Object witness'};
  return {accepted: true, evidence_trust: 'candidate-unverified', engineering_verified: false,
    reason: 'Witness structure is coherent but collector provenance is not authenticated'};
}

export async function runOwnedE5Supervisor(ports: E5SupervisorPorts, timeoutMs = 180000) {
  const report: any = {schema_version: 1, kind: 'owned-e5-supervisor-ordering', state: 'blocked', engineering_verified: false,
    reader_started: false, steps: [], evidence_trust: 'candidate-unverified'};
  const deadline = Date.now() + timeoutMs;
  const run = async (name: string, operation: (signal: AbortSignal) => Promise<unknown>) => {
    report.steps.push(name + '-started');
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) throw Error(name + ' timed out; outcome unknown; no replay');
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const result = await Promise.race([Promise.resolve().then(() => operation(controller.signal)), new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {controller.abort(Error(name + ' timed out')); reject(Error(name + ' timed out; outcome unknown; no replay'));}, remainingMs);
    })]).finally(() => {if (timer !== undefined) clearTimeout(timer);});
    report.steps.push(name + '-returned');
    return result;
  };
  try {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 180000) throw Error('E5 supervisor deadline invalid');
    for (const name of ['runWriter','verifyWriterProcessTreeExit','sealSavedSnapshot','verifySnapshotSeal','runFreshReader','verifyReaderProcessTreeExit','verifyReaderInputCopy'])
      if (typeof (ports as any)?.[name] !== 'function') throw Error('E5 supervisor port unsupported: ' + name);
    report.writer = await run('writer', ports.runWriter);
    if (!object(report.writer) || report.writer.state !== 'tab-closed-process-exit-pending' || report.writer.fresh_process_verified !== false ||
        !object(report.writer.process_identity) || !Number.isSafeInteger(report.writer.process_identity.pid) || report.writer.process_identity.pid < 1 ||
        typeof report.writer.process_identity.instance_key !== 'string' || !report.writer.process_identity.instance_key.trim() ||
        typeof report.writer.run_id !== 'string' || !report.writer.run_id.trim())
      throw Error('Writer save-close candidate incomplete');
    report.process_tree_exit = await run('writer-process-tree-exit-verification', signal => ports.verifyWriterProcessTreeExit(report.writer, signal));
    if (!affirmative(report.process_tree_exit, 'verified') || report.process_tree_exit.run_id !== report.writer.run_id ||
        JSON.stringify(report.process_tree_exit.process_identity) !== JSON.stringify(report.writer.process_identity) ||
        !Array.isArray(report.process_tree_exit.residual_pids) || report.process_tree_exit.residual_pids.length !== 0 ||
        typeof report.process_tree_exit.evidence_id !== 'string' || !report.process_tree_exit.evidence_id.trim())
      throw Error('Writer process-tree exit not verified');
    report.saved_snapshot = await run('saved-snapshot-seal', signal => ports.sealSavedSnapshot(report.writer, report.process_tree_exit, signal));
    report.snapshot_seal = await run('saved-snapshot-seal-verification', signal => ports.verifySnapshotSeal(report.writer, report.process_tree_exit, report.saved_snapshot, signal));
    if (report.snapshot_seal?.evidence_trust !== 'local-byte-consistency-only' || !affirmative(report.snapshot_seal, 'verified') || report.snapshot_seal.run_id !== report.writer.run_id ||
        report.snapshot_seal.engineering_verified !== false ||
        report.snapshot_seal.snapshot_id !== report.saved_snapshot?.snapshot_id || report.snapshot_seal.root_sha256 !== report.saved_snapshot?.root_sha256 ||
        !object(report.saved_snapshot) || report.saved_snapshot.state !== 'byte-snapshot-sealed-candidate' || report.saved_snapshot.source_run_id !== report.writer.run_id ||
        typeof report.saved_snapshot.snapshot_id !== 'string' || !report.saved_snapshot.snapshot_id.trim() ||
        typeof report.saved_snapshot.root_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(report.saved_snapshot.root_sha256) ||
        typeof report.snapshot_seal.evidence_id !== 'string' || !report.snapshot_seal.evidence_id.trim())
      throw Error('Saved snapshot seal not verified');
    report.reader_started = true;
    report.reader = await run('fresh-reader', signal => ports.runFreshReader(report.saved_snapshot, signal));
    if (!object(report.reader) || report.reader.state !== 'readback-captured' ||
        typeof report.reader.run_id !== 'string' || !report.reader.run_id.trim() || report.reader.run_id === report.writer.run_id ||
        report.reader.snapshot_id !== report.saved_snapshot.snapshot_id || report.reader.root_sha256 !== report.saved_snapshot.root_sha256 ||
        !object(report.reader.process_identity) || !Number.isSafeInteger(report.reader.process_identity.pid) || report.reader.process_identity.pid < 1 ||
        typeof report.reader.process_identity.instance_key !== 'string' || !report.reader.process_identity.instance_key.trim() ||
        report.reader.process_identity.instance_key === report.writer.process_identity.instance_key)
      throw Error('Reader run/process identity or sealed snapshot binding invalid');
    report.reader_process_tree_exit = await run('reader-process-tree-exit-verification', signal => ports.verifyReaderProcessTreeExit(report.reader, signal));
    if (!affirmative(report.reader_process_tree_exit, 'verified') || report.reader_process_tree_exit.run_id !== report.reader?.run_id ||
        JSON.stringify(report.reader_process_tree_exit.process_identity) !== JSON.stringify(report.reader?.process_identity) ||
        !Array.isArray(report.reader_process_tree_exit.residual_pids) || report.reader_process_tree_exit.residual_pids.length !== 0 ||
        typeof report.reader_process_tree_exit.evidence_id !== 'string' || !report.reader_process_tree_exit.evidence_id.trim())
      throw Error('Reader process-tree exit not verified');
    report.reader_copy = await run('reader-copy-verification', signal => ports.verifyReaderInputCopy(report.saved_snapshot, report.reader, signal));
    if (!affirmative(report.reader_copy, 'verified') || report.reader_copy.snapshot_id !== report.saved_snapshot.snapshot_id ||
        report.reader_copy.root_sha256 !== report.saved_snapshot.root_sha256 || report.reader_copy.reader_run_id !== report.reader.run_id)
      throw Error('Reader input copy/readback not verified');
    report.state = 'reader-observed-pending-e5-validation';
  } catch (error) {
    report.error = error instanceof Error ? error.message : String(error);
  }
  return report;
}
