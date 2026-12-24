/** Local data-only controller for the fixed, single-job source-intake extension. */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {createHash, randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';

const projectRoot = fileURLToPath(new URL('../../../', import.meta.url));
const hash = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const text = (bytes: Uint8Array) => new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes);
const same = (left: string, right: string) => path.resolve(left).toLowerCase() === path.resolve(right).toLowerCase();
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
type Request = Readonly<{schema_version: 1; kind: string; operation: string; run_id: string; run_root: string; archive_sha256: string; archive_bytes: number}>;
type Job = Readonly<{schema_version: 1; kind: 'eda-source-intake-job-v2'; job_id: string; request_path: string; exact_request_sha256: string}>;
export type SlotParsers = {parseIntakeRequest(text: string): Request; resolveBackgroundRoot(roots: string[]): string;
  parseBackgroundJob(text: string, slotRoot: string): Job};

/** Loads only the fixed project build; request/source bytes are never evaluated. */
export function loadSlotParsers(): SlotParsers {
  const build = path.join(projectRoot, '.runtime/eext-intake');
  const bundle = readBounded(path.join(build, 'host-bundle.js'), 131072);
  const receipt = JSON.parse(readBounded(path.join(build, 'build-receipt.json'), 16384).toString('utf8'));
  if (receipt.extension_version !== '0.4.1' || receipt.bundle_sha256 !== hash(bundle)) throw Error('Build the current reviewed 0.4.1 extension first');
  const context = vm.createContext({TextEncoder, TextDecoder, Uint8Array, ArrayBuffer});
  vm.runInContext(bundle.toString('utf8'), context, {timeout: 1000, filename: 'fixed-source-intake-bundle.js'});
  const api = context.edaEsbuildExportName;
  if (typeof api?.parseIntakeRequest !== 'function' || typeof api?.parseBackgroundJob !== 'function' || typeof api?.resolveBackgroundRoot !== 'function') throw Error('Fixed build is missing its contract parsers');
  return api as SlotParsers;
}

function canonical(file: string, io = fs): string {
  const resolved = path.resolve(file);
  if (!path.isAbsolute(file) || !/^D:\\/iu.test(resolved) || !same(io.realpathSync(resolved), resolved) || io.lstatSync(resolved).isSymbolicLink())
    throw Error('A canonical existing D: path is required');
  return resolved;
}

/** Fixed allocation: changed or oversized files cannot cause unbounded reads. */
export function readBounded(file: string, maximum: number, io = fs): Buffer {
  const target = canonical(file, io), fd = io.openSync(target, 'r');
  try {
    const before = io.fstatSync(fd);
    if (!before.isFile() || before.size < 1 || before.size > maximum) throw Error('Missing, empty or oversized regular input');
    const bytes = Buffer.alloc(maximum + 1); let count = 0;
    while (count < bytes.length) {
      const read = io.readSync(fd, bytes, count, bytes.length - count, null);
      if (!read) break;
      count += read;
    }
    const after = io.fstatSync(fd);
    if (count > maximum || count !== before.size || count !== after.size) throw Error('Input changed or exceeded its byte budget');
    return bytes.subarray(0, count);
  } finally {io.closeSync(fd);}
}

function freshFile(file: string, bytes: Uint8Array, io = fs) {
  const fd = io.openSync(file, 'wx');
  try {io.writeFileSync(fd, bytes); io.fsyncSync(fd);} finally {io.closeSync(fd);}
}
function emptyDirectory(directory: string, io = fs) {
  if (!io.statSync(canonical(directory, io)).isDirectory() || io.readdirSync(directory).length) throw Error('An existing empty directory is required: ' + directory);
}
function ensureDirectory(directory: string, io = fs) {
  if (!io.existsSync(directory)) io.mkdirSync(directory);
  if (!io.statSync(canonical(directory, io)).isDirectory()) throw Error('Expected a directory');
}

/** Publish complete bytes with an atomic no-replace hard link. No rename/overwrite fallback. */
export function publishWithoutReplacement(file: string, bytes: Uint8Array, io = fs) {
  const parent = canonical(path.dirname(file), io);
  const staging = path.join(parent, '.source-intake-' + randomUUID() + '.tmp');
  let published = false, cleanupError: string | undefined;
  try {freshFile(staging, bytes, io); io.linkSync(staging, file); published = true;}
  finally {
    try {if (io.existsSync(staging)) io.unlinkSync(staging);}
    catch (error) {if (!published) throw error; cleanupError = error instanceof Error ? error.message : String(error);}
  }
  return {published, ...(cleanupError === undefined ? {} : {staging_cleanup_error: cleanupError})};
}

