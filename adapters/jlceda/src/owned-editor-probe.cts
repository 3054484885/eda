/** Fixed, read-only renderer handshake. Does not expose arbitrary code or design writes. */
import crypto = require('node:crypto');
import fs = require('node:fs');
import path = require('node:path');
import type {Host} from './owned-host-probe.cjs';
import {readOwnedPage, type OwnedPageRequest} from './owned-page-read.cjs';
import {verifyScopedMultiunitSample} from './scoped-multiunit-match.cjs';
import {exportOwnedDeviceLibrary, validateLibraryExportRequest, validateLibraryExportResult} from './owned-library-export.cjs';
import {exportOwnedProjectArchive, validateProjectExportRequest, validateProjectExportResult} from './owned-project-export.cjs';

import {assertOwnedProjectImportReady, invokeOwnedProjectImport, type PreparedProjectImport} from './owned-project-import.cjs';

type IpcEvent = {sender: {id: number}; returnValue?: unknown};
type Listener = (event: IpcEvent, value?: unknown) => void;
type Ipc = {on(channel: string, listener: Listener): unknown; removeListener(channel: string, listener: Listener): unknown; listenerCount(channel: string): number};
type Debugger = {attach(version?: string): void; isAttached(): boolean; detach(): void; sendCommand(method: string, params?: Record<string, unknown>): Promise<unknown>;
  on(event: 'message', listener: (event: unknown, method: string, params: any, sessionId?: string) => void): unknown;
  removeListener(event: 'message', listener: (event: unknown, method: string, params: any, sessionId?: string) => void): unknown};
type Contents = {id: number; debugger?: Debugger; executeJavaScript(code: string): Promise<unknown>; getURL(): string; getTitle(): string;
  capturePage(): Promise<{toPNG(): Buffer}>; on(event: string, listener: (...args: any[]) => void): unknown};
type Window = {id: number; webContents: Contents; loadURL(url: string): Promise<void>; destroy(): void; isDestroyed(): boolean};
type EditorRuntime = {BrowserWindow: new (options: Record<string, unknown>) => Window; ipcMain: Ipc};
type EditorHost = Host & {
  startURL(projectPath?: string): string; editorWebPreferences(): Record<string, unknown>;
  buildProbeExpression(): string; buildRunExpression(input: Record<string, unknown>): string;
  createWindowProfileItem(input: Record<string, unknown>): unknown;
  globalRuntimeProfile: {globalWindowsMap: Record<number, unknown>; globalActiveWindowId: number | null};
};
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

export const READ_ONLY_CODE = 'return {probe:1,sessionId:__CLI__.sessionId,edaType:typeof eda,editorControl:typeof eda.dmt_EditorControl};';

export function sanitizeObservedRequestUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 4096) return null;
  try { const u = new URL(raw); if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.pathname.length > 2048) return null; return u.origin + u.pathname; } catch { return null; }
}

export function isRelevantDiagnosticUrl(url: string | null): boolean {
  if (url === null) return false;
  try { return /^\/api\/(?:categories(?:\/|$)|v5\/(?:devices|components)(?:\/|$))/.test(new URL(url).pathname); } catch { return false; }
}


export async function boundedEditorCall<T>(operation: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1 || timeoutMs > 10000) throw new Error('Invalid editor operation budget');
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([operation, new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(label + ' timed out; window cleanup required, no retry')), timeoutMs);
    })]);
  } finally {if (timer !== undefined) clearTimeout(timer);}
}

export function validateReadOnlyFrame(value: unknown, sessionId: string, invocationId: string): Record<string, unknown> {
  if (!object(value) || value.sessionId !== sessionId || value.invocationId !== invocationId || !object(value.reply))
    throw new Error('Renderer frame identity mismatch');
  const reply = value.reply;
  if (reply.ok !== true || typeof reply.json !== 'string') throw new Error('Renderer execution failed or result missing');
  const payload: unknown = JSON.parse(reply.json);
  if (!object(payload) || payload.probe !== 1 || payload.sessionId !== sessionId || payload.edaType !== 'object' || payload.editorControl !== 'object')
    throw new Error('Renderer read-only payload mismatch');
  return payload;
}

