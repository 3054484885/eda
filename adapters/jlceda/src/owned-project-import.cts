/** Fixed 4.1.128 offline archive import; file/transport evidence only. */
import crypto = require('node:crypto');
import fs = require('node:fs');
import path = require('node:path');
import zlib = require('node:zlib');
import childProcess = require('node:child_process');

const LIMIT = 1024 * 1024;
const sha = (bytes: string | Buffer) => crypto.createHash('sha256').update(bytes).digest('hex');
const digest = (s: unknown): s is string => typeof s === 'string' && s.length === 64 && /^[a-f0-9]+$/.test(s);
const say = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 512);
const safeSegment = (s: string) => !!s && s !== '.' && s !== '..' && !/[\x00-\x1f<>:"/\\|?*]|[ .]$/.test(s) &&
  !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(s);

/** Deliberately narrow ZIP profile: tested carrier uses contiguous stored/deflated local entries, with sibling resources and an optional signed classic deflate descriptor. */
export function checkOwnedEpro2(bytes: Buffer) {
  if (bytes.length < 22 || bytes.length > LIMIT) throw Error('EPRO2 input size out of bounds');
  const u16 = (i: number) => bytes.readUInt16LE(i), u32 = (i: number) => bytes.readUInt32LE(i);
  const end = bytes.length - 22;
  if (u32(end) !== 0x06054b50 || u16(end + 4) || u16(end + 6) || u16(end + 20)) throw Error('Unsupported ZIP end record');
  const count = u16(end + 10), directory = u32(end + 16);
  if (count < 2 || count > 128 || u16(end + 8) !== count || directory + u32(end + 12) !== end) throw Error('Invalid ZIP directory bounds');
  const seen = new Map<string, boolean>(), ranges: {start: number; end: number}[] = [];
  let p = directory, total = 0, projectInfo = 0, designs = 0;
  for (let entry = 0; entry < count; entry++) {
    if (p + 46 > end || u32(p) !== 0x02014b50) throw Error('Invalid ZIP directory entry');
    const flags = u16(p + 8), codec = u16(p + 10), crc = u32(p + 16), packedSize = u32(p + 20), size = u32(p + 24);
    const nameSize = u16(p + 28), disk = u16(p + 34), attr = u32(p + 38), start = u32(p + 42);
    const next = p + 46 + nameSize;
    const descriptor = (flags & 0x8) !== 0;
    const permittedFlags = codec === 8 ? 0x80e : 0x800;
    if (next > end || disk || u16(p + 30) || u16(p + 32) || (flags & ~permittedFlags) || (codec !== 0 && codec !== 8) || (attr & 0x400) || (attr >>> 28) === 0xa ||
        size > 8 * LIMIT || (total += size) > 16 * LIMIT) throw Error('Unsupported ZIP member flags, file type, or size');
    const rawName = bytes.subarray(p + 46, p + 46 + nameSize);
    const name = new TextDecoder('utf-8', {fatal: true}).decode(rawName), isDirectory = name.endsWith('/');
    const segments = (isDirectory ? name.slice(0, -1) : name).split('/');
    if (segments.length > 8 || !segments.every(safeSegment) || name.length > 240) throw Error('Unsafe ZIP member name');
    const key = segments.join('/').normalize('NFC').toLowerCase();
    if (seen.has(key)) throw Error('Duplicate ZIP member');
    seen.set(key, isDirectory);
    if (start + 30 > directory || u32(start) !== 0x04034b50 || u16(start + 6) !== flags || u16(start + 8) !== codec ||
        u32(start + 14) !== (descriptor ? 0 : crc) || u32(start + 18) !== (descriptor ? 0 : packedSize) ||
        u32(start + 22) !== (descriptor ? 0 : size) || u16(start + 26) !== nameSize || u16(start + 28) !== 0 ||
        !rawName.equals(bytes.subarray(start + 30, start + 30 + nameSize))) throw Error('ZIP local and central headers differ');
    const contentStart = start + 30 + nameSize + u16(start + 28), contentEnd = contentStart + packedSize;
    const recordEnd = contentEnd + (descriptor ? 16 : 0);
    if (recordEnd > directory || (isDirectory && size !== 0)) throw Error('Invalid ZIP member bounds');
    if (descriptor && (u32(contentEnd) !== 0x08074b50 || u32(contentEnd + 4) !== crc ||
        u32(contentEnd + 8) !== packedSize || u32(contentEnd + 12) !== size)) throw Error('ZIP signed data descriptor mismatch');
    const packed = bytes.subarray(contentStart, contentEnd);
    const plain = codec === 8 ? zlib.inflateRawSync(packed, {maxOutputLength: size + 1}) : packed;
    if (plain.length !== size || zlib.crc32(plain) !== crc) throw Error('ZIP size or CRC mismatch');
    if (key === 'project2.json' && !isDirectory) {
      const metadata: unknown = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(plain));
      if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) throw Error('Invalid EPRO2 project metadata');
      projectInfo++;
    }
    if (/\.epru$/i.test(key)) {
      if (segments.length !== 1 || isDirectory || size === 0) throw Error('Expected a nonempty top-level EPRU');
      designs++;
    }
    ranges.push({start, end: recordEnd});
    p = next;
  }
  for (const name of seen.keys()) {
    const pieces = name.split('/');
    for (let i = 1; i < pieces.length; i++) if (seen.get(pieces.slice(0, i).join('/')) === false) throw Error('ZIP member parent is a file');
  }
  let covered = 0;
  for (const r of ranges.sort((a, b) => a.start - b.start)) {
    if (r.start !== covered) throw Error('ZIP local entries overlap or leave unaccounted bytes');
    covered = r.end;
  }
  if (p !== end || covered !== directory || projectInfo !== 1 || designs !== 1) throw Error('Expected one complete EPRO2 project carrier');
  return {members: count, expanded_bytes: total};
}

