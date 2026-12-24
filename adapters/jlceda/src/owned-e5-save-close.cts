/** E5-T1 save-close primitive. Process-tree teardown and snapshot sealing belong
 * to the external supervisor. This function never claims either observation.
 */
export async function runOwnedE5SaveClose(api: any, identity: {projectId: string; pageUuid: string; tabId: string}, observeTabAbsent: ((tabId: string) => Promise<any>) | undefined, timeoutMs = 10000) {
  const result: any = {schema_version: 1, kind: 'owned-e5-save-close', state: 'blocked', mutation_state: 'unknown', engineering_verified: false,
    fresh_process_verified: false, process_tree_exit: 'not-observed', snapshot_seal: 'not-run', steps: []};
  const deadline = performance.now() + timeoutMs;
  const bounded = async (label: string, operation: () => Promise<any>) => {
    const remaining = Math.ceil(deadline - performance.now());
    if (remaining <= 0) throw Error(label + ' deadline exhausted before invocation');
    result.steps.push(label + '-started');
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const value = await Promise.race([Promise.resolve().then(operation), new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(Error(label + ' timed out; outcome unknown; no replay')), remaining);
      })]);
      if (performance.now() >= deadline) throw Error(label + ' timed out; outcome unknown; no replay');
      result.steps.push(label + '-returned');return value;
    } finally {if (timer !== undefined) clearTimeout(timer);}
  };
  const context = async () => {
    const current = await bounded('context', () => api.dmt_SelectControl.getCurrentDocumentInfo());
    if (current?.uuid !== identity.pageUuid || current?.parentProjectUuid !== identity.projectId || current?.tabId !== identity.tabId || current?.documentType !== 1)
      throw Error('E5 save-close document identity changed');
  };
  try {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 180000 || !identity || typeof identity.projectId !== 'string' || !identity.projectId || typeof identity.pageUuid !== 'string' || !identity.pageUuid ||
        typeof identity.tabId !== 'string' || !identity.tabId || typeof observeTabAbsent !== 'function' ||
        typeof api?.sch_Document?.save !== 'function' || typeof api?.sch_SourceDocument?.waitForPersistReady !== 'function' ||
        typeof api?.dmt_EditorControl?.closeDocument !== 'function' || typeof api?.dmt_SelectControl?.getCurrentDocumentInfo !== 'function')
      throw Error('E5 save-close required capability unsupported');
    await context();
    result.save = await bounded('save', () => api.sch_Document.save());
    if (result.save !== true) throw Error('E5 save did not return true');
    await context();
    result.persist = await bounded('persist-barrier', () => api.sch_SourceDocument.waitForPersistReady({projectId: identity.projectId, timeoutMs: 5000}));
    if (result.persist?.ok !== true || !Array.isArray(result.persist.value?.pendingDocs) || result.persist.value.pendingDocs.length !== 0 || result.persist.value.notApplicable === true)
      throw Error('E5 persistence barrier not drained');
    await context();
    result.close = await bounded('close', () => api.dmt_EditorControl.closeDocument(identity.tabId));
    if (result.close !== true) throw Error('E5 document close did not return true');
    result.tab_absence = await bounded('tab-absence', () => observeTabAbsent(identity.tabId));
    if (result.tab_absence?.authority !== 'independent-observer' || result.tab_absence?.state !== 'absent' || result.tab_absence?.tab_id !== identity.tabId ||
        typeof result.tab_absence?.evidence_id !== 'string' || !result.tab_absence.evidence_id.trim() ||
        typeof result.tab_absence?.observer_id !== 'string' || !result.tab_absence.observer_id.trim() ||
        typeof result.tab_absence?.observed_at !== 'string' || !Number.isFinite(Date.parse(result.tab_absence.observed_at)))
      throw Error('E5 independent tab absence not observed');
    result.state = 'tab-closed-process-exit-pending';
    result.mutation_state = 'save-close-observed';
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error);
  }
  return result;
}
