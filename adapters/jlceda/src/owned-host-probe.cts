/** Experimental startup probe for a separately composed Electron application.
 * No vendor code is patched. Dedicated E5 writer mode only saves/closes a pinned
 * isolated schematic; it does not authorize migration or engineering approval.
 * Importing this module performs no filesystem or Electron operation.
 */
import fs = require('node:fs');
import path = require('node:path');
import os = require('node:os');
import crypto = require('node:crypto');
import asyncHooks = require('node:async_hooks');
import type {OwnedPinSelectionRequest} from './owned-editor-probe.cjs';
import type {OwnedPageRequest} from './owned-page-read.cjs';
import {canonicalOriginalD,parseOriginalReadonlyRequest,validateOriginalReadonlySnapshot,type OriginalReadonlyRequest} from './owned-project-export.cjs';

/** Observe promise creation only; never replace native modules or alter rejection handling. */
export function tracePromiseOrigins() {
  const origins = new WeakMap<object, string>();
  const hook = asyncHooks.createHook({init(_id, type, _trigger, resource) {
    if (type === 'PROMISE' && resource && typeof resource === 'object')
      origins.set(resource, (new Error('Promise creation origin').stack ?? '').slice(0, 8192));
  }});
  hook.enable();
  return {origin: (promise: object) => origins.get(promise), stop: () => hook.disable()};
}

import {invokeOwnedProjectImport, observeOwnedProjectImport, prepareOwnedProjectImport, type PreparedProjectImport} from './owned-project-import.cjs';

export const ENGINE_SHA256 = '65b073139c6deddaf531a0d755f756dc3fe205df4abde7a069fa15ec99aaaa57';
export const PATH_NAMES = [
  'home', 'documents', 'appData', 'userData', 'sessionData', 'temp',
  'desktop', 'downloads', 'music', 'pictures', 'videos', 'recent', 'logs', 'crashDumps',
] as const;

/** The vendor standalone entry registers these schemes; its embed facade does not. */
export function configureOfflineSchemes(app: {isReady(): boolean}, protocol: {
  registerSchemesAsPrivileged(schemes: Array<{scheme: string; privileges: Record<string, boolean>}>): void;
}): void {
  if (app.isReady()) throw new Error('Register offline schemes before Electron ready');
  protocol.registerSchemesAsPrivileged([
    {scheme: 'app', privileges: {supportFetchAPI: true, stream: true, corsEnabled: true, secure: true}},
    {scheme: 'ftp', privileges: {supportFetchAPI: true, stream: true}},
  ]);
}

type ProbeApp = {
  setPath(name: string, value: string): void;
  getPath(name: string): string;
  setAppLogsPath(value: string): void;
  isReady(): boolean;
  whenReady(): Promise<void>;
  quit(): void;
  exit(code: number): void;
  on(event: string, listener: () => void): unknown;
};
export type Host = {
  isActive(): boolean;
  reused: boolean;
  mode: { query(): Promise<unknown> };
  doctor(): Promise<unknown>;
  dispose(): Promise<void>;
  [key: string]: unknown;
};
type Vendor = {
  initDataDirectory(options: {flavor: 'lceda'}): Promise<Record<string, unknown>>;
  initApp(options: {flavor: 'lceda'; mode: 'OFFLINE'}): Promise<Host>;
};
const same = (a: string, b: string): boolean => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

export function assertOwnedRoot(value: string): string {
  if (!value || !path.isAbsolute(value)) throw new Error('Explicit absolute D: probe root required');
  const root = path.resolve(value);
  if (!/^D:\\/i.test(root) || root.length <= 3) throw new Error('Probe root must be a scoped directory on D:');
  if (!fs.statSync(root).isDirectory() || !same(fs.realpathSync(root), root))
    throw new Error('Probe root must be an existing canonical directory');
  return root;
}

export function assertContained(root: string, value: unknown): string {
  if (typeof value !== 'string' || !path.isAbsolute(value)) throw new Error('Absolute output path required');
  const resolved = path.resolve(value);
  const relative = path.relative(root, resolved);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative))
    throw new Error('Output escapes owned probe root');
  let existing = resolved;
  while (!fs.existsSync(existing)) existing = path.dirname(existing);
  if (!same(fs.realpathSync(existing), existing)) throw new Error('Output ancestor redirects through a link');
  return resolved;
}

export function configurePaths(app: ProbeApp, root: string): Record<string, string> {
  if (app.isReady()) throw new Error('Set paths before Electron ready and vendor initialization');
  const expected = Object.fromEntries(PATH_NAMES.map(name => [name, assertContained(root, path.join(root, name))]));
  // Preflight every directory before making any app path mutation.
  for (const value of Object.values(expected)) {
    if (!fs.statSync(value).isDirectory()) throw new Error('Precreate every owned path directory');
  }
  for (const name of PATH_NAMES) {
    const target = expected[name]!;
    app.setPath(name, target);
    if (!same(app.getPath(name), target)) throw new Error('Electron path override mismatch: ' + name);
  }
  app.setAppLogsPath(expected.logs!);
  return expected;
}

/** Validate Node's effective home/temp against every controlled Windows environment alias. */
export function verifyOwnedOsPaths(root: string, homeValue: string, tempValue: string, env: NodeJS.ProcessEnv): {home: string; temp: string} {
  const home = assertContained(root, homeValue);
  const userProfile = assertContained(root, env.USERPROFILE);
  const homeEnv = assertContained(root, env.HOME);
  if (!same(home, userProfile) || !same(home, homeEnv)) throw new Error('OS home directory must match owned HOME and USERPROFILE');
  const temp = assertContained(root, tempValue);
  for (const alias of ['TEMP', 'TMP', 'TMPDIR']) {
    const value = assertContained(root, env[alias]);
    if (!same(value, path.join(root, 'temp'))) throw new Error('OS temporary environment must match owned ' + alias);
  }
  if (!same(temp, path.join(root, 'temp'))) throw new Error('OS temporary directory must match owned temp');
  return {home, temp};
}

