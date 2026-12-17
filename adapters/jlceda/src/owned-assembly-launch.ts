/** D-only supervisor for one fresh complete project copy and fixed host workflow. */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawn, spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {inventory} from './project-inventory.js';
import {observeProject} from './source-project.js';
import {validateAssemblyRequest} from './owned-assembly-command.js';
import {createOwnedChildEnvironment} from './owned-child-environment.js';
import {runOwnedChild} from './owned-child-lifecycle.js';
import {ENGINE_SHA256, PATH_NAMES} from './owned-host-probe.cjs';
import {validateLibraryExportRequest, validateLibraryExportResult} from './owned-library-export.cjs';
import {validateProjectExportRequest, validateProjectExportResult} from './owned-project-export.cjs';

const hash = (v: Buffer | string) => crypto.createHash('sha256').update(v).digest('hex');
function canonicalD(value: string) {
  if (!path.isAbsolute(value) || !/^D:\\/i.test(path.resolve(value)) || path.resolve(value).toLowerCase() !== fs.realpathSync(value).toLowerCase())
    throw Error('Canonical existing D: path required');
  return path.resolve(value);
}
const describe = (files: Map<string, Buffer>) => [...files].map(([name, bytes]) => ({path: name, bytes: bytes.length, sha256: hash(bytes)}));