function checkCanonical(target: string, type: 'file' | 'directory') {
  const stat = fs.lstatSync(target);
  if (stat.isSymbolicLink() || (type === 'file' ? !stat.isFile() || stat.nlink !== 1 : !stat.isDirectory()) ||
      fs.realpathSync.native(target).toLowerCase() !== target.toLowerCase() || !/^D:\\/.test(target.toUpperCase()))
    throw Error('Expected canonical owned D: ' + type);
  return stat;
}

/** Node rejects symlinks/junctions, but does not expose all Windows reparse tags. Query Windows file attributes as an additional check. */
export function rejectReparse(target: string, temp: string, recursive = false) {
  const system = process.env.SystemRoot;
  if (!system || !/^[a-z]:\\[^\r\n]+$/i.test(system)) throw Error('Windows attribute checker unavailable');
  const command = `$ErrorActionPreference='Stop';
    $item=Get-Item -Force -LiteralPath $env:EDA_IMPORT_ATTRIBUTE_PATH;
    while($null -ne $item){if(($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0){throw 'reparse-point'};
      if($item -is [IO.DirectoryInfo]){$item=$item.Parent}else{$item=$item.Directory}}
    if($env:EDA_IMPORT_ATTRIBUTE_RECURSE -eq '1'){
      $pending=[Collections.Generic.Queue[IO.DirectoryInfo]]::new();
      $pending.Enqueue((Get-Item -Force -LiteralPath $env:EDA_IMPORT_ATTRIBUTE_PATH));$count=0;
      while($pending.Count -gt 0){foreach($child in $pending.Dequeue().EnumerateFileSystemInfos()){
        $count++;if($count -gt 2048 -or ($child.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0){throw 'reparse-point or entry limit'};
        if($child -is [IO.DirectoryInfo]){$pending.Enqueue($child)}
      }}}
    [Console]::Write('checked');`;
  const execution = childProcess.spawnSync(path.join(system, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')], {
      encoding: 'utf8', windowsHide: true, timeout: 10000, maxBuffer: 65536, cwd: temp,
      env: {...process.env, TEMP: temp, TMP: temp, TMPDIR: temp, PSModuleAnalysisCachePath: path.join(temp, 'ps-module-analysis'),
        EDA_IMPORT_ATTRIBUTE_PATH: target, EDA_IMPORT_ATTRIBUTE_RECURSE: recursive ? '1' : '0'},
    });
  if (execution.error || execution.status !== 0 || execution.stdout !== 'checked') throw Error('Windows non-reparse attribute check failed');
}

