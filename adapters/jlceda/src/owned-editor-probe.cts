/** Fixed, read-only renderer handshake. Does not expose arbitrary code or design writes. */
import crypto = require('node:crypto');
import fs = require('node:fs');
import path = require('node:path');
import type {Host} from './owned-host-probe.cjs';

type IpcEvent = {sender: {id: number}; returnValue?: unknown};
type Listener = (event: IpcEvent, value?: unknown) => void;
type Ipc = {on(channel: string, listener: Listener): unknown; removeListener(channel: string, listener: Listener): unknown; listenerCount(channel: string): number};
type Contents = {id: number; executeJavaScript(code: string): Promise<unknown>; getURL(): string; getTitle(): string;
  capturePage(): Promise<{toPNG(): Buffer}>; on(event: string, listener: (...args: any[]) => void): unknown};
type Window = {id: number; webContents: Contents; loadURL(url: string): Promise<void>; destroy(): void; isDestroyed(): boolean};
type EditorRuntime = {BrowserWindow: new (options: Record<string, unknown>) => Window; ipcMain: Ipc};
type EditorHost = Host & {
  startURL(): string; editorWebPreferences(): Record<string, unknown>;
  buildProbeExpression(): string; buildRunExpression(input: Record<string, unknown>): string;
  createWindowProfileItem(input: Record<string, unknown>): unknown;
  globalRuntimeProfile: {globalWindowsMap: Record<number, unknown>; globalActiveWindowId: number | null};
};
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

export const READ_ONLY_CODE = 'return {probe:1,sessionId:__CLI__.sessionId,edaType:typeof eda,editorControl:typeof eda.dmt_EditorControl};';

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
): Promise<Record<string, unknown>> {
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 10000) throw new Error('Invalid handshake timeout');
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
        if (Buffer.byteLength(raw, 'utf8') > 65536) throw new Error('Renderer frame too large');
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
    const expression = build({code: READ_ONLY_CODE, args: {}, sessionId, renderId: contents.id, invocationId, asyncResults: true, maxResultBytes: 65536});
    const ack = await Promise.race([
      contents.executeJavaScript(expression),
      deadline,
      frame.then(() => new Promise<never>(() => {})),
    ]);
    if (!object(ack) || ack.ok !== true || ack.accepted !== true || ack.invocationId !== invocationId)
      throw new Error('Renderer acknowledgement mismatch');
    const value = await Promise.race([frame, deadline]);
    const payload = validateReadOnlyFrame(value, sessionId, invocationId);
    return {ack, frame: value, payload, scope: 'read-only-handshake', design_write: 'not-run'};
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    ipc.removeListener('cliResult', listener!);
    rejectFrame(new Error('Handshake listener disposed'));
  }
}