/** Read and verify all configured Electron paths after app readiness. */
export function readElectronPathState(app: Pick<ProbeApp, 'getPath'>, root: string, expected: Record<string, string>): Record<string, string> {
  const observed: Record<string, string> = {};
  for (const name of PATH_NAMES) {
    const value = assertContained(root, app.getPath(name));
    if (!expected[name] || !same(value, expected[name])) throw new Error('Electron path readback mismatch: ' + name);
    observed[name] = value;
  }
  return observed;
}

export async function collectPathsOnlyObservation(input: {
  app: ProbeApp;
  root: string;
  env: NodeJS.ProcessEnv;
  home: string;
  temp: string;
  versions: NodeJS.ProcessVersions;
}): Promise<Record<string, unknown>> {
  const expected = configurePaths(input.app, input.root);
  const osPaths = verifyOwnedOsPaths(input.root, input.home, input.temp, input.env);
  await input.app.whenReady();
  return {
    paths: expected,
    global_home: osPaths.home,
    os_temp_dir: osPaths.temp,
    path_environment: Object.fromEntries(['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'TMPDIR'].map(key => [key, input.env[key]])),
    versions: {...input.versions},
    electron_paths: readElectronPathState(input.app, input.root, expected),
    vendor_engine_loaded: false,
    data_directory_initialized: false,
    host_started: false,
    project_opened: false,
    daemon_used: false,
    path_probe_scope: 'configured-process-and-electron-paths-only',
  };
}

export function checkConfigPaths(root: string, config: Record<string, unknown>): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  for (const key of ['APP_PROJECT_DIR', 'LIB_DIR', 'ONLINE_BACKUP_DIR', 'TMP_BACKUP_DIR', 'exportFilePath']) {
    if (config[key] === undefined) continue;
    const values = Array.isArray(config[key]) ? config[key] : [config[key]];
    if (values.length === 0) throw new Error('Empty configured output list: ' + key);
    for (const value of values) assertContained(root, value);
    output[key] = config[key];
  }
  return output;
}

export function configureOwnedTraceLog(root: string, configPath: string, requested: string | undefined): boolean {
  if (requested === undefined) return false;
  if (requested !== 'trace') throw new Error('Only explicit trace diagnostics are supported');
  const ownedRoot = assertOwnedRoot(root);
  const canonicalConfig = assertContained(ownedRoot, configPath);
  if (!fs.existsSync(canonicalConfig) || !same(fs.realpathSync(canonicalConfig), canonicalConfig) || fs.statSync(canonicalConfig).size > 1048576)
    throw new Error('Canonical bounded owned config required');
  const config = JSON.parse(fs.readFileSync(canonicalConfig, 'utf8')) as Record<string, unknown>;
  config.logEnable = true;
  config.logLevel = 'trace';
  fs.writeFileSync(canonicalConfig, JSON.stringify(config, null, 2) + '\n');
  return true;
}
/** Distinct from the page-export identity, which activates the ENET receipt path. */
export function validatePinSupervisorRunId(isPinSelection: boolean, value: string | undefined) {
  const valid = typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(value);
  if (isPinSelection ? !valid : value !== undefined)
    throw Error('PCB pin supervisor run ID is required only in dedicated pin mode');
  return value;
}

export interface OwnedE5WriterRequest {
  readonly schema_version: 1;
  readonly kind: 'owned-e5-writer-request';
  readonly operation: 'save-close-schematic';
  readonly run_id: string;
  readonly project_uuid: string;
  readonly board_uuid: string;
  readonly page_uuid: string;
  readonly inventory_sha256: string;
}
type E5WriterIdentity = Pick<OwnedE5WriterRequest, 'run_id' | 'project_uuid' | 'board_uuid' | 'page_uuid' | 'inventory_sha256'>;
const E5_WRITER_KEYS = ['schema_version', 'kind', 'operation', 'run_id', 'project_uuid', 'board_uuid', 'page_uuid', 'inventory_sha256'] as const;

/** Fixed, scalar-only launch input. A frozen copy is never an authority receipt. */
export function validateOwnedE5WriterRequest(value: unknown, expected: E5WriterIdentity): Readonly<OwnedE5WriterRequest> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('E5 writer request object required');
  const row = value as Record<string, unknown>;
  const keys = Object.keys(row);
  if (keys.length !== E5_WRITER_KEYS.length || E5_WRITER_KEYS.some(key => !Object.hasOwn(row, key)) ||
      keys.some(key => !(E5_WRITER_KEYS as readonly string[]).includes(key)) ||
      Object.values(row).some(item => typeof item === 'string' && /[\u0000-\u001f\u007f]/u.test(item)) ||
      row.schema_version !== 1 || row.kind !== 'owned-e5-writer-request' || row.operation !== 'save-close-schematic' ||
      typeof row.run_id !== 'string' || !/^[a-z0-9](?:[a-z0-9-]{0,126}[a-z0-9])?$/u.test(row.run_id) ||
      ![row.project_uuid, row.inventory_sha256].every(id => typeof id === 'string' && /^[a-f0-9]{64}$/u.test(id)) ||
      ![row.board_uuid, row.page_uuid].every(id => typeof id === 'string' && /^[a-f0-9]{16,64}$/u.test(id)))
    throw Error('Invalid fixed E5 writer request');
  for (const key of ['run_id', 'project_uuid', 'board_uuid', 'page_uuid', 'inventory_sha256'] as const)
    if (row[key] !== expected?.[key]) throw Error('E5 writer launch identity mismatch: ' + key);
  return Object.freeze(Object.fromEntries(E5_WRITER_KEYS.map(key => [key, row[key]]))) as unknown as Readonly<OwnedE5WriterRequest>;
}

export function validateE5WriterMode(mode: string, requestPath: string | undefined, requestSha: string | undefined, legacyFlag: string | undefined): boolean {
  if (mode !== 'e5-writer') {
    if (requestPath !== undefined || requestSha !== undefined) throw Error('E5 writer request is permitted only in dedicated writer mode');
    return false;
  }
  if (!requestPath || !requestSha || !/^[a-f0-9]{64}$/u.test(requestSha) || legacyFlag !== undefined)
    throw Error('Dedicated E5 writer requires a pinned request and no legacy save-close switch');
  return true;
}