function checkPrepared(job: Job, slotRoot: string, parsers: SlotParsers, io = fs) {
  const bytes = readBounded(job.request_path, 8192, io);
  if (hash(bytes) !== job.exact_request_sha256) throw Error('Prepared request bytes changed');
  const request = parsers.parseIntakeRequest(text(bytes));
  const expectedRoot = path.join(slotRoot, 'jobs', job.job_id);
  if (request.run_id !== job.job_id || request.run_root !== expectedRoot) throw Error('Prepared job and request identity differ');
  emptyDirectory(path.join(expectedRoot, 'receipts'), io); emptyDirectory(path.join(expectedRoot, 'import-output'), io);
  const source = readBounded(path.join(expectedRoot, 'input/source.epro2'), 1048576, io);
  if (source.length !== request.archive_bytes || hash(source) !== request.archive_sha256) throw Error('Prepared source differs from the request');
  return request;
}

/** Preparation does not create job.json, start a host, or invoke the extension. */
function projectSlot(projectDirectory: string, parsers: SlotParsers, io = fs) {
  const project = canonical(projectDirectory, io);
  if (!io.statSync(project).isDirectory()) throw Error('An existing canonical D: project directory is required');
  return parsers.resolveBackgroundRoot([project]);
}
export function prepareSourceIntake(projectDirectory: string, requestFile: string, parsers = loadSlotParsers(), io = fs) {
  const slotRoot = projectSlot(projectDirectory, parsers, io);
  const originalBytes = readBounded(requestFile, 8192, io), original = parsers.parseIntakeRequest(text(originalBytes));
  if (canonical(requestFile, io) !== path.join(original.run_root, 'intake-request.json')) throw Error('Original request is outside its declared root');
  emptyDirectory(path.join(original.run_root, 'receipts'), io); emptyDirectory(path.join(original.run_root, 'import-output'), io);
  const source = readBounded(path.join(original.run_root, 'input/source.epro2'), 1048576, io);
  if (source.length !== original.archive_bytes || hash(source) !== original.archive_sha256) throw Error('Original source differs from the request');
  ensureDirectory(slotRoot, io); ensureDirectory(path.join(slotRoot, 'jobs'), io);
  if (['job.json', 'result.json'].some(name => io.existsSync(path.join(slotRoot, name)))) throw Error('The single slot is occupied; inspect it before any new preparation');
  const runRoot = path.join(slotRoot, 'jobs', original.run_id);
  io.mkdirSync(runRoot); // Existing or partial preparation is retained, never silently reused.
  for (const name of ['input', 'receipts', 'import-output']) io.mkdirSync(path.join(runRoot, name));
  const request = {...original, run_root: runRoot}, requestBytes = Buffer.from(JSON.stringify(request) + '\n');
  parsers.parseIntakeRequest(requestBytes.toString('utf8'));
  freshFile(path.join(runRoot, 'input/source.epro2'), source, io);
  freshFile(path.join(runRoot, 'intake-request.json'), requestBytes, io);
  const job: Job = {schema_version: 1, kind: 'eda-source-intake-job-v2', job_id: original.run_id,
    request_path: path.join(runRoot, 'intake-request.json'), exact_request_sha256: hash(requestBytes)};
  const jobBytes = Buffer.from(JSON.stringify(job) + '\n'); parsers.parseBackgroundJob(jobBytes.toString('utf8'), slotRoot);
  const preparedFile = path.join(runRoot, 'prepared-job.json'); freshFile(preparedFile, jobBytes, io);
  checkPrepared(job, slotRoot, parsers, io);
  return {state: 'prepared-not-submitted', slot_root: slotRoot, prepared_file: preparedFile, job_id: job.job_id,
    original_request_sha256: hash(originalBytes), exact_request_sha256: job.exact_request_sha256,
    producer_authentication: false, engineering_verified: false};
}