export async function invokeReadOnlyHandshake(
  ipc: Ipc, contents: Pick<Contents, 'id' | 'executeJavaScript'>,
  build: (input: Record<string, unknown>) => string, sessionId: string,
  timeoutMs = 10000,
  page?: OwnedPageRequest,
  libraryRequest?: unknown,
  projectExportRequest?: unknown,
): Promise<Record<string, unknown>> {
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 10000) throw new Error('Invalid handshake timeout');
  if (libraryRequest !== undefined && !page) throw Error('Library export requires explicit page');
  if (projectExportRequest !== undefined && !page) throw Error('Project export requires explicit page');
  if (libraryRequest !== undefined && projectExportRequest !== undefined) throw Error('Library and project export are mutually exclusive');
  if (page?.source_identity && (libraryRequest!==undefined||projectExportRequest!==undefined)) throw Error('Scoped multiunit read cannot export');
  const exportRequest = libraryRequest === undefined ? undefined : validateLibraryExportRequest(libraryRequest, page!);
  const archiveRequest = projectExportRequest === undefined ? undefined : validateProjectExportRequest(projectExportRequest, page!);
  const frameLimit = exportRequest ? 8 * 1048576 : archiveRequest ? Math.max(1048576, archiveRequest.maxBytes * 2) : page?.board_uuid ? 8 * 1048576 : page ? 1048576 : 65536;
  const invocationId = crypto.randomUUID();
  let listener: Listener;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let rejectFrame!: (error: Error) => void;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('Matching renderer result frame or acknowledgement timed out; not retried')), timeoutMs);
  });
  void deadline.catch(() => {});
  const frame = new Promise<unknown>((resolve, reject) => {
    rejectFrame = reject;
    listener = (event, raw) => {
      if (event.sender.id !== contents.id || typeof raw !== 'string') return;
      // Unrelated senders/identities are ignored, never accepted as this invocation.
      let parsed: unknown;
      try {
        if (Buffer.byteLength(raw, 'utf8') > frameLimit) throw new Error('Renderer frame too large');
        parsed = JSON.parse(raw);
      } catch (error) { reject(error); return; }
      if (!object(parsed) || parsed.sessionId !== sessionId || parsed.invocationId !== invocationId) return;
      resolve(parsed);
    };
    ipc.on('cliResult', listener);
  });
  // Attach immediately: a frame may fail while the execution acknowledgement is pending.
  void frame.catch(() => {});
  try {
    const code = exportRequest ? 'const page=await (' + readOwnedPage.toString() + ')(eda,__CLI__.args);' +
      'page.library_export=await (' + exportOwnedDeviceLibrary.toString() + ')(eda,' + JSON.stringify(exportRequest) + ');return page;'
      : archiveRequest ? 'const page=await (' + readOwnedPage.toString() + ')(eda,__CLI__.args,' + JSON.stringify(archiveRequest.archiveOnly === true ? {archiveContextOnly:true} : {}) + ');' +
      'page.project_export=await (' + exportOwnedProjectArchive.toString() + ')(eda,' + JSON.stringify(archiveRequest) + ');return page;'
      : page?.source_identity ? 'return await (' + readOwnedPage.toString() + ')(eda,__CLI__.args,{},(' + verifyScopedMultiunitSample.toString() + '));'
      : page ? 'return await (' + readOwnedPage.toString() + ')(eda,__CLI__.args);' : READ_ONLY_CODE;
    const expression = build({code, args: page ?? {}, sessionId, renderId: contents.id, invocationId, asyncResults: true, maxResultBytes: frameLimit});
    const ack = await Promise.race([
      contents.executeJavaScript(expression),
      deadline,
      frame.then(() => new Promise<never>(() => {})),
    ]);
    if (!object(ack) || ack.ok !== true || ack.accepted !== true || ack.invocationId !== invocationId)
      throw new Error('Renderer acknowledgement mismatch');
    const value = await Promise.race([frame, deadline]);
    let payload: Record<string, unknown>;
    if (page) {
      try {
      if (!object(value) || value.sessionId !== sessionId || value.invocationId !== invocationId || !object(value.reply) || value.reply.ok !== true || typeof value.reply.json !== 'string')
        throw Object.assign(new Error('Page read result envelope failed'), {observation: {ack, frame: value}});
      const result: unknown = JSON.parse(value.reply.json);
      if (!object(result) || !object(result.project) || result.project.uuid !== page.project_uuid ||
          !object(result.after) || result.after.uuid !== page.page_uuid || result.after.parentProjectUuid !== page.project_uuid ||
          result.board_uuid !== page.board_uuid || result.design_write !== 'not-run' || result.engineering_verified !== false ||
          (archiveRequest?.archiveOnly === true
            ? result.scope !== 'archive-context-only' || result.netlist_scope !== 'not-run' || 'netlist' in result || 'samples' in result
            : result.stability !== 'two-consecutive-samples-equal' || !Array.isArray(result.samples) || result.samples.length !== 2))
        throw new Error('Page read result identity or stability missing');
      if (page.board_uuid !== undefined &&
          ((result.board_identity !== 'host-board-uuid' && result.board_identity !== 'manifest-bound-host-board-uuid-unavailable') ||
          !Array.isArray(result.samples) || result.samples.some(sample => !object(sample) ||
            sample.board_uuid !== page.board_uuid || sample.board_identity !== result.board_identity)))
        throw new Error('Scoped page board identity evidence missing or inconsistent');
      if (page.source_identity) {
        const {verifyScopedMultiunitHistoricalPageCapture}=await import('./historical-page-capture.js');
        verifyScopedMultiunitHistoricalPageCapture({ack, frame:value,payload:result,scope:'read-only-handshake',design_write:'not-run'},
          {project_uuid:page.project_uuid,page_uuid:page.page_uuid,session_id:sessionId},
          {board_uuid:page.source_identity.board_uuid,board_title:page.board_title!,schematic_uuid:page.source_identity.schematic_uuid},page.source_identity);
      } else if (Object.hasOwn(result,'multiunit') || (Array.isArray(result.samples) && result.samples.some(s=>object(s)&&Object.hasOwn(s,'multiunit'))))
        throw Error('Unexpected scoped multiunit evidence');
      payload = result;
      if (exportRequest) validateLibraryExportResult(result.library_export, exportRequest);
      if (archiveRequest) {
        const exported = result.project_export as any;
        if (object(exported?.file) && exported.file.sha256 === null && typeof exported.file.base64 === 'string')
          exported.file.sha256 = crypto.createHash('sha256').update(Buffer.from(exported.file.base64, 'base64')).digest('hex');
        validateProjectExportResult(exported, archiveRequest);
        if (exported.before.tabId !== (result.after as Record<string, unknown>).tabId)
          throw new Error('Project export tab differs from the observed page');
      }
      } catch (error) {
        throw Object.assign(error instanceof Error ? error : new Error(String(error)), {observation: {ack, frame: value}});
      }
    } else payload = validateReadOnlyFrame(value, sessionId, invocationId);
    return {ack, frame: value, payload, scope: 'read-only-handshake', design_write: 'not-run'};
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    ipc.removeListener('cliResult', listener!);
    rejectFrame(new Error('Handshake listener disposed'));
  }
}