export async function launchOwnedAssembly(options: {sourceManifest: string; requestFile: string; runtimeRoot: string; outputRoot: string; timeoutMs?: number; operation?: 'assembly' | 'library-export' | 'project-export'; diagnosticLogLevel?: 'trace'}) {
  const operation = options.operation ?? 'assembly';
  if (options.diagnosticLogLevel !== undefined && options.diagnosticLogLevel !== 'trace') throw Error('Unsupported diagnostic log level');
  if (!['assembly', 'library-export', 'project-export'].includes(operation)) throw Error('Unsupported owned operation');
  const sourceManifest = canonicalD(options.sourceManifest), sourceRoot = path.dirname(sourceManifest);
  const requestFile = canonicalD(options.requestFile), runtimeRoot = canonicalD(options.runtimeRoot);
  const buildRoot = canonicalD(path.dirname(fileURLToPath(import.meta.url)));
  if (!sourceManifest.endsWith('.eprj3') || fs.statSync(requestFile).size > 1048576) throw Error('Bounded JSON request and eprj3 required');
  const root = path.resolve(options.outputRoot), parent = canonicalD(path.dirname(root));
  if (!/^D:\\/i.test(root) || parent === root || fs.existsSync(root) || [sourceRoot, runtimeRoot, buildRoot].some(p => {
    const relative = path.relative(p, root);return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
  })) throw Error('Fresh output must be outside source/runtime/build directories');
  // Requiring TEMP on D catches accidental invocation outside project-env.ps1.
  if (![process.env.TEMP, process.env.TMP, process.env.npm_config_cache].every(p => p && /^D:\\/i.test(p))) throw Error('Load scripts/project-env.ps1 before launcher');
  const timeoutMs = options.timeoutMs ?? 110000;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 180000) throw Error('Invalid owner deadline');
  const files = await inventory(sourceRoot);observeProject(path.basename(sourceManifest), files);
  const sourceProject = hash(sourceRoot);
  const raw = JSON.parse(fs.readFileSync(requestFile, 'utf8').replace(/^\uFEFF/, ''));
  const validateRequest = operation === 'assembly' ? validateAssemblyRequest : operation === 'library-export' ? validateLibraryExportRequest : validateProjectExportRequest;
  const request = validateRequest(raw, {project_uuid: sourceProject, page_uuid: raw?.page?.page_uuid});
  const engine = canonicalD(path.join(runtimeRoot, 'resources/jlceda-host-engine/app.js'));
  if (hash(fs.readFileSync(engine)) !== ENGINE_SHA256) throw Error('Engine hash mismatch');
  const exe = canonicalD(path.join(runtimeRoot, 'lceda-pro.exe'));
  const bootstrap = canonicalD(path.join(runtimeRoot, 'resources/app/probe-built.cjs'));
  const expectedBootstrap = "'use strict';\nrequire(process.env.EDA_OWNED_PROBE_MODULE).runOwnedHostProbe().catch(error=>{console.error(error);require('electron').app.exit(96);});\n";
  if (fs.readFileSync(bootstrap, 'utf8').replaceAll('\r\n', '\n') !== expectedBootstrap ||
      JSON.parse(fs.readFileSync(path.join(runtimeRoot, 'resources/app/package.json'), 'utf8')).main !== 'probe-built.cjs') throw Error('Fixed isolated runtime bootstrap mismatch');
  fs.mkdirSync(root); // exclusive reservation; no resume/replay into an old result
  const report: any = {schema_version: 1, kind: operation === 'assembly' ? 'owned-assembly-supervisor' : operation === 'library-export' ? 'owned-library-export-supervisor' : 'owned-project-export-supervisor', status: 'incomplete',
    engineering_verified: false, source_manifest: sourceManifest, source_files_before: describe(files), engine_sha256: ENGINE_SHA256,
    started_at: new Date().toISOString(), process_started: false, mutation_state: 'not-started'};
  const write = (name: string, data: any) => fs.writeFileSync(path.join(root, name), JSON.stringify(data, null, 2) + '\n', {flag: 'wx'});
  let child: ReturnType<typeof spawn> | undefined;
  const logDescriptors: number[] = [];
  const target = path.join(root, 'input/project');
  try {
    for (const name of PATH_NAMES) fs.mkdirSync(path.join(root, name));
    fs.mkdirSync(path.join(root, 'localAppData'));
    fs.mkdirSync(target, {recursive: true});
    for (const [name, bytes] of files) {const destination = path.join(target, ...name.split('/'));fs.mkdirSync(path.dirname(destination), {recursive: true});fs.writeFileSync(destination, bytes, {flag: 'wx'});}
    const copied = await inventory(target);
    if (JSON.stringify(describe(copied)) !== JSON.stringify(describe(files))) throw Error('Complete project copy mismatch');
    const projectId = hash(target);
    // Only directory-derived project identities are rebound; component/library/page identities remain exact.
    request.page.project_uuid = projectId;
    if (operation === 'assembly' && request.kind !== 'owned-library-file-placement-request') {request.module.context.projectId = projectId;request.module.candidate.connectivity.projectId = projectId;}
    else if (request.libraryUuid === sourceProject) request.libraryUuid = projectId;
    validateRequest(request, {project_uuid: projectId, page_uuid: request.page.page_uuid});
    write('request.json', request);
    const builds = fs.readdirSync(buildRoot).filter(n => /\.(?:c?js)$/.test(n)).sort().map(n => ({path: n, sha256: hash(fs.readFileSync(path.join(buildRoot, n)))}));
    write('build-identity.json', {files: builds, executable_sha256: hash(fs.readFileSync(exe)), bootstrap_sha256: hash(fs.readFileSync(bootstrap))});
    const stdout = fs.openSync(path.join(root, 'stdout.log'), 'wx');logDescriptors.push(stdout);
    const stderr = fs.openSync(path.join(root, 'stderr.log'), 'wx');logDescriptors.push(stderr);
    const env = createOwnedChildEnvironment(root, process.env, {
      EDA_OWNED_PROBE_ROOT: root, EDA_OWNED_PROBE_MODE: operation === 'assembly' ? 'module-assembly' : operation === 'library-export' ? 'library-export' : 'project-export',
      EDA_OWNED_ENGINE: engine, EDA_OWNED_PROBE_MODULE: path.join(buildRoot, 'owned-host-probe.cjs'),
      EDA_OWNED_PROJECT_MANIFEST: path.join(target, path.basename(sourceManifest)), EDA_OWNED_PROJECT_UUID: projectId,
      EDA_OWNED_PAGE_UUID: request.page.page_uuid, EDA_OWNED_ASSEMBLY_REQUEST: path.join(root, 'request.json'),
      EDA_OWNED_LIBRARY_REQUEST: path.join(root, 'request.json'), EDA_OWNED_PROJECT_REQUEST: path.join(root, 'request.json'),
      ...(options.diagnosticLogLevel ? {EDA_OWNED_HOST_LOG_LEVEL: options.diagnosticLogLevel} : {})});
    const processResult = await runOwnedChild(() => {
      child = spawn(exe, ['--user-data-dir=' + path.join(root, 'userData'), '--crash-dumps-dir=' + path.join(root, 'crashDumps'),
        '--log-file=' + path.join(root, 'logs/chromium.log'), '--no-first-run', '--disable-breakpad'],
        {cwd: runtimeRoot, env, windowsHide: true, stdio: ['ignore', stdout, stderr]});
      return child;
    }, () => {
      while (logDescriptors.length) fs.closeSync(logDescriptors.pop()!);
      write('launch.json', {pid: child!.pid, exe, started_at: new Date().toISOString(), timeout_ms: timeoutMs, path_environment: Object.fromEntries(['HOME','USERPROFILE','APPDATA','LOCALAPPDATA','TEMP','TMP','TMPDIR'].map(key => [key, env[key]]))});
    }, owned => {
      if (!owned.pid) return {status: 'no-pid'};
      const killed = spawnSync('taskkill.exe', ['/PID', String(owned.pid), '/T', '/F'], {windowsHide: true, encoding: 'utf8', timeout: 10000});
      return {status: killed.status, stdout: killed.stdout, stderr: killed.stderr, error: killed.error?.message};
    }, report, timeoutMs);
    const finalFiles = await inventory(target);report.output_files = describe(finalFiles);
    const sourceAfter = await inventory(sourceRoot);report.source_files_after = describe(sourceAfter);
    report.source_unchanged = JSON.stringify(describe(files)) === JSON.stringify(describe(sourceAfter));
    if (!report.source_unchanged) throw Error('Source project changed during isolated run');
    if (report.owner_deadline_exceeded) throw Error('Owned process exceeded deadline; no replay');
    if (processResult.code !== 0) throw Error('Owned process exited unsuccessfully: ' + processResult.code + '; inspect preserved host observation; no replay');
    const host = JSON.parse(fs.readFileSync(path.join(root, 'probe-result.json'), 'utf8'));
    const editor = JSON.parse(fs.readFileSync(path.join(root, 'editor-observation.json'), 'utf8'));
    report.host_status = host.status;report.invocation = editor.assembly;
    if (operation === 'library-export') {
      report.invocation = editor.handshake;
      const exported = editor.handshake?.payload?.library_export;
      const bytes = validateLibraryExportResult(exported, request);
      if (host.pid !== child!.pid || host.status !== 'probe-operations-returned' || host.host_observation?.active_after_dispose !== false ||
          editor.window_destroyed !== true || host.project_bytes_unchanged !== true || JSON.stringify(describe(files)) !== JSON.stringify(describe(finalFiles)))
        throw Error('Export cleanup or read-only project evidence incomplete');
      fs.writeFileSync(path.join(root, 'device-library.elibz2'), bytes, {flag: 'wx'});
      report.exported_file = {path: 'device-library.elibz2', bytes: bytes.length, sha256: hash(bytes)};
      report.status = 'device-library-exported-unverified';report.archive_identity_verified = false;report.migration_ready = false;report.mutation_state = 'not-started';
    } else if (operation === 'project-export') {
      report.invocation = editor.handshake;
      const exported = editor.handshake?.payload?.project_export;
      const bytes = validateProjectExportResult(exported, request);
      if (host.pid !== child!.pid || host.status !== 'probe-operations-returned' || host.host_observation?.active_after_dispose !== false ||
          editor.window_destroyed !== true || host.project_bytes_unchanged !== true || JSON.stringify(describe(files)) !== JSON.stringify(describe(finalFiles)))
        throw Error('Project export cleanup or read-only project evidence incomplete');
      fs.writeFileSync(path.join(root, 'project-archive.epro2'), bytes, {flag: 'wx'});
      report.exported_file = {path: 'project-archive.epro2', bytes: bytes.length, sha256: hash(bytes)};
      report.status = 'project-archive-exported-unverified'; report.mutation_state = 'not-started'; report.archive_identity_verified = false;
    } else {
    if (host.pid !== child!.pid || host.status !== 'probe-operations-returned' || host.host_observation?.active_after_dispose !== false ||
        editor.window_destroyed !== true || !['assembly-persisted-drc-clean', 'assembly-persisted-drc-findings',
          'library-import-persisted-drc-clean','library-import-persisted-drc-findings'].includes(editor.assembly?.status))
      throw Error('Owned cleanup or business evidence incomplete');
    report.status = editor.assembly.status;report.mutation_state = editor.assembly.mutation_state;
    }
  } catch (error) {report.error = error instanceof Error ? error.message : String(error);}
  finally {
    for (const fd of logDescriptors) {try {fs.closeSync(fd);} catch { /* preserve primary failure */ }}
    // Failure snapshots are observations, not rollback or proof of a quiescent writer.
    report.output_snapshot_stable = !report.process_started || report.process_exit_confirmed === true;
    try {report.output_files = describe(await inventory(target));}
    catch (error) {report.output_inventory_error = String(error);}
    try {
      report.source_files_after = describe(await inventory(sourceRoot));
      report.source_unchanged = JSON.stringify(describe(files)) === JSON.stringify(report.source_files_after);
      if (!report.source_unchanged) {report.status = 'incomplete';report.error = 'Source project changed during isolated run';}
    } catch (error) {report.source_inventory_error = String(error);report.status = 'incomplete';}
  }
  report.finished_at = new Date().toISOString();write('supervisor-result.json', report);return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length !== 4) throw Error('Usage: node owned-assembly-launch.js SOURCE.eprj3 REQUEST.json RUNTIME_ROOT FRESH_OUTPUT_ROOT');
  launchOwnedAssembly({sourceManifest: args[0]!, requestFile: args[1]!, runtimeRoot: args[2]!, outputRoot: args[3]!}).then(r => {
    console.log(JSON.stringify({status: r.status, error: r.error, output: args[3], pid: r.pid, source_unchanged: r.source_unchanged}));
    process.exitCode = ['assembly-persisted-drc-clean','library-import-persisted-drc-clean'].includes(r.status) ? 0 :
      ['assembly-persisted-drc-findings','library-import-persisted-drc-findings'].includes(r.status) ? 2 : 1;
  }).catch(error => {console.error(error.message);process.exitCode = 1;});
}
