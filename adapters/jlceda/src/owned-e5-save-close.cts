/** E5-T1 save-close primitive. Process-tree teardown and snapshot sealing belong
 * to the external supervisor. This function never claims either observation.
 */
import crypto = require('node:crypto');

/** Classify a supplied split-screen tree without asserting its provenance. */
function classifyE5TabTree(tree: unknown, tabId: string) {
  if (typeof tabId !== 'string' || !tabId)
    throw Error('E5 tab observation identity invalid');
  const tabIds: string[] = [];
  const splitIds = new Set<string>();
  const visited = new Set<object>();
  const walk = (value: unknown, depth: number): void => {
    if (!value || typeof value !== 'object' || Array.isArray(value) || visited.has(value) || depth > 32)
      throw Error('E5 split-screen tree is invalid or cyclic');
    visited.add(value);
    const node = value as Record<string, unknown>;
    if (typeof node.id !== 'string' || !node.id) throw Error('E5 split-screen node identity missing');
    if (splitIds.has(node.id)) throw Error('E5 split-screen tree has duplicate node identities');
    splitIds.add(node.id);
    if (Array.isArray(node.tabs)) {
      if (node.children !== undefined) throw Error('E5 split-screen node has tabs and children');
      for (const entry of node.tabs) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry))
          throw Error('E5 split-screen tab identity missing');
        const entryTabId = (entry as Record<string, unknown>).tabId;
        if (typeof entryTabId !== 'string' || !entryTabId) throw Error('E5 split-screen tab identity missing');
        tabIds.push(entryTabId);
      }
      return;
    }
    if (!Array.isArray(node.children) || node.children.length === 0)
      throw Error('E5 split-screen tree has incomplete coverage');
    for (const child of node.children) walk(child, depth + 1);
  };
  walk(tree, 0);
  if (new Set(tabIds).size !== tabIds.length) throw Error('E5 split-screen tree has duplicate tab identities');
  return tabIds.includes(tabId) ? 'present' : 'absent';
}

export function observeE5TabAbsence(tree: unknown, tabId: string) {
  const state = classifyE5TabTree(tree, tabId);
  const serialized = JSON.stringify({tab_id: tabId, tree});
  return {evidence_trust: 'host-sample-candidate', state, tab_id: tabId,
    observed_at: new Date().toISOString(), evidence_id: crypto.createHash('sha256').update(serialized).digest('hex')};
}

export async function runOwnedE5SaveClose(api: any, identity: {projectId: string; pageUuid: string; tabId: string}, timeoutMs = 10000) {
  const result: any = {schema_version: 1, kind: 'owned-e5-save-close', state: 'blocked', mutation_state: 'unknown', engineering_verified: false,
    fresh_process_verified: false, process_tree_exit: 'not-observed', snapshot_seal: 'not-run', steps: []};
  let deadline = Number.POSITIVE_INFINITY;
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
        typeof identity.tabId !== 'string' || !identity.tabId ||
        typeof api?.sch_Document?.save !== 'function' || typeof api?.sch_SourceDocument?.waitForPersistReady !== 'function' ||
        typeof api?.dmt_EditorControl?.closeDocument !== 'function' || typeof api?.dmt_SelectControl?.getCurrentDocumentInfo !== 'function' ||
        typeof api?.dmt_EditorControl?.getSplitScreenTree !== 'function')
      throw Error('E5 save-close required capability unsupported');
    deadline = performance.now() + timeoutMs;
    await context();
    result.save = await bounded('save', () => api.sch_Document.save());
    if (result.save !== true) throw Error('E5 save did not return true');
    await context();
    result.persist = await bounded('persist-barrier', () => api.sch_SourceDocument.waitForPersistReady({projectId: identity.projectId, timeoutMs: 5000}));
    if (result.persist?.ok !== true || !Array.isArray(result.persist.value?.pendingDocs) || result.persist.value.pendingDocs.length !== 0 || result.persist.value.notApplicable === true)
      throw Error('E5 persistence barrier not drained');
    await context();
    const census = (label: string) => bounded(label, async () => ({
      state: classifyE5TabTree(await api.dmt_EditorControl.getSplitScreenTree(), identity.tabId),
      tab_id: identity.tabId,
      evidence_trust: 'host-sample-candidate',
    }));
    result.tab_before_close = await census('tab-before-close');
    if (result.tab_before_close.state !== 'present') throw Error('E5 target tab missing before close');
    await context();
    result.close = await bounded('close', () => api.dmt_EditorControl.closeDocument(identity.tabId));
    if (result.close !== true) throw Error('E5 document close did not return true');
    result.tab_after_close = await census('tab-after-close');
    if (result.tab_after_close.state !== 'absent') throw Error('E5 target tab still present after close');
    result.mutation_state = 'save-close-host-candidate';
    result.error = 'E5 independent tab observation not bound to this host run';
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error);
  }
  return result;
}

/** Build the fixed renderer operation for a tab already observed by the host. */
export function buildOwnedE5SaveCloseCode(identity: {projectId: string; pageUuid: string; tabId: string}, timeoutMs: number): string {
  if (![identity?.projectId, identity?.pageUuid].every(id => typeof id === 'string' && /^[a-f0-9]{16,64}$/u.test(id)) ||
      typeof identity.tabId !== 'string' || !identity.tabId || identity.tabId.length > 256 ||
      /[\u0000-\u001f\u007f]/u.test(identity.tabId) ||
      !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 10000)
    throw Error('Invalid owned E5 renderer scope');
  const {projectId, pageUuid, tabId} = identity;
  return 'const classifyE5TabTree=' + classifyE5TabTree.toString() + ';return await (' +
    runOwnedE5SaveClose.toString() + ')(eda,' + JSON.stringify({projectId, pageUuid, tabId}) + ',' + timeoutMs + ');';
}