/** Caller attestation is a prerequisite, not proof that there is a single consumer. */
export function submitSourceIntake(projectDirectory: string, preparedFile: string, workerSession: string, singleConsumerAndLegacyIdle: boolean,
  parsers = loadSlotParsers(), io = fs, now = Date.now()) {
  if (!singleConsumerAndLegacyIdle || !uuid.test(workerSession)) throw Error('Explicit single-consumer/legacy-idle attestation and worker session are required');
  const slotRoot = projectSlot(projectDirectory, parsers, io);
  const jobBytes = readBounded(preparedFile, 8192, io), job = parsers.parseBackgroundJob(text(jobBytes), slotRoot);
  if (canonical(preparedFile, io) !== path.join(slotRoot, 'jobs', job.job_id, 'prepared-job.json')) throw Error('Unexpected prepared-file location');
  checkPrepared(job, slotRoot, parsers, io);
  if (io.existsSync(path.join(slotRoot, 'job.json')) || io.existsSync(path.join(slotRoot, 'result.json'))) throw Error('The single slot is occupied; no overwrite or retry');
  const status = JSON.parse(readBounded(path.join(slotRoot, 'worker-status.json'), 8192, io).toString('utf8'));
  const observed = Date.parse(status.observed_at);
  if (status.schema_version !== 1 || status.kind !== 'eda-source-intake-worker-status' || status.extension_version !== '0.4.1' || status.slot_root !== slotRoot || status.state !== 'ready' ||
      status.worker_session_id !== workerSession || !Number.isFinite(observed) || now < observed || now - observed > 120000)
    throw Error('No matching recent candidate worker-ready observation');
  // Recheck bytes and empty output immediately before publishing; this is not an OS-wide consumer lock.
  checkPrepared(job, slotRoot, parsers, io);
  if (!readBounded(preparedFile, 8192, io).equals(jobBytes)) throw Error('Prepared job changed before publication');
  const publication = publishWithoutReplacement(path.join(slotRoot, 'job.json'), jobBytes, io);
  return {state: 'submitted-execution-unverified', slot_root: slotRoot, job_id: job.job_id, job_sha256: hash(jobBytes), ...publication,
    producer_authentication: false, exclusive_consumer_claim: 'unsupported', engineering_verified: false};
}

export function parseBackgroundCli(args: string[]) {
  const command = args[0]; if (command !== 'prepare' && command !== 'submit') throw Error('Expected prepare or submit');
  const values = new Map<string, string>(); let attested = false;
  for (let index = 1; index < args.length; index++) {
    const key = args[index]!;
    if (key === '--confirm-single-consumer-and-no-pending-legacy' && !attested) {attested = true; continue;}
    if (!['--project-root', '--request', '--prepared', '--worker-session'].includes(key) || values.has(key) || !args[index + 1] || args[index + 1]!.startsWith('--')) throw Error('Unexpected or duplicate argument');
    values.set(key, args[++index]!);
  }
  if (command === 'prepare') {
    if (values.size !== 2 || !values.has('--request') || !values.has('--project-root') || attested) throw Error('prepare requires project-root and request');
    return {command, projectRoot: values.get('--project-root')!, request: values.get('--request')!} as const;
  }
  if (values.size !== 3 || !values.has('--project-root') || !values.has('--prepared') || !values.has('--worker-session') || !attested) throw Error('submit requires project-root, prepared, worker-session and explicit prerequisite attestation');
  return {command, projectRoot: values.get('--project-root')!, prepared: values.get('--prepared')!, session: values.get('--worker-session')!, attested} as const;
}

if (process.argv[1] && same(process.argv[1], fileURLToPath(import.meta.url))) {
  try {
    for (const name of ['TEMP', 'TMP', 'npm_config_cache']) if (!/^D:\\/iu.test(process.env[name] ?? '')) throw Error('Load scripts/project-env.ps1 first');
    const args = parseBackgroundCli(process.argv.slice(2));
    console.log(JSON.stringify(args.command === 'prepare' ? prepareSourceIntake(args.projectRoot, args.request) : submitSourceIntake(args.projectRoot, args.prepared, args.session, args.attested)));
  } catch (error) {console.error(JSON.stringify({state: 'failed-or-unknown-no-retry', error: error instanceof Error ? error.message : String(error), engineering_verified: false})); process.exitCode = 1;}
}