export async function probeOwnedEditor(root: string, genericHost: Host, runtime?: EditorRuntime,
  page?: OwnedPageRequest & {manifest:string}, assemblyRequest?: unknown, libraryRequest?: unknown, projectExportRequest?: unknown, projectImport?: {request: PreparedProjectImport; onResult: (invocation: Awaited<ReturnType<typeof invokeOwnedProjectImport>>) => void}): Promise<Record<string, unknown>> {
  if (page?.source_identity && (assemblyRequest!==undefined||libraryRequest!==undefined||projectExportRequest!==undefined||projectImport!==undefined))
    throw Error('Scoped multiunit read must run alone');
  if (projectImport && (page || assemblyRequest !== undefined || libraryRequest !== undefined || projectExportRequest !== undefined))
    throw Error('Offline import requires its own fresh start-page session');
  if (assemblyRequest !== undefined && !page) throw Error('Assembly requires explicit owned project page');
  if (libraryRequest !== undefined && (!page || assemblyRequest !== undefined)) throw Error('Library export requires read-only owned project page');
  if (projectExportRequest !== undefined && (!page || assemblyRequest !== undefined || libraryRequest !== undefined)) throw Error('Project export requires read-only owned project page');
  for (const name of ['startURL', 'editorWebPreferences', 'buildProbeExpression', 'buildRunExpression', 'createWindowProfileItem'])
    if (typeof genericHost[name] !== 'function') throw new Error('Missing owned editor helper: ' + name);
  const host = genericHost as EditorHost;
  if (!host.globalRuntimeProfile || !object(host.globalRuntimeProfile.globalWindowsMap)) throw new Error('Missing owned window registry');
  const {BrowserWindow, ipcMain} = runtime ?? require('electron') as EditorRuntime;
  if (ipcMain.listenerCount('getSessionId') || ipcMain.listenerCount('getWinId')) throw new Error('Owned IPC channel already has an owner');
  const url = host.startURL(page?.manifest);
  const parsed = new URL(url);
  if (parsed.origin !== 'https://client' || parsed.pathname !== '/editor') throw new Error('Expected offline editor origin and path');
  // Reserve evidence before allocating a window: a journal failure must not leak it.
  const journal = path.join(root, 'editor-progress.jsonl');
  fs.writeFileSync(journal, '', {flag: 'wx'});
  const win = new BrowserWindow({show: false, width: 1280, height: 800, webPreferences: host.editorWebPreferences()});
  const wc = win.webContents, sessionId = crypto.randomUUID();
  const observedRequests: Record<string, unknown>[] = [];
  const debuggerApi = wc.debugger;
  const requestMetadata = new Map<string, {url: string | null; method?: string | undefined; resourceType?: string | undefined}>();
  const recordRequest = (entry: Record<string, unknown>): void => { if (observedRequests.length < 200) observedRequests.push({at: new Date().toISOString(), ...entry}); };
  const onDebuggerMessage = (_event: unknown, method: string, params: any): void => {
    if (!object(params) || typeof params.requestId !== 'string') return;
    const previous = requestMetadata.get(params.requestId);
    if (method === 'Network.requestWillBeSent') {
      if (params.type !== 'XHR' && params.type !== 'Fetch') return;
      const request = object(params.request) ? params.request : {};
      const safeUrl = sanitizeObservedRequestUrl(request.url);
      if (!isRelevantDiagnosticUrl(safeUrl)) return;
      const current = {url: safeUrl, method: typeof request.method === 'string' ? request.method : undefined, resourceType: params.type};
      if (requestMetadata.has(params.requestId) || requestMetadata.size < 200) requestMetadata.set(params.requestId, current);
      recordRequest({event: 'before', ...current});
    } else if (method === 'Network.responseReceived') {
      if (!previous || (params.type !== 'XHR' && params.type !== 'Fetch')) return;
      const response = object(params.response) ? params.response : {};
      const responseUrl = sanitizeObservedRequestUrl(response.url);
      recordRequest({event: 'response', url: isRelevantDiagnosticUrl(responseUrl) ? responseUrl : previous.url,
        method: previous.method, resourceType: params.type,
        statusCode: typeof response.status === 'number' ? response.status : undefined});
    } else if (method === 'Network.loadingFailed') {
      if (!previous) return;
      recordRequest({event: 'error', url: previous.url, method: previous.method, resourceType: previous.resourceType,
        error: typeof params.errorText === 'string' && /^net::ERR_[A-Z0-9_]+$/.test(params.errorText) ? params.errorText : 'unclassified'});
      requestMetadata.delete(params.requestId);
    } else if (method === 'Network.loadingFinished' && previous) requestMetadata.delete(params.requestId);
  };
  let debuggerListenerRegistered = false;
  const sessionListener: Listener = event => {event.returnValue = event.sender.id === wc.id ? sessionId : null;};
  const windowListener: Listener = event => {event.returnValue = event.sender.id === wc.id ? win.id : null;};
  const report: Record<string, unknown> = {window_id: win.id, renderer_id: wc.id, session_id: sessionId,
    start_url: url, design_write: 'not-run', probes: [], console: []};
  const record = (step: string, detail?: unknown): void => {
    fs.appendFileSync(journal, JSON.stringify({at: new Date().toISOString(), step, detail}) + '\n');
  };
    const deadline = Date.now() + (projectImport ? 80000 : assemblyRequest === undefined ? 35000 : 80000);
  const bounded = <T,>(operation: Promise<T>, label: string): Promise<T> => {
    const remaining = deadline - Date.now();
    if (remaining < 1) throw new Error('Owned editor total budget exhausted; no retry');
    return boundedEditorCall(operation, Math.min(10000, remaining), label);
  };
  try {
    ipcMain.on('getSessionId', sessionListener); ipcMain.on('getWinId', windowListener);
    let enableNetwork: Promise<unknown> = Promise.resolve();
    if (debuggerApi) {
      debuggerApi.on('message', onDebuggerMessage); debuggerListenerRegistered = true;
      debuggerApi.attach('1.3');
      if (!debuggerApi.isAttached()) throw new Error('Owned renderer CDP debugger did not attach');
      enableNetwork = debuggerApi.sendCommand('Network.enable');
      report.network_observation = 'owned-renderer-cdp-metadata';
    } else report.network_observation = 'unavailable';
    report.network = observedRequests;
    host.globalRuntimeProfile.globalWindowsMap[win.id] = host.createWindowProfileItem({win, initLanguage: 'zh-cn', initURL: url});
    host.globalRuntimeProfile.globalActiveWindowId = win.id;
    wc.on('console-message', (event: {message?: string; level?: string}) => {
      const entries = report.console as unknown[];
      if (entries.length < 100) entries.push({message: event.message, level: event.level});
    });
    record('load-started', {url, window: win.id, renderer: wc.id});
    await Promise.all([bounded(win.loadURL(url), 'Editor page load'), bounded(enableNetwork, 'Network domain enable')]);
    record('load-returned');
    let ready = false;
    for (let n = 0; n < 25; n++) {
      const result = await bounded(wc.executeJavaScript(host.buildProbeExpression()), 'Command space probe');
      record('command-probe', result);
      (report.probes as unknown[]).push(result);
      if (object(result) && result.ready === true && result.asyncResults === true) {ready = true; break;}
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    if (!ready) throw new Error('Owned renderer command space is not ready');
    if (page) {
      // Command space can precede initial project loading. Poll reads only, never re-open.
      let projectReady = false;
      for (let n = 0; n < 20; n++) {
        const result = await bounded(wc.executeJavaScript('document.title'), 'Project identity observation');
        record('project-identity', result);
        if (typeof result === 'string' && result.includes(path.basename(page.manifest, '.eprj3'))) {projectReady = true; break;}
        await new Promise(resolve => setTimeout(resolve, 500));
      }
      if (!projectReady) throw new Error('Requested project identity not observed');
    }
    if (projectImport) {
      const handshakeBudget = Math.min(10000, deadline - Date.now());
      if (handshakeBudget < 1) throw Error('Owned editor budget exhausted before offline import handshake');
      report.handshake = await invokeReadOnlyHandshake(ipcMain, wc, input => host.buildRunExpression(input), sessionId, handshakeBudget);
      let startPageReady = false;
      for (let n = 0; n < 10; n++) {
        const ui = await bounded(wc.executeJavaScript('({title:document.title,home:document.body?.innerText?.includes("新建工程"),session:window.__EDA_SESSION_ID__})'), 'Offline import start page');
        if (object(ui) && ui.session === sessionId && typeof ui.title === 'string' && ui.title.includes('4.1.128') && ui.home === true) {
          startPageReady = true; break;
        }
        await new Promise(resolve => setTimeout(resolve, 500));
      }
      const origin = new URL(wc.getURL());
      if (!startPageReady || origin.origin !== parsed.origin || origin.pathname !== '/editor') throw Error('Expected offline start page before import');
      const budget = Math.min(35000, deadline - Date.now());
      if (budget < 1) throw Error('Owned editor budget exhausted before offline import');
      const invocation = await invokeOwnedProjectImport(ipcMain, wc, input => host.buildRunExpression(input), sessionId, projectImport.request,
        detail => {
          assertOwnedProjectImportReady(projectImport.request);
          fs.appendFileSync(journal, JSON.stringify({at: new Date().toISOString(), step: 'offline-project-import-dispatching-no-replay', detail}) + '\n', {flush: true});
          report.design_write = 'unknown';
        }, budget);
      report.project_import = invocation;
      projectImport.onResult(invocation);
      record('offline-project-import-invocation-returned', {status: invocation.status, mutation_state: invocation.mutation_state});
      // Import may change the active view; the post-disposal disk observation is separate.
      if (invocation.status !== 'api-returned') throw Error('Offline project import incomplete; see invocation and disk observations');
      return report;
    }
    if (assemblyRequest === undefined) {
      const handshakeBudget = Math.min(10000, deadline - Date.now());
      if (handshakeBudget < 1) throw new Error('Owned editor total budget exhausted before handshake');
      report.handshake = await invokeReadOnlyHandshake(ipcMain, wc, input => host.buildRunExpression(input), sessionId, handshakeBudget, page, libraryRequest, projectExportRequest);
    } else {
      const {invokeOwnedAssembly} = require('./owned-assembly-invoke.cjs') as typeof import('./owned-assembly-invoke.cjs');
      const budget = Math.min(45000, deadline - Date.now());
      if (budget < 1) throw Error('Owned editor total budget exhausted before assembly');
      report.design_write = 'unknown';
      const invocation = await invokeOwnedAssembly(ipcMain, wc, input => host.buildRunExpression(input), sessionId, assemblyRequest, page!, budget);
      report.assembly = invocation;
      report.design_write = invocation.mutation_state;
      if (invocation.status === 'incomplete') throw Error('Assembly invocation incomplete; see preserved observation');
    }
    record('async-handshake-returned');
    // UI readiness is observed separately from the earlier command-space probe.
    let ui: unknown;
    for (let n = 0; n < 20; n++) {
      ui = await bounded(wc.executeJavaScript('({title:document.title,text:document.body?.innerText?.slice(0,1600),session:window.__EDA_SESSION_ID__})'), 'Editor UI observation');
      record('ui-observed', {attempt: n, title: object(ui) ? ui.title : null});
      if (object(ui) && typeof ui.title === 'string' && ui.title.includes('4.1.128') && typeof ui.text === 'string' && (page || ui.text.includes('新建工程'))) break;
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    report.ui = ui;
    if (!object(ui) || ui.session !== sessionId || typeof ui.title !== 'string' || !ui.title.includes('4.1.128') || typeof ui.text !== 'string' || (!page && !ui.text.includes('新建工程')))
      throw new Error('Owned editor start page not observed');
    report.final_url = wc.getURL();
    if (new URL(wc.getURL()).origin !== parsed.origin) throw new Error('Editor navigated outside owned origin');
    fs.writeFileSync(path.join(root, 'editor.png'), (await bounded(wc.capturePage(), 'Editor screenshot')).toPNG(), {flag: 'wx'});
    record('start-page-observed');
    report.ui_scope = page ? 'existing-schematic-page' : 'start-page-only';
    return report;
  } catch (error) {
    report.error = error instanceof Error ? {name: error.name, message: error.message} : {message: String(error)};
    if (object(error) && object(error.observation)) report.failed_invocation = error.observation;
    throw error;
  } finally {
    if (debuggerApi) {
      try {
        if (debuggerListenerRegistered) debuggerApi.removeListener('message', onDebuggerMessage);
        if (debuggerApi.isAttached()) debuggerApi.detach();
      } catch (error) { report.network_cleanup_error = error instanceof Error ? error.message.slice(0, 256) : 'unknown cleanup error'; }
    }
    report.network = observedRequests;
    ipcMain.removeListener('getSessionId', sessionListener); ipcMain.removeListener('getWinId', windowListener);
    delete host.globalRuntimeProfile.globalWindowsMap[win.id];
    if (host.globalRuntimeProfile.globalActiveWindowId === win.id) host.globalRuntimeProfile.globalActiveWindowId = null;
    if (!win.isDestroyed()) win.destroy();
    report.window_destroyed = win.isDestroyed();
    fs.writeFileSync(path.join(root, 'editor-observation.json'), JSON.stringify(report, null, 2) + '\n', {flag: 'wx'});
    record('window-cleanup-returned');
  }
}