export async function readOwnedE5WriterRequest(root: string, file: string, expectedSha: string, expected: E5WriterIdentity) {
  const requestPath = assertContained(root, file);
  // Requests are launch inputs, not part of the project whose bytes save may change.
  const inputRelative = path.relative(path.join(root, 'input'), requestPath);
  if (inputRelative === '' || (!inputRelative.startsWith('..' + path.sep) && inputRelative !== '..' && !path.isAbsolute(inputRelative)))
    throw Error('E5 writer request must be outside project input');
  const stat = fs.lstatSync(requestPath);
  if (!same(fs.realpathSync(requestPath), requestPath) || stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1 || stat.size < 1 || stat.size > 8192)
    throw Error('Canonical bounded E5 writer request file required');
  const raw = fs.readFileSync(requestPath);
  const sha256 = crypto.createHash('sha256').update(raw).digest('hex');
  if (!/^[a-f0-9]{64}$/u.test(expectedSha) || sha256 !== expectedSha || raw.length > 8192)
    throw Error('E5 writer request digest mismatch');
  const text = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(raw);
  if (text.charCodeAt(0) === 0xfeff) throw Error('E5 writer request BOM unsupported');
  const {parseStrictJson} = await import('./probe.js');
  return Object.freeze({request: validateOwnedE5WriterRequest(parseStrictJson(text), expected), sha256, bytes: raw.length});
}

export function observeE5ProjectFileChanges(before: Map<string, Buffer>, after: Map<string, Buffer>) {
  const added = [...after.keys()].filter(name => !before.has(name)).sort();
  const removed = [...before.keys()].filter(name => !after.has(name)).sort();
  const changed = [...before].filter(([name, bytes]) => after.has(name) && !after.get(name)!.equals(bytes)).map(([name]) => name).sort();
  return {added, removed, changed, unchanged: added.length === 0 && removed.length === 0 && changed.length === 0};
}