function readPinnedFile(source: string) {
  const stat = checkCanonical(source, 'file');
  if (stat.size < 22 || stat.size > LIMIT) throw Error('EPRO2 input size out of bounds');
  const fd = fs.openSync(source, 'r');
  try {
    const before = fs.fstatSync(fd), bytes = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const n = fs.readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (!n) break;
      offset += n;
    }
    const after = fs.fstatSync(fd), present = checkCanonical(source, 'file');
    if (offset !== stat.size || [before, after, present].some(s => !s.isFile() || s.size !== stat.size || s.dev !== stat.dev ||
        s.ino !== stat.ino || s.nlink !== 1 || s.mtimeMs !== stat.mtimeMs || s.ctimeMs !== stat.ctimeMs)) throw Error('EPRO2 source changed during read');
    return bytes.subarray(0, offset);
  } finally { fs.closeSync(fd); }
}

export function prepareOwnedProjectImport(root: string, expectedSha: unknown) {
  if (!digest(expectedSha)) throw Error('Explicit lowercase EPRO2 SHA-256 required');
  const source = path.join(root, 'input', 'source.epro2'), output = path.join(root, 'import-output'), temp = path.join(root, 'temp');
  checkCanonical(root, 'directory'); checkCanonical(temp, 'directory');
  rejectReparse(source, temp);
  const entries = fs.readdirSync(path.dirname(source));
  if (entries.length !== 1 || entries[0] !== 'source.epro2') throw Error('Expected only the pinned EPRO2 under input');
  const bytes = readPinnedFile(source);
  if (sha(bytes) !== expectedSha) throw Error('EPRO2 source SHA-256 mismatch');
  const archive = checkOwnedEpro2(bytes);
  // Exclusive: an existing empty directory, dangling link, or previous run all fail.
  fs.mkdirSync(output);
  const outputIdentity = checkCanonical(output, 'directory'); rejectReparse(output, temp);
  return {source, output, temp, outputIdentity, sourceSha: expectedSha, bytes: bytes.length, archive, base64: bytes.toString('base64')};
}
export type PreparedProjectImport = ReturnType<typeof prepareOwnedProjectImport>;
function checkOutputIdentity(request: PreparedProjectImport, mustBeEmpty: boolean) {
  const stat = checkCanonical(request.output, 'directory');
  if (stat.dev !== request.outputIdentity.dev || stat.ino !== request.outputIdentity.ino || stat.birthtimeMs !== request.outputIdentity.birthtimeMs)
    throw Error('Owned import destination changed after reservation');
  rejectReparse(request.output, request.temp, !mustBeEmpty);
  if (mustBeEmpty && fs.readdirSync(request.output).length !== 0) throw Error('Owned import destination is no longer empty');
}

/** Recheck authority at the final dispatch boundary; cannot prevent external concurrent path replacement. */
export function assertOwnedProjectImportReady(request: PreparedProjectImport) {
  checkOutputIdentity(request, true);
  rejectReparse(request.source, request.temp);
  if (sha(readPinnedFile(request.source)) !== request.sourceSha) throw Error('Pinned EPRO2 changed before dispatch');
}

type ImportArgs = Pick<PreparedProjectImport, 'output' | 'sourceSha' | 'bytes' | 'base64'>;