export async function probeOwnedEditor(root: string, genericHost: Host, runtime?: EditorRuntime): Promise<Record<string, unknown>> {
  for (const name of ['startURL', 'editorWebPreferences', 'buildProbeExpression', 'buildRunExpression', 'createWindowProfileItem'])
    if (typeof genericHost[name] !== 'function') throw new Error('Missing owned editor helper: ' + name);
  const host = genericHost as EditorHost;
  if (!host.globalRuntimeProfile || !object(host.globalRuntimeProfile.globalWindowsMap)) throw new Error('Missing owned window registry');
  const {BrowserWindow, ipcMain} = runtime ?? require('electron') as EditorRuntime;
  if (ipcMain.listenerCount('getSessionId') || ipcMain.listenerCount('getWinId')) throw new Error('Owned IPC channel already has an owner');
  const url = host.startURL();
  const parsed = new URL(url);
  if (parsed.origin !== 'https://client' || parsed.pathname !== '/editor') throw new Error('Expected offline editor origin and path');
  // Reserve evidence before allocating a window: a journal failure must not leak it.
  const journal = path.join(root, 'editor-progress.jsonl');
  fs.writeFileSync(journal, '', {flag: 'wx'});
  const win = new BrowserWindow({show: false, width: 1280, height: 800, webPreferences: host.editorWebPreferences()});
  const wc = win.webContents, sessionId = crypto.randomUUID();
  const sessionListener: Listener = event => {event.returnValue = event.sender.id === wc.id ? sessionId : null;};
  const windowListener: Listener = event => {event.returnValue = event.sender.id === wc.id ? win.id : null;};
  const report: Record<string, unknown> = {window_id: win.id, renderer_id: wc.id, session_id: sessionId,
    start_url: url, design_write: 'not-run', probes: [], console: []};
  const record = (step: string, detail?: unknown): void => {
    fs.appendFileSync(journal, JSON.stringify({at: new Date().toISOString(), step, detail}) + '\n');
  };
  const deadline = Date.now() + 35000;
  const bounded = <T,>(operation: Promise<T>, label: string): Promise<T> => {
    const remaining = deadline - Date.now();
    if (remaining < 1) throw new Error('Owned editor total budget exhausted; no retry');
    return boundedEditorCall(operation, Math.min(10000, remaining), label);
  };
  try {
    ipcMain.on('getSessionId', sessionListener); ipcMain.on('getWinId', windowListener);
    host.globalRuntimeProfile.globalWindowsMap[win.id] = host.createWindowProfileItem({win, initLanguage: 'zh-cn', initURL: url});
    host.globalRuntimeProfile.globalActiveWindowId = win.id;
    wc.on('console-message', (event: {message?: string; level?: string}) => {
      const entries = report.console as unknown[];
      if (entries.length < 100) entries.push({message: event.message, level: event.level});
    });
    record('load-started', {url, window: win.id, renderer: wc.id});
    await bounded(win.loadURL(url), 'Editor page load');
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
    const handshakeBudget = Math.min(10000, deadline - Date.now());
    if (handshakeBudget < 1) throw new Error('Owned editor total budget exhausted before handshake');
    report.handshake = await invokeReadOnlyHandshake(ipcMain, wc, input => host.buildRunExpression(input), sessionId, handshakeBudget);
    record('async-handshake-returned');
    // UI readiness is observed separately from the earlier command-space probe.
    let ui: unknown;
    for (let n = 0; n < 20; n++) {
      ui = await bounded(wc.executeJavaScript('({title:document.title,text:document.body?.innerText?.slice(0,1600),session:window.__EDA_SESSION_ID__})'), 'Editor UI observation');
      record('ui-observed', {attempt: n, title: object(ui) ? ui.title : null});
      if (object(ui) && typeof ui.title === 'string' && ui.title.includes('4.1.128') && typeof ui.text === 'string' && ui.text.includes('新建工程')) break;
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    report.ui = ui;
    if (!object(ui) || ui.session !== sessionId || typeof ui.title !== 'string' || !ui.title.includes('4.1.128') || typeof ui.text !== 'string' || !ui.text.includes('新建工程'))
      throw new Error('Owned editor start page not observed');
    report.final_url = wc.getURL();
    if (new URL(wc.getURL()).origin !== parsed.origin) throw new Error('Editor navigated outside owned origin');
    fs.writeFileSync(path.join(root, 'editor.png'), (await bounded(wc.capturePage(), 'Editor screenshot')).toPNG(), {flag: 'wx'});
    record('start-page-observed');
    report.ui_scope = 'start-page-only';
    return report;
  } catch (error) {
    report.error = error instanceof Error ? {name: error.name, message: error.message} : {message: String(error)};
    throw error;
  } finally {
    ipcMain.removeListener('getSessionId', sessionListener); ipcMain.removeListener('getWinId', windowListener);
    delete host.globalRuntimeProfile.globalWindowsMap[win.id];
    if (host.globalRuntimeProfile.globalActiveWindowId === win.id) host.globalRuntimeProfile.globalActiveWindowId = null;
    if (!win.isDestroyed()) win.destroy();
    report.window_destroyed = win.isDestroyed();
    fs.writeFileSync(path.join(root, 'editor-observation.json'), JSON.stringify(report, null, 2) + '\n', {flag: 'wx'});
    record('window-cleanup-returned');
  }
}
