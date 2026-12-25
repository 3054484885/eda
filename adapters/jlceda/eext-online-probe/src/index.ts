/** Fixed browser host observation. No file access, design writes or network dispatch. */
interface Host {
  sys_Environment?: {isClient?(): unknown};
  dmt_Project?: {getCurrentProjectInfo?(): Promise<unknown>};
  dmt_SelectControl?: {getCurrentDocumentInfo?(): Promise<unknown>};
  sys_FileManager?: {getProjectFile?(fileName?: string, password?: string, fileType?: 'epro'|'epro2'): Promise<unknown>};
  sys_FileSystem?: {saveFile?(fileData: unknown, fileName?: string): Promise<void>};
  sys_Dialog?: {showInformationMessage?(message: string, title: string): void};
}
declare const eda: Host | undefined;
type Reason = 'browser-required' | 'api-unavailable' | 'identity-unavailable' | 'identity-changed' | 'timeout' | 'host-error' | 'busy';
const version = '0.1.0';
const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const id = (value: unknown): string | null =>
  typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}(?![\s\S])/u.test(value) ? value : null;
function receipt() {
  return {schema_version: 1, kind: 'eda-browser-online-context', extension_version: version,
    origin_authority: 'unknown', revision_authority: 'unknown', fresh_readback: 'not-run',
    design_write: 'not-run', project_export: 'not-checked', engineering_verified: false} as const;
}
const stop = (reason: Reason) => ({...receipt(), state: 'incomplete' as const, reason, context: null});
const expired = Symbol('deadline');

export async function observeBrowserContext(host: Host | undefined, timeoutMs = 5000) {
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 5000) throw Error('Invalid probe deadline');
  try {
    if (typeof host?.sys_Environment?.isClient !== 'function') return stop('api-unavailable');
    if (host.sys_Environment.isClient() !== false) return stop('browser-required');
    const project = host.dmt_Project, selection = host.dmt_SelectControl;
    if (typeof project?.getCurrentProjectInfo !== 'function' || typeof selection?.getCurrentDocumentInfo !== 'function')
      return stop('api-unavailable');
    const deadline = performance.now() + timeoutMs;
    const bounded = async (read: () => Promise<unknown>) => {
      const remaining = Math.ceil(deadline - performance.now());
      if (remaining <= 0) throw expired;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const value = await Promise.race([new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(expired), remaining);
        }), Promise.resolve().then(read)]);
        if (performance.now() >= deadline) throw expired;
        return value;
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    };
    const sample = async () => {
      const projectId = id(record(await bounded(() => project.getCurrentProjectInfo!()))?.uuid);
      if (projectId === null) return null;
      const doc = record(await bounded(() => selection.getCurrentDocumentInfo!()));
      const pageId = id(doc?.uuid), tabId = id(doc?.tabId);
      if (pageId === null || tabId === null || doc?.parentProjectUuid !== projectId || doc?.documentType !== 1) return null;
      return {project_id: projectId, page_id: pageId, tab_id: tabId, document_type: 1 as const};
    };
    const first = await sample();
    if (!first) return stop('identity-unavailable');
    const second = await sample();
    if (!second || first.project_id !== second.project_id || first.page_id !== second.page_id ||
        first.tab_id !== second.tab_id || host.sys_Environment.isClient() !== false) return stop('identity-changed');
    const exportAvailable = typeof host.sys_FileManager?.getProjectFile === 'function' &&
      typeof host.sys_FileSystem?.saveFile === 'function';
    return {...receipt(), state: 'context-candidate' as const, reason: null,
      project_export: exportAvailable ? 'candidate' as const : 'unsupported' as const, context: second};
  } catch (error) {
    return stop(error === expired ? 'timeout' : 'host-error');
  }
}

let active = false;
export async function probeOnlineContext() {
  if (active) return stop('busy');
  active = true;
  try {
    const host = typeof eda === 'undefined' ? undefined : eda;
    const result = await observeBrowserContext(host);
    // Local handoff. The receipt never contains raw host objects or exception text.
    try { host?.sys_Dialog?.showInformationMessage?.(JSON.stringify(result, null, 2), 'AI 在线上下文'); }
    catch { /* The returned receipt remains available if the dialog fails. */ }
    return result;
  } finally { active = false; }
}