/** This function is serialized into the vendor's fixed command channel; no external source is accepted. */
async function rendererImport(api: any, args: ImportArgs) {
  const result: {kind:string; schema_version:number; sourceSha:string; state:string; uuid?:string; friendlyName?:string; message?:string} = {
    kind: 'owned-offline-project-import-reply', schema_version: 1, sourceSha: args.sourceSha, state: 'not-invoked',
  };
  try {
    if (typeof File !== 'function' || typeof api?.sys_FileManager?.importProjectByProjectFile !== 'function') throw Error('Offline official API or File is unavailable');
    const raw = atob(args.base64);
    if (raw.length !== args.bytes) throw Error('EPRO2 payload byte count changed');
    const bytes = Uint8Array.from(raw, char => char.charCodeAt(0));
    const file = new File([bytes], 'source.epro2', {type: 'application/zip'});
    result.state = 'unknown';
    const imported = await api.sys_FileManager.importProjectByProjectFile(file, 'EasyEDA Pro', undefined,
      {operation: 'Offline Client Local Path', folderPath: args.output, fileFormat: 'eprj3'});
    if (typeof imported?.uuid !== 'string' || imported.uuid.length !== 64 || /[^a-f0-9]/.test(imported.uuid) ||
        typeof imported.friendlyName !== 'string' || imported.friendlyName.length < 1 || imported.friendlyName.length > 255 ||
        imported.folderUuid !== undefined) throw Error('Missing or unexpected offline API receipt');
    result.state = 'api-returned'; result.uuid = imported.uuid; result.friendlyName = imported.friendlyName;
  } catch (error) {
    result.message = (error instanceof Error ? error.message : String(error)).slice(0, 512);
  }
  return result;
}

type Listener = (event: {sender?: {id: number}}, raw?: unknown) => void;
type Ipc = {on(channel: string, listener: Listener): unknown; removeListener(channel: string, listener: Listener): unknown};
export async function invokeOwnedProjectImport(ipc: Ipc, contents: {id: number; executeJavaScript(code: string): Promise<unknown>},
  build: (input: Record<string, unknown>) => string, sessionId: string, request: PreparedProjectImport,
  beforeDispatch: (details: {invocation_id: string; source_sha256: string}) => void, timeoutMs = 35000) {
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 35000) throw Error('Invalid offline import deadline');
  const invocationId = crypto.randomUUID(), frameLimit = 32768, expiresAt = Date.now() + timeoutMs;
  const report: {status: string; mutation_state: string; invocation_id: string; error?: string; ack?: unknown; payload?: any} = {
    status: 'incomplete', mutation_state: 'not-started', invocation_id: invocationId,
  };
  let listener!: Listener, timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Error('Offline import timed out; execution may continue; no replay')), timeoutMs);
  });
  void deadline.catch(() => {});
  const frame = new Promise<any>((resolve, reject) => {
    listener = (event, raw) => {
      if (event.sender?.id !== contents.id || typeof raw !== 'string') return;
      try {
        if (Buffer.byteLength(raw) > frameLimit) throw Error('Offline import frame exceeds limit');
        const value = JSON.parse(raw);
        if (value?.sessionId === sessionId && value.invocationId === invocationId) resolve(value);
      } catch (error) { reject(error); }
    };
    ipc.on('cliResult', listener);
  });
  void frame.catch(() => {});
  try {
    const args: ImportArgs = {output: request.output, sourceSha: request.sourceSha, bytes: request.bytes, base64: request.base64};
    const expression = build({code: 'return await (' + rendererImport.toString() + ')(eda,__CLI__.args);', args,
      sessionId, renderId: contents.id, invocationId, asyncResults: true, maxResultBytes: frameLimit});
    if (typeof expression !== 'string' || !expression.length || Buffer.byteLength(expression) > 2 * LIMIT) throw Error('Offline import expression exceeds limit');
    beforeDispatch({invocation_id: invocationId, source_sha256: request.sourceSha});
    if (Date.now() >= expiresAt) throw Error('Offline import deadline exhausted before dispatch');
    report.mutation_state = 'unknown';
    const ack: any = await Promise.race([contents.executeJavaScript(expression), deadline, frame.then(() => new Promise<never>(() => {}))]);
    if (ack?.ok !== true || ack.accepted !== true || ack.invocationId !== invocationId) throw Error('Offline import acknowledgement mismatch');
    report.ack = {ok: true, accepted: true, invocationId};
    const {reply} = await Promise.race([frame, deadline]);
    if (reply?.ok !== true || typeof reply.json !== 'string') throw Error('Offline import execution response failed');
    const p = JSON.parse(reply.json);
    if (p?.kind !== 'owned-offline-project-import-reply' || p.schema_version !== 1 || p.sourceSha !== request.sourceSha ||
        !['not-invoked', 'unknown', 'api-returned'].includes(p.state)) throw Error('Offline import business response mismatch');
    if (p.state !== 'api-returned') {
      report.payload = {state: p.state, message: typeof p.message === 'string' ? p.message.slice(0, 512) : null};
      throw Error('Offline import returned no successful API receipt');
    }
    if (!digest(p.uuid) || typeof p.friendlyName !== 'string' || !safeSegment(p.friendlyName) || p.friendlyName.length > 255) throw Error('Invalid offline API project identity');
    report.payload = {state: p.state, uuid: p.uuid, friendlyName: p.friendlyName, sourceSha: p.sourceSha};
    report.status = 'api-returned';
  } catch (error) {
    report.error = say(error);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (listener) ipc.removeListener('cliResult', listener);
  }
  return report;
}

