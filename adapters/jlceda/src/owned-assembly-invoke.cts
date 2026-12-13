import crypto = require('node:crypto');

/** Invoke exactly once; envelope/ack/process success never substitutes business status.
 * On any uncertain result the owner must terminate/observe the isolated host.
 */
export async function invokeOwnedAssembly(ipc: {
  on(channel: string, listener: (event: any, raw: any) => void): unknown;
  removeListener(channel: string, listener: (event: any, raw: any) => void): unknown;
}, contents: {id: number; executeJavaScript(code: string): Promise<any>},
build: (input: Record<string, unknown>) => string, sessionId: string, request: unknown,
page: {project_uuid: string; page_uuid: string}, timeoutMs = 45000) {
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 45000) throw Error('Invalid assembly invocation deadline');
  const {buildOwnedAssemblyCommand} = await import('./owned-assembly-command.js');
  const code = buildOwnedAssemblyCommand(request, page), invocationId = crypto.randomUUID();
  const report: any = {schema_version: 1, kind: 'owned-assembly-invocation', status: 'incomplete',
    mutation_state: 'not-started', engineering_verified: false, invocation_id: invocationId};
  let listener!: (event: any, raw: any) => void, timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {timer = setTimeout(() => reject(Error('Assembly result timed out; pending call not cancelled; owner teardown required; no replay')), timeoutMs);});
  void deadline.catch(() => {});
  const frame = new Promise<any>((resolve, reject) => {
    listener = (event, raw) => {
      if (event.sender?.id !== contents.id || typeof raw !== 'string') return;
      try {
        if (Buffer.byteLength(raw) > 8 * 1048576) throw Error('Assembly result frame exceeds limit');
        const v = JSON.parse(raw);
        if (v?.sessionId !== sessionId || v?.invocationId !== invocationId) return;
        resolve(v);
      } catch (error) {reject(error);}
    };ipc.on('cliResult', listener);
  });void frame.catch(() => {});
  try {
    const expression = build({code, args: {}, sessionId, renderId: contents.id, invocationId, asyncResults: true, maxResultBytes: 8 * 1048576});
    report.mutation_state = 'unknown';
    report.ack = await Promise.race([contents.executeJavaScript(expression), deadline, frame.then(() => new Promise<never>(() => {}))]);
    if (report.ack?.ok !== true || report.ack?.accepted !== true || report.ack.invocationId !== invocationId) throw Error('Assembly acknowledgement mismatch');
    report.frame = await Promise.race([frame, deadline]);
    const reply = report.frame.reply;
    if (reply?.ok !== true || typeof reply.json !== 'string') throw Error('Assembly execution response failed');
    report.payload = JSON.parse(reply.json);
    const p = report.payload;
    if (p?.schema_version !== 1 || p.kind !== 'owned-source-module-assembly' || p.engineering_verified !== false ||
        !['not-started', 'unknown', 'saved-closed-reopened-whole-assembly-matched'].includes(p.mutation_state)) throw Error('Assembly payload malformed');
    report.mutation_state = p.mutation_state;
    if (!['assembly-persisted-drc-clean', 'assembly-persisted-drc-findings'].includes(p.status)) throw Error('Assembly business workflow incomplete');
    if (p.mutation_state !== 'saved-closed-reopened-whole-assembly-matched' || p.connection?.saved !== true || p.connection?.closed !== true ||
        p.original?.after?.uuid !== page.page_uuid || p.original?.after?.parentProjectUuid !== page.project_uuid ||
        p.connection?.reopened?.after?.uuid !== page.page_uuid || p.connection?.reopened?.after?.parentProjectUuid !== page.project_uuid ||
        p.connection?.reopened_check?.status !== 'module-pin-nets-and-all-wires-matched' || typeof p.connection?.drc_passed !== 'boolean' ||
        !Array.isArray(p.connection.drc) ||
        (p.status === 'assembly-persisted-drc-clean') !== (p.connection.drc_passed === true && p.connection.drc.length === 0))
      throw Error('Assembly persistence, page or DRC evidence mismatch');
    report.status = p.status;
  } catch (error) {report.error = error instanceof Error ? error.message : String(error);}
  finally {if (timer !== undefined) clearTimeout(timer);ipc.removeListener('cliResult', listener);}
  return report;
}
