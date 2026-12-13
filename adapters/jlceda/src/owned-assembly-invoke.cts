import crypto = require('node:crypto');
import {verifyLibraryImportObservation} from './owned-library-import.cjs';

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
  const started=Date.now();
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
    const expectedKind=(request as any)?.kind==='owned-library-file-placement-request'
      ?'owned-library-file-placement':'owned-source-module-assembly';
    if(p?.kind!==expectedKind)throw Error('Request and response business kinds mismatch');
    if (p?.kind === 'owned-library-file-placement') {
      const imported = request as any;
      if(p.status==='incomplete'&&p.error==='Library identities remapped; observed mapping is not content equivalence evidence'&&
        p.saved===undefined&&p.closed===undefined&&p.mutation_state==='unknown'){
        const {invokeOwnedImportCommit}=await import('./owned-import-commit-invoke.js');
        report.remapped_commit=await invokeOwnedImportCommit(ipc,contents,build,sessionId,imported,p,timeoutMs-(Date.now()-started));
        if(report.remapped_commit.status==='incomplete')throw Error('Remapped import commit incomplete; inspect retained evidence');
        report.status=report.remapped_commit.status;report.mutation_state=report.remapped_commit.mutation_state;return report;
      }
      if (imported?.kind !== 'owned-library-file-placement-request' || p.schema_version !== 1 || p.engineering_verified !== false ||
          p.fresh_process_verified !== false ||
          p.archive_sha256 !== imported.file.sha256 || p.saved !== true || p.closed !== true ||
          p.mutation_state !== 'saved-closed-reopened-import-matched' ||
          !['library-import-persisted-drc-clean','library-import-persisted-drc-findings'].includes(p.status) ||
          p.before?.after?.uuid !== page.page_uuid || p.before?.after?.parentProjectUuid !== page.project_uuid ||
          p.reopened?.after?.uuid !== page.page_uuid || p.reopened?.after?.parentProjectUuid !== page.project_uuid ||
          p.reopened_check?.status !== 'import-whole-baseline-and-complete-pins-matched' ||
          !Array.isArray(p.verification_observations) || p.verification_observations.length !== 2 ||
          typeof p.drc_passed !== 'boolean' || !Array.isArray(p.drc) ||
          (p.status === 'library-import-persisted-drc-clean') !== (p.drc_passed === true && p.drc.length === 0))
        throw Error('Library import persistence evidence incomplete');
      // Recompute from the returned observations, not the renderer status label.
      for(const [index,key] of ['immediate','reopened'].entries()){
        const observed=p.verification_observations[index];
        const checked=verifyLibraryImportObservation(imported,p.before,p[key],{before:p.old_wires,current:observed.wires},p.add?.value,observed.source);
        if(JSON.stringify(checked)!==JSON.stringify(p[key+'_check']))throw Error('Library import check differs from observations');
      }
      const canonical=(v:any):string=>JSON.stringify(v!==null&&typeof v==='object'?Array.isArray(v)
        ?v.map(x=>JSON.parse(canonical(x))):Object.fromEntries(Object.keys(v).sort().map(k=>[k,JSON.parse(canonical(v[k]))])):v);
      if(canonical(p.immediate_check)!==canonical(p.reopened_check))throw Error('Import identity changed after reopen');
      report.status = p.status;report.mutation_state = p.mutation_state;return report;
    }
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