/** Call after host disposal. Even matching disk evidence does not establish actual OS child exit. */
export async function observeOwnedProjectImport(request: PreparedProjectImport, invocation: Awaited<ReturnType<typeof invokeOwnedProjectImport>> | undefined) {
  const report: {status: string; source_sha256: string; source_bytes_unchanged?: boolean; output_entries?: string[]; disk?: unknown;
    process_exit: string; error?: string; engineering_verified: false} = {
    status: 'unknown', source_sha256: request.sourceSha, process_exit: 'external-observation-required', engineering_verified: false,
  };
  try {
    rejectReparse(request.source, request.temp);
    report.source_bytes_unchanged = sha(readPinnedFile(request.source)) === request.sourceSha;
    checkOutputIdentity(request, false);
    const children = fs.readdirSync(request.output, {withFileTypes: true});
    report.output_entries = children.slice(0, 20).map(entry => entry.name);
    if (!report.source_bytes_unchanged) throw Error('Pinned input no longer matches');
    if (children.length !== 1 || !children[0]?.isDirectory()) throw Error('Expected one on-disk imported project folder');
    const directory = path.join(request.output, children[0].name);
    checkCanonical(directory, 'directory');
    const {inventory} = await import('./project-inventory.js');
    const files = await inventory(directory);
    for (const name of files.keys()) checkCanonical(path.join(directory, name), 'file');
    const manifests = [...files.keys()].filter(name => /\.eprj3$/i.test(name));
    if (manifests.length !== 1 || manifests[0]!.includes('/') || ![...files.keys()].some(name => /^sch\/.+\.esch2$/i.test(name)))
      throw Error('Imported project manifest or sibling schematic source missing');
    const manifest = manifests[0]!, absoluteManifest = path.join(directory, manifest);
    const uuids = {directory: sha(directory), manifest: sha(absoluteManifest)};
    const disk: Record<string, unknown> = {manifest: absoluteManifest, path_hashes: uuids,
      files: [...files.entries()].map(([name, data]) => ({path: name, bytes: data.length, sha256: sha(data)}))};
    report.disk = disk;
    const {observeProject} = await import('./source-project.js');
    disk.bound_documents = observeProject(manifest, files).summary.bound_documents;
    if (invocation?.status !== 'api-returned' || ![uuids.manifest, uuids.directory].includes(invocation.payload?.uuid))
      throw Error('Disk observed without matching same-invocation API receipt');
    report.status = 'archive-imported-on-disk-awaiting-fresh-readback';
  } catch (error) {report.error = say(error);}
  return report;
}