export function observeOwnedProjectFiles(before: Map<string, Buffer>, after: Map<string, Buffer>, mode: string) {
  const changes = observeE5ProjectFileChanges(before, after);
  const describe = (files: Map<string, Buffer>) => [...files].map(([name, bytes]) =>
    ({path: name, bytes: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex')}));
  const observation = {project_files: {before: describe(before), after: describe(after)}, project_bytes_unchanged: changes.unchanged,
    ...(mode === 'e5-writer' ? {e5_writer_file_changes: changes} : {})};
  return {observation, read_only_violation: mode !== 'module-assembly' && mode !== 'e5-writer' && !changes.unchanged};
}

export async function inspectHost(root: string, host: Host, extra?: () => Promise<unknown>, progress: (step: string) => void = () => {}, observation: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  observation.active_before = host.isActive(); observation.reused = host.reused;
  let primary: unknown;
  try {
    if (observation.active_before !== true || host.reused !== false) throw new Error('Expected a fresh active host');
    const paths: Record<string, string> = {};
    for (const key of ['APP_BASE_DIR', 'APP_PROJECT_DIR', 'APP_LIB_DIR', 'APP_EXAMPLE_PROJECT_DIR', 'APP_CONFIG', 'APP_WEB_DB', 'APP_LOGS_DIR'])
      paths[key] = assertContained(root, host[key]);
    observation.paths = paths;
    progress('mode-query-started');
    observation.mode = await host.mode.query();
    progress('mode-query-returned');
    if (!observation.mode || typeof observation.mode !== 'object' ||
        (observation.mode as Record<string, unknown>).mode !== 'OFFLINE')
      throw new Error('Requested OFFLINE mode was not observed');
    progress('doctor-started');
    observation.doctor = await host.doctor();
    progress('doctor-returned');
    if (extra) {
      progress('editor-started');
      observation.editor = await extra();
      progress('editor-returned');
    }
  } catch (error) {
    primary = error;
    observation.operation_error = error instanceof Error ? error.message : String(error);
    throw error;
  } finally {
    progress('dispose-started');
    try {
      await host.dispose();
      progress('dispose-returned');
      observation.active_after_dispose = host.isActive();
      if (observation.active_after_dispose !== false) throw new Error('Host remained active after dispose');
    } catch (error) {
      observation.dispose_error = error instanceof Error ? error.message : String(error);
      if (primary !== undefined) throw new AggregateError([primary, error], 'Host operation and disposal failed; see partial observation');
      throw error;
    }
  }
  return observation;
}

export async function runOwnedHostProbe(): Promise<void> {
  // Caller must precreate paths and set Chromium startup switches before launch.
  const root = assertOwnedRoot(process.env.EDA_OWNED_PROBE_ROOT ?? '');
  const engine = process.env.EDA_OWNED_ENGINE;
  if (!engine || !path.isAbsolute(engine) || !/^D:\\/i.test(path.resolve(engine)))
    throw new Error('Explicit D: engine module required');
  if (!same(fs.realpathSync(engine), engine) || crypto.createHash('sha256').update(fs.readFileSync(engine)).digest('hex') !== ENGINE_SHA256)
    throw new Error('Engine identity mismatch');
  const mode = process.env.EDA_OWNED_PROBE_MODE ?? 'init-only';
  const paired=mode==='instance-pins-readonly'?'pins':mode==='netlist-file-readonly'?'file':mode==='paired-netlists-readonly';
  const padRead=!!paired||mode==='pcb-pad-nets-readonly';
  if (!padRead && !['paths-only', 'init-only', 'host-offline', 'editor-readonly', 'e5-tab-readonly', 'e5-writer', 'page-readonly', 'pcb-pin-selection', 'module-assembly', 'library-export', 'project-export', 'project-import-offline','original-source-readonly-v1'].includes(mode)) throw new Error('Unsupported probe mode');
  const padPcbUuid=process.env.EDA_OWNED_PAD_PCB_UUID;
  if(padRead){
    const allowed=new Set(['EDA_OWNED_PROBE_ROOT','EDA_OWNED_PROBE_MODE','EDA_OWNED_ENGINE','EDA_OWNED_PROBE_MODULE',
      'EDA_OWNED_PROJECT_MANIFEST','EDA_OWNED_PROJECT_UUID','EDA_OWNED_BOARD_UUID','EDA_OWNED_PAGE_UUID',
      'EDA_OWNED_PAD_PCB_UUID','EDA_OWNED_SUPERVISOR_RUN_ID','EDA_OWNED_SOURCE_INVENTORY_SHA256']);
    if(!padPcbUuid || !/^[a-f0-9]{16,64}$/u.test(padPcbUuid) || !process.env.EDA_OWNED_SUPERVISOR_RUN_ID ||
        Object.keys(process.env).some(k=>/^EDA_OWNED_/i.test(k)&&!allowed.has(k))) throw Error('Dedicated scoped PCB read required');
  }else if(padPcbUuid!==undefined) throw Error('PCB readback only permitted in dedicated mode');
  let originalRequest:Readonly<OriginalReadonlyRequest>|undefined;
  if(mode==='original-source-readonly-v1'){
    const allowed=new Set(['EDA_OWNED_PROBE_ROOT','EDA_OWNED_PROBE_MODE','EDA_OWNED_ENGINE','EDA_OWNED_PROBE_MODULE','EDA_OWNED_ORIGINAL_REQUEST','EDA_OWNED_ORIGINAL_REQUEST_SHA256']);
    if(Object.keys(process.env).some(k=>/^EDA_OWNED_/i.test(k)&&!allowed.has(k)))throw Error('Original source forbids combined modes/environment overrides');
    const file=canonicalOriginalD(assertContained(root,process.env.EDA_OWNED_ORIGINAL_REQUEST),'file'),stat=fs.statSync(file),expected=process.env.EDA_OWNED_ORIGINAL_REQUEST_SHA256;
    if(stat.size<2||stat.size>262144||!expected||!/^[a-f0-9]{64}(?![\s\S])/u.test(expected))throw Error('Pinned original source request required');
    const raw=fs.readFileSync(file);if(raw.length!==stat.size||crypto.createHash('sha256').update(raw).digest('hex')!==expected)throw Error('Original request external SHA mismatch');
    originalRequest=parseOriginalReadonlyRequest(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(raw));canonicalOriginalD(originalRequest.project_path,'file');
  }else if(process.env.EDA_OWNED_ORIGINAL_REQUEST!==undefined||process.env.EDA_OWNED_ORIGINAL_REQUEST_SHA256!==undefined)throw Error('Original request allowed only in dedicated mode');
  const writerRequestPath = process.env.EDA_OWNED_E5_WRITER_REQUEST;
  const writerRequestSha = process.env.EDA_OWNED_E5_WRITER_REQUEST_SHA256;
  const isE5Writer = validateE5WriterMode(mode, writerRequestPath, writerRequestSha, process.env.EDA_OWNED_E5_SAVE_CLOSE);
  const isPinSelection = mode === 'pcb-pin-selection';
  const pinRequestPath = process.env.EDA_OWNED_PIN_SELECTION_REQUEST;
  if (isPinSelection !== (pinRequestPath !== undefined)) throw Error('Dedicated PCB pin selection request required only in pin mode');
  const isProjectImport = mode === 'project-import-offline';
  const board_uuid=process.env.EDA_OWNED_BOARD_UUID, inventory_sha256=process.env.EDA_OWNED_SOURCE_INVENTORY_SHA256;
  if ((board_uuid!==undefined||inventory_sha256!==undefined) &&
      ((!padRead&&mode!=='page-readonly'&&mode!=='e5-tab-readonly'&&!isE5Writer&&mode!=='project-export'&&!isPinSelection)||!board_uuid||!inventory_sha256||! /^[a-f0-9]{16,64}$/.test(board_uuid)||! /^[a-f0-9]{64}$/.test(inventory_sha256)))
    throw new Error('Scoped inventory and board are permitted together only in page-readonly, project-export or pcb-pin-selection');
  const supervisorRunId = process.env.EDA_OWNED_SUPERVISOR_RUN_ID;
  if (supervisorRunId !== undefined && ((!padRead && mode !== 'page-readonly' && mode !== 'e5-tab-readonly' && !isE5Writer && mode !== 'project-export') || !board_uuid || !inventory_sha256 || !/^[a-z0-9-]{1,128}$/.test(supervisorRunId)))
    throw Error('Supervisor identity requires a bounded, pinned scoped page read');
  const saveClose = process.env.EDA_OWNED_E5_SAVE_CLOSE;
  if (saveClose !== undefined && (saveClose !== '1' || mode !== 'e5-tab-readonly' || !supervisorRunId))
    throw Error('E5 save-close requires the isolated scoped supervisor');
  if (isE5Writer && (!supervisorRunId || !board_uuid || !inventory_sha256 ||
      ['EDA_OWNED_ASSEMBLY_REQUEST','EDA_OWNED_LIBRARY_REQUEST','EDA_OWNED_PROJECT_REQUEST','EDA_OWNED_IMPORT_SHA256',
        'EDA_OWNED_SCOPED_READ_CONTRACT','EDA_OWNED_SCOPE_CONTROL_BOARD_UUID','EDA_OWNED_SCOPE_CONTROL_PAGE_UUID',
        'EDA_OWNED_PROJECT_TREE_CONTROL','EDA_OWNED_DIAGNOSTIC_PCB_PATH','EDA_OWNED_DIAGNOSTIC_PCB_SHA256']
        .some(key => process.env[key] !== undefined)))
    throw Error('E5 writer requires a dedicated pinned scoped supervisor');
  const executeSaveClose = isE5Writer || saveClose === '1';
  let e5WriterRequest: Awaited<ReturnType<typeof readOwnedE5WriterRequest>> | undefined;
  const pinSupervisorRunId = validatePinSupervisorRunId(isPinSelection, process.env.EDA_OWNED_PIN_SUPERVISOR_RUN_ID);
  const ownedHostSessionId = supervisorRunId === undefined ? undefined : crypto.randomUUID();
  const multiunitContract=process.env.EDA_OWNED_SCOPED_READ_CONTRACT;
  if(multiunitContract!==undefined && (multiunitContract!=='scoped-multiunit-page-read-v1'||mode!=='page-readonly'||!board_uuid||!inventory_sha256))
    throw Error('Multiunit contract requires the isolated scoped page read and pinned inventory');
  const secondBoard = process.env.EDA_OWNED_SCOPE_CONTROL_BOARD_UUID;
  const secondPage = process.env.EDA_OWNED_SCOPE_CONTROL_PAGE_UUID;
  const scopeControl = secondBoard !== undefined || secondPage !== undefined;
  const explicitId = (v: string | undefined): v is string => typeof v === 'string' && v.length >= 16 && v.length <= 64 && !/[^a-f0-9]/.test(v);
  if (scopeControl && (!explicitId(secondBoard) || !explicitId(secondPage) || mode !== 'page-readonly' ||
      !supervisorRunId || !board_uuid || !inventory_sha256 || secondPage === process.env.EDA_OWNED_PAGE_UUID ||
      [multiunitContract, process.env.EDA_OWNED_ASSEMBLY_REQUEST, process.env.EDA_OWNED_LIBRARY_REQUEST,
        process.env.EDA_OWNED_PROJECT_REQUEST, process.env.EDA_OWNED_IMPORT_SHA256].some(v => v !== undefined)))
    throw Error('ENET context control requires two distinct pinned pages in a dedicated read-only supervisor run');
  const pairedTreeControl = process.env.EDA_OWNED_PROJECT_TREE_CONTROL;
  if (pairedTreeControl !== undefined && (pairedTreeControl !== '1' || !scopeControl))
    throw Error('Project tree control requires explicit 1 and two distinct pinned pages in a read-only supervisor run');
  const diagnosticPcbPath=process.env.EDA_OWNED_DIAGNOSTIC_PCB_PATH;
  const diagnosticPcbSha=process.env.EDA_OWNED_DIAGNOSTIC_PCB_SHA256;
  const diagnosticPcb=diagnosticPcbPath===undefined&&diagnosticPcbSha===undefined ? undefined :
    {path:diagnosticPcbPath??'',sha256:diagnosticPcbSha??''};
  if(diagnosticPcb&&(!scopeControl||secondBoard!==board_uuid||!diagnosticPcb.path||!/^[0-9a-f]{64}$/.test(diagnosticPcb.sha256)))
    throw Error('Diagnostic PCB requires a separate same-board ENET context control with pinned PCB identity');
  if (isProjectImport && [process.env.EDA_OWNED_PROJECT_MANIFEST, process.env.EDA_OWNED_PROJECT_UUID, process.env.EDA_OWNED_PAGE_UUID].some(v => v !== undefined))
    throw Error('Archive import cannot target an existing project or page');
  let preparedImport: PreparedProjectImport | undefined;
  let importInvocation: Awaited<ReturnType<typeof invokeOwnedProjectImport>> | undefined;
  let assemblyRequest: unknown;
  let libraryRequest: unknown;
  let projectExportRequest: unknown;
  let pinSelection: OwnedPinSelectionRequest & {manifest:string} | undefined;
  let page: (OwnedPageRequest & {manifest:string}) | undefined;
  let scopeControlPages: readonly OwnedPageRequest[] | undefined;
  let beforeFiles: Map<string, Buffer> | undefined;
  let projectInventory: typeof import('./project-inventory.js') | undefined;
  if(originalRequest)page={manifest:originalRequest.project_path,project_uuid:originalRequest.project_uuid,page_uuid:originalRequest.page_uuid,board_uuid:originalRequest.board_uuid};
  if (padRead || mode === 'e5-tab-readonly' || isE5Writer || mode === 'page-readonly' || mode === 'module-assembly' || mode === 'library-export' || mode === 'project-export') {
    const manifest = assertContained(root, process.env.EDA_OWNED_PROJECT_MANIFEST);
    const inputRoot = assertContained(root, path.join(root, 'input'));
    assertContained(inputRoot, manifest);
    if (!same(fs.realpathSync(manifest), manifest) || path.extname(manifest) !== '.eprj3') throw new Error('Canonical owned .eprj3 required');
    const project_uuid = process.env.EDA_OWNED_PROJECT_UUID ?? '', page_uuid = process.env.EDA_OWNED_PAGE_UUID ?? '';
    if ([project_uuid, page_uuid].some(id => id.length < 16 || id.length > 64 || /[^a-f0-9]/.test(id))) throw new Error('Explicit project/page identity required');
    page = {manifest, project_uuid, page_uuid,...(board_uuid===undefined?{}:{board_uuid})};
    if (mode === 'e5-tab-readonly' && project_uuid !== crypto.createHash('sha256').update(path.dirname(manifest),'utf8').digest('hex'))
      throw Error('E5 tab census directory projectId mismatch');
    if(board_uuid!==undefined&&project_uuid!==crypto.createHash('sha256').update(path.dirname(manifest),'utf8').digest('hex'))
      throw new Error('Scoped reader directory projectId mismatch');
    if (isE5Writer) e5WriterRequest = await readOwnedE5WriterRequest(root, writerRequestPath!, writerRequestSha!,
      {run_id: supervisorRunId!, project_uuid, board_uuid: board_uuid!, page_uuid, inventory_sha256: inventory_sha256!});
    if (mode === 'library-export') {
      const requestPath = assertContained(root, process.env.EDA_OWNED_LIBRARY_REQUEST);
      if (!same(fs.realpathSync(requestPath), requestPath) || fs.statSync(requestPath).size > 1048576) throw Error('Canonical bounded library JSON required');
      const {validateLibraryExportRequest} = require('./owned-library-export.cjs') as typeof import('./owned-library-export.cjs');
      libraryRequest = validateLibraryExportRequest(JSON.parse(fs.readFileSync(requestPath, 'utf8').replace(/^\uFEFF/, '')), page);
      if (project_uuid !== crypto.createHash('sha256').update(path.dirname(manifest), 'utf8').digest('hex')) throw Error('Owned export directory projectId mismatch');
    }
    if (mode === 'project-export') {
      const requestPath = assertContained(root, process.env.EDA_OWNED_PROJECT_REQUEST);
      if (!same(fs.realpathSync(requestPath), requestPath) || fs.statSync(requestPath).size > 1048576) throw Error('Canonical bounded project export JSON required');
      const {validateProjectExportRequest} = require('./owned-project-export.cjs') as typeof import('./owned-project-export.cjs');
      projectExportRequest = validateProjectExportRequest(JSON.parse(fs.readFileSync(requestPath, 'utf8').replace(/^\uFEFF/, '')), page);
      if (supervisorRunId !== undefined && (projectExportRequest as {archiveOnly?: boolean}).archiveOnly !== true)
        throw Error('Scoped project export requires an archive-only request');
      if (project_uuid !== crypto.createHash('sha256').update(path.dirname(manifest), 'utf8').digest('hex')) throw Error('Owned project export directory projectId mismatch');
    }
    if (mode === 'module-assembly') {
      const requestPath = assertContained(root, process.env.EDA_OWNED_ASSEMBLY_REQUEST);
      if (!same(fs.realpathSync(requestPath), requestPath) || fs.statSync(requestPath).size > 1048576) throw Error('Canonical bounded assembly JSON required');
      const {validateAssemblyRequest} = await import('./owned-assembly-command.js');
      assemblyRequest = validateAssemblyRequest(JSON.parse(fs.readFileSync(requestPath, 'utf8').replace(/^\uFEFF/, '')), page);
      const computed = crypto.createHash('sha256').update(path.dirname(manifest), 'utf8').digest('hex');
      if (project_uuid !== computed) throw Error('Owned assembly directory projectId mismatch');
    }
  }
  if (isPinSelection) {
    if (!board_uuid || !inventory_sha256 || [process.env.EDA_OWNED_PAGE_UUID, process.env.EDA_OWNED_LIBRARY_REQUEST,
      process.env.EDA_OWNED_PROJECT_REQUEST, process.env.EDA_OWNED_ASSEMBLY_REQUEST, process.env.EDA_OWNED_IMPORT_SHA256].some(v => v !== undefined))
      throw Error('PCB pin selection requires pinned board and inventory and cannot combine with other actions');
    const manifest = assertContained(assertContained(root, path.join(root, 'input')), process.env.EDA_OWNED_PROJECT_MANIFEST);
    if (!same(fs.realpathSync(manifest), manifest) || path.extname(manifest) !== '.eprj3') throw Error('Canonical owned .eprj3 required');
    const requestPath = assertContained(root, pinRequestPath);
    const stat = fs.statSync(requestPath);
    if (!same(fs.realpathSync(requestPath), requestPath) || !stat.isFile() || stat.size > 32768) throw Error('Canonical bounded PCB pin JSON required');
    const {validateOwnedPinSelectionRequest} = require('./owned-editor-probe.cjs') as typeof import('./owned-editor-probe.cjs');
    const request = validateOwnedPinSelectionRequest(JSON.parse(fs.readFileSync(requestPath, 'utf8').replace(/^\uFEFF/, '')));
    const computed = crypto.createHash('sha256').update(path.dirname(manifest), 'utf8').digest('hex');
    if (request.project_uuid !== computed || process.env.EDA_OWNED_PROJECT_UUID !== computed) throw Error('Owned PCB pin selection directory projectId mismatch');
    pinSelection = {...request, manifest};
  }
  const reportPath = path.join(root, 'probe-result.json');
  if (fs.existsSync(reportPath) || fs.existsSync(path.join(root, 'documents', 'LCEDA-Pro')))
    throw new Error('Probe requires a fresh output and business data directory; no overwrite');
  const journal = path.join(root, 'host-progress.jsonl');
  fs.writeFileSync(journal, '', {flag: 'wx'});
  const progress = (step: string): void => {
    fs.appendFileSync(journal, JSON.stringify({at: new Date().toISOString(), step}) + '\n');
  };
  const {app, protocol} = require('electron') as {app: ProbeApp; protocol: Parameters<typeof configureOfflineSchemes>[1]};
  const report: Record<string, unknown> = {
    schema_version: 1, kind: 'owned-host-startup-probe', pid: process.pid,
    started_at: new Date().toISOString(), global_home: os.homedir(), versions: process.versions,
    mode, engine_sha256: ENGINE_SHA256, design_write: mode === 'module-assembly' || isProjectImport || executeSaveClose ? 'unknown' : 'not-run',
    process_exit: 'external-observation-required', status: 'starting', host_started: false,
  };
  if(originalRequest)report.original_source_request={request:originalRequest,sha256:process.env.EDA_OWNED_ORIGINAL_REQUEST_SHA256};
  if (e5WriterRequest) report.e5_writer_request = e5WriterRequest;
  if (pinSupervisorRunId !== undefined) report.pin_supervisor_run_id = pinSupervisorRunId;
  // An owned editor window may be destroyed before asynchronous backend cleanup.
  // Keep this application alive until the supervisor's explicit quit below.
  if (mode === 'editor-readonly' || page || pinSelection || isProjectImport) app.on('window-all-closed', () => {report.window_all_closed_observed = true;});
  let done = false;
  const promiseOrigins = mode === 'library-export' || mode === 'project-export' ? tracePromiseOrigins() : undefined;
  const finish = (code: number, error?: unknown): void => {
    if (done) return;
    done = true;
    promiseOrigins?.stop();
    report.status = code === 0 ? 'probe-operations-returned' : 'failed';
    report.finished_at = new Date().toISOString();
    if (error) report.error = error instanceof Error ? {name: error.name, message: error.message,
      stack: error.stack?.slice(0, 8192), code: typeof (error as any).code === 'string' ? (error as any).code.slice(0, 256) : undefined} : {message: String(error)};
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', {flag: 'wx'});
    // Experimental drain interval after awaited cleanup, not proof of native teardown.
    // The supervisor must separately record actual process exit and residual children.
    app.whenReady().then(() => setTimeout(() => code === 0 ? app.quit() : app.exit(code), 1000));
  };
  process.once('uncaughtException', error => finish(92, error));
  process.once('unhandledRejection', (error, promise) => {
    report.rejected_promise_origin = promiseOrigins?.origin(promise);
    finish(93, error);
  });
  const deadline = setTimeout(() => finish(94, new Error('Probe deadline exceeded; no automatic retry')), originalRequest ? 150000 : isProjectImport ? 125000 : mode === 'module-assembly' ? 100000 : 60000);
  deadline.unref();
  try {
    if (mode === 'paths-only') {
      // This branch intentionally ends before protocol/vendor/project/daemon initialization.
      Object.assign(report, await collectPathsOnlyObservation({app, root, env: process.env,
        home: os.homedir(), temp: os.tmpdir(), versions: process.versions}));
      report.paths = report.paths;
      progress('paths-only-readback-complete');
      finish(0);
      return;
    }
    report.paths = configurePaths(app, root);
    const osPaths = verifyOwnedOsPaths(root, os.homedir(), os.tmpdir(), process.env);
    report.global_home = osPaths.home;
    report.os_temp_dir = osPaths.temp;
    configureOfflineSchemes(app, protocol);
    progress('offline-schemes-registered');
    if (page) {
      projectInventory = await import('./project-inventory.js');
      const projectRoot=path.dirname(page.manifest);
      beforeFiles = diagnosticPcb ? await projectInventory.diagnosticPcbInventory(projectRoot,diagnosticPcb)
        : await projectInventory.inventory(projectRoot);
      if(originalRequest){
        for(const name of beforeFiles.keys())canonicalOriginalD(path.join(projectRoot,...name.split('/')),'file');
        const preflight=await validateOriginalReadonlySnapshot(originalRequest,beforeFiles);report.original_source_preflight=preflight;
        page.board_title=preflight.selected.board_title;page.schematic_uuid=preflight.selected.schematic_uuid;
      }else if(page.board_uuid!==undefined&&inventory_sha256!==undefined) {
        const {observeScopedPagePreflight,observeScopedEnetContextDiagnostic}=await import('./scoped-page-preflight.js');
        const diagnostic=diagnosticPcb ? observeScopedEnetContextDiagnostic(path.basename(page.manifest),beforeFiles,
          {board_uuid:page.board_uuid,page_uuid:page.page_uuid,second_page_uuid:secondPage!,inventory_sha256,pcb:diagnosticPcb}) : undefined;
        const preflight=diagnostic?.first??observeScopedPagePreflight(path.basename(page.manifest),beforeFiles,
          {board_uuid:page.board_uuid,page_uuid:page.page_uuid,inventory_sha256,...(multiunitContract ? {multiunit:true} : {})});
        report.scoped_page_preflight=preflight;
        if(preflight.source_identity)page.source_identity=preflight.source_identity;
        page.board_title=preflight.selected.board_title;
        page.schematic_uuid=preflight.selected.schematic_uuid;
        progress('scoped-page-source-preflight-returned');
        if(padRead){
          const {observeProjectReadOnly}=await import('./source-project.js');
          const matches=observeProjectReadOnly(path.basename(page.manifest),beforeFiles).bindings.filter(b=>b.doc_type==='PCB'&&b.uuid===padPcbUuid);
          if(matches.length!==1 || matches[0]!.board!==board_uuid) throw Error('PCB readback board mismatch');
          report.pad_pcb_preflight={pcb_uuid:padPcbUuid,path:matches[0]!.path,sha256:matches[0]!.observation.source.sha256};
        }
        if (scopeControl) {
          const second = diagnostic?.second??observeScopedPagePreflight(path.basename(page.manifest), beforeFiles,
            {board_uuid:secondBoard!, page_uuid:secondPage!, inventory_sha256});
          report.scoped_context_second_preflight = second;
          scopeControlPages = [
            {project_uuid:page.project_uuid, board_uuid:page.board_uuid, schematic_uuid:page.schematic_uuid, board_title:page.board_title, page_uuid:page.page_uuid},
            {project_uuid:page.project_uuid, board_uuid:second.selected.board_uuid, schematic_uuid:second.selected.schematic_uuid,
              board_title:second.selected.board_title, page_uuid:second.selected.page_uuid},
          ];
          progress('scoped-context-second-preflight-returned');
        }
      } else {
        const {observeProject}=await import('./source-project.js');
        observeProject(path.basename(page.manifest),beforeFiles);
      }
    }
    if (pinSelection) {
      projectInventory = await import('./project-inventory.js');
      beforeFiles = await projectInventory.inventory(path.dirname(pinSelection.manifest));
      const {observeProjectReadOnly} = await import('./source-project.js');
      const source = observeProjectReadOnly(path.basename(pinSelection.manifest), beforeFiles);
      const digest = crypto.createHash('sha256').update(JSON.stringify(source.inventory), 'utf8').digest('hex');
      const matches = source.bindings.filter(b => b.doc_type === 'PCB' && b.uuid === pinSelection!.board_uuid);
      const boardTitle = (source.manifest.profile as any)?.boards?.[board_uuid!]?.title;
      if (digest !== inventory_sha256 || matches.length !== 1 || matches[0]!.board !== board_uuid ||
          typeof boardTitle !== 'string' || !boardTitle.trim() || boardTitle.length > 512 || /[\x00-\x1f\x7f]/u.test(boardTitle))
        throw Error('PCB does not match the pinned source inventory and board membership');
      pinSelection.board_title = boardTitle;
      report.scoped_pcb_pin_preflight = {inventory_sha256: digest, inventory: source.inventory,
        selected: {manifest_board_uuid: board_uuid, pcb_uuid: pinSelection.board_uuid, board_title: boardTitle,
          path: matches[0]!.path, sha256: matches[0]!.observation.source.sha256}};
      progress('scoped-pcb-pin-source-preflight-returned');
    }
    if (isProjectImport) {
      preparedImport = prepareOwnedProjectImport(root, process.env.EDA_OWNED_IMPORT_SHA256);
      report.project_import_preflight = {source_sha256: preparedImport.sourceSha, source_bytes: preparedImport.bytes,
        archive: preparedImport.archive, output: preparedImport.output, policy: 'offline-local-path-eprj3'};
      progress('offline-project-import-preflight-returned');
    }
    const vendor = require(engine) as Vendor;
    if (typeof vendor.initDataDirectory !== 'function' || typeof vendor.initApp !== 'function') throw new Error('Vendor facade missing');
    progress('data-initialization-started');
    const result = await vendor.initDataDirectory({flavor: 'lceda'});
    progress('data-initialization-returned');
    for (const key of ['directory', 'configPath', 'webDbPath']) assertContained(path.join(root, 'documents'), result[key]);
    const configPath = assertContained(root, result.configPath);
    const dbPath = assertContained(root, result.webDbPath);
    report.data_initialization = result;
    report.outputs = {config_bytes: fs.statSync(configPath).size, web_db_bytes: fs.statSync(dbPath).size};
    report.config_paths = checkConfigPaths(root, JSON.parse(fs.readFileSync(configPath, 'utf8')) as Record<string, unknown>);
    if (mode === 'host-offline' || mode === 'editor-readonly' || page || pinSelection || isProjectImport) {
      report.trace_logging_enabled = configureOwnedTraceLog(root, configPath, process.env.EDA_OWNED_HOST_LOG_LEVEL);
      await app.whenReady();
      progress('host-initialization-started');
      const host = await vendor.initApp({flavor: 'lceda', mode: 'OFFLINE'});
      progress('host-initialization-returned');
      report.host_started = true;
      const projectImport = preparedImport ? {request: preparedImport, onResult: (value: typeof importInvocation) => {importInvocation = value;}} : undefined;
      const extra = mode === 'editor-readonly' || page || pinSelection || projectImport
        ? () => (require('./owned-editor-probe.cjs') as typeof import('./owned-editor-probe.cjs')).probeOwnedEditor(root, host, undefined, page, assemblyRequest, libraryRequest, projectExportRequest, projectImport, pinSelection, scopeControlPages, diagnosticPcb !== undefined ? 'same-board' : pairedTreeControl === '1' ? 'paired' : undefined, mode === 'e5-tab-readonly' || isE5Writer, executeSaveClose,originalRequest,padPcbUuid,paired)
        : undefined;
      const observation: Record<string, unknown> = {};
      report.host_observation = observation;
      try {
        await inspectHost(root, host, extra, progress, observation);
        if (executeSaveClose) {
          const editor = observation.editor as {design_write?: string} | undefined;
          if (editor?.design_write !== 'save-close-host-candidate') throw Error('E5 writer observation missing');
          report.design_write = editor.design_write;
        }
      }
      finally {
        if (preparedImport) {
          // Host inactive is not proof of OS process exit. Never replay a failed or pending invocation.
          report.project_import_invocation = importInvocation ?? null;
          report.project_import_disk = observation.active_after_dispose === false
            ? await observeOwnedProjectImport(preparedImport, importInvocation)
            : {status: 'unknown', error: 'Host disposal not verified', process_exit: 'external-observation-required'};
        }
      }
      if (preparedImport && (report.project_import_disk as {status?: string})?.status !== 'archive-imported-on-disk-awaiting-fresh-readback')
        throw Error('Offline project import not established by API and on-disk evidence');
    }
    const ownedProject = page ?? pinSelection;
    if (ownedProject && beforeFiles && projectInventory) {
      const projectRoot=path.dirname(ownedProject.manifest);
      const after = diagnosticPcb ? await projectInventory.diagnosticPcbInventory(projectRoot,diagnosticPcb)
        : await projectInventory.inventory(projectRoot);
      if(originalRequest){
        for(const name of after.keys())canonicalOriginalD(path.join(projectRoot,...name.split('/')),'file');
        report.original_source_postflight=await validateOriginalReadonlySnapshot(originalRequest,after);
      }
      const files = observeOwnedProjectFiles(beforeFiles, after, mode);
      Object.assign(report, files.observation);
      if (files.read_only_violation) throw new Error('Owned project bytes changed; see before/after inventory');
    }
    if (isE5Writer) {
      if (!ownedHostSessionId || !e5WriterRequest || !report.project_files || report.design_write !== 'save-close-host-candidate')
        throw Error('E5 writer host result incomplete');
      report.supervisor_run_id = supervisorRunId;
      report.owned_host_session_id = ownedHostSessionId;
      report.e5_writer_lifecycle = {state: 'tab-closed-process-exit-pending', engineering_verified: false,
        fresh_process_verified: false, process_tree_exit: 'external-observation-required', snapshot_seal: 'not-run'};
    } else if ((padRead || mode === 'e5-tab-readonly') && supervisorRunId !== undefined) {
      if (!ownedHostSessionId || report.project_bytes_unchanged !== true) throw Error('E5 tab baseline requires unchanged full project inventory');
      report.supervisor_run_id = supervisorRunId;
      report.owned_host_session_id = ownedHostSessionId;
    } else if (scopeControl || (mode === 'project-export' && supervisorRunId !== undefined)) {
      if ((!scopeControlPages && !projectExportRequest) || !ownedHostSessionId || report.project_bytes_unchanged !== true)
        throw Error('Scoped diagnostic requires unchanged full project inventory');
      report.supervisor_run_id = supervisorRunId;
      report.owned_host_session_id = ownedHostSessionId;
    } else if (supervisorRunId !== undefined) {
      if (!page || !beforeFiles || !board_uuid || !inventory_sha256 || !ownedHostSessionId || report.project_bytes_unchanged !== true)
        throw Error('Scoped host receipt requires unchanged full project inventory');
      const {observeScopedHostExport} = await import('./scoped-host-export-observation.js');
      const exportObservation = observeScopedHostExport({runId: supervisorRunId, hostSessionId: ownedHostSessionId,
        pid: process.pid, engineSha: ENGINE_SHA256, project: page.project_uuid, board: board_uuid, page: page.page_uuid,
        inventorySha: inventory_sha256, manifest: path.basename(page.manifest), files: beforeFiles, host: report.host_observation});
      fs.writeFileSync(path.join(root, 'host-readback.enet'), exportObservation.bytes, {flag: 'wx'});
      report.supervisor_run_id = supervisorRunId;
      report.host_export_observation = exportObservation.report;
    }
    finish(0);
  } catch (error) {
    finish(95, error);
  }
}
