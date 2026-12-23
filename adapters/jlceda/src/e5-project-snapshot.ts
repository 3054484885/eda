/** Complete byte snapshot and fresh-copy primitives for E5-T2.
 * They validate bytes/coverage, not EDA semantics, process-exit authority,
 * vendor revision authenticity, or filesystem immutability against an attacker.
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {inventory} from './project-inventory.js';

export interface SnapshotFile {path: string; bytes: number; sha256: string}
export interface E5SnapshotSeal {schema_version: 1; kind: 'e5-complete-project-snapshot'; state: 'byte-snapshot-sealed-candidate'; snapshot_id: string; source_run_id: string; project_manifest: string; project_root: string; inventory: SnapshotFile[]; inventory_sha256: string; root_sha256: string; created_at: string; limitations: string[]}
const hash = (value: Buffer | string) => crypto.createHash('sha256').update(value).digest('hex');
const rows = (files: Map<string, Buffer>): SnapshotFile[] => [...files].map(([name, bytes]) => ({path: name, bytes: bytes.length, sha256: hash(bytes)})).sort((a,b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
const inventoryHash = (value: SnapshotFile[]) => hash(JSON.stringify(value));
const sameRows = (a: SnapshotFile[], b: SnapshotFile[]) => JSON.stringify(a) === JSON.stringify(b);

function validateInventory(value: unknown): asserts value is SnapshotFile[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 512) throw Error('Snapshot inventory size invalid');
  let previous = '';
  let total = 0;
  const seen = new Set<string>();
  for (const row of value) {
    if (!row || typeof row !== 'object' || Array.isArray(row) ||
        typeof row.path !== 'string' || !row.path || row.path.includes('\\') || row.path.startsWith('/') ||
        /^[A-Za-z]:/.test(row.path) || row.path.split('/').some((part: string) => !part || part === '.' || part === '..') ||
        !Number.isSafeInteger(row.bytes) || row.bytes < 0 || !/^[a-f0-9]{64}$/.test(row.sha256))
      throw Error('Snapshot inventory row invalid');
    if (seen.has(row.path) || (previous && row.path <= previous)) throw Error('Snapshot inventory paths duplicate or unsorted');
    seen.add(row.path);
    previous = row.path;
    total += row.bytes;
    if (total > 128 * 1024 * 1024) throw Error('Snapshot inventory total size exceeded');
  }
}

async function canonicalD(p: string) {
  if (!path.isAbsolute(p) || !/^D:\\/i.test(path.resolve(p))) throw Error('Canonical D: path required');
  const real = await fs.realpath(p);
  if (path.resolve(p).toLowerCase() !== real.toLowerCase()) throw Error('Canonical non-alias path required');
  return real;
}

function manifestName(files: SnapshotFile[]) {
  const manifests = files.filter(row => row.path.toLowerCase().endsWith('.eprj3'));
  if (manifests.length !== 1) throw Error('Exactly one EPRJ3 manifest required in complete snapshot');
  return manifests[0]!.path;
}

async function copyFiles(sourceRoot: string, destinationRoot: string, expected: SnapshotFile[]) {
  validateInventory(expected);
  await fs.mkdir(destinationRoot, {recursive: true});
  for (const row of expected) {
    const source = path.join(sourceRoot, ...row.path.split('/'));
    const destination = path.join(destinationRoot, ...row.path.split('/'));
    await fs.mkdir(path.dirname(destination), {recursive: true});
    await fs.copyFile(source, destination, fs.constants.COPYFILE_EXCL);
  }
}

export async function sealCompleteE5Snapshot(options: {sourceProjectRoot: string; outputRoot: string; sourceRunId: string}) {
  const sourceRoot = await canonicalD(options.sourceProjectRoot);
  const parent = await canonicalD(path.dirname(path.resolve(options.outputRoot)));
  const outputRoot = path.resolve(options.outputRoot);
  if (!/^D:\\/i.test(outputRoot) || outputRoot.toLowerCase() === sourceRoot.toLowerCase() ||
      path.relative(sourceRoot, outputRoot) === '' || !path.relative(sourceRoot, outputRoot).startsWith('..' + path.sep))
    throw Error('Fresh external D: output root required outside source project');
  if (await fs.stat(parent).then(s => !s.isDirectory()).catch(() => true)) throw Error('Existing output parent directory required');
  if (typeof options.sourceRunId !== 'string' || !options.sourceRunId.trim()) throw Error('Writer run identity required');
  if (await fs.stat(outputRoot).then(() => true).catch(() => false)) throw Error('Snapshot output already exists');
  const initial = rows(await inventory(sourceRoot));
  const manifest = manifestName(initial);
  const beforeCopy = rows(await inventory(sourceRoot));
  if (!sameRows(initial, beforeCopy)) throw Error('Source project changed before snapshot copy');
  const staging = path.join(parent, '.e5-snapshot-' + crypto.randomUUID());
  const stagedProject = path.join(staging, 'project');
  try {
    await fs.mkdir(staging, {recursive: false});
    await copyFiles(sourceRoot, stagedProject, initial);
    const copied = rows(await inventory(stagedProject));
    const afterCopy = rows(await inventory(sourceRoot));
    if (!sameRows(initial, copied) || !sameRows(initial, afterCopy)) throw Error('Snapshot copy or source changed during sealing');
    const digest = inventoryHash(copied);
    const seal: E5SnapshotSeal = {schema_version: 1, kind: 'e5-complete-project-snapshot', state: 'byte-snapshot-sealed-candidate',
      snapshot_id: crypto.randomUUID(), source_run_id: options.sourceRunId, project_manifest: manifest, project_root: 'project',
      inventory: copied, inventory_sha256: digest, root_sha256: digest, created_at: new Date().toISOString(),
      limitations: ['Candidate byte snapshot only. Writer process-tree exit must be independently authenticated before use.',
        'Does not authenticate project revision or prove engineering/electrical correctness.',
        'Filesystem ACL immutability and hostile concurrent writers are not certified.']};
    await fs.writeFile(path.join(staging, 'snapshot-seal.json'), JSON.stringify(seal, null, 2) + '\n', {flag: 'wx'});
    await fs.rename(staging, outputRoot);
    return {...seal, project_root: path.join(outputRoot, 'project'), seal_path: path.join(outputRoot, 'snapshot-seal.json')};
  } catch (error) {
    await fs.rm(staging, {recursive: true, force: true});
    throw error;
  }
}

export async function verifyE5Snapshot(seal: E5SnapshotSeal & {project_root: string}) {
  if (!seal || seal.schema_version !== 1 || seal.kind !== 'e5-complete-project-snapshot' || seal.state !== 'byte-snapshot-sealed-candidate' ||
      !/^[a-f0-9-]{36}$/.test(seal.snapshot_id) || typeof seal.source_run_id !== 'string' || !seal.source_run_id.trim() ||
      typeof seal.project_manifest !== 'string' || !/^[a-f0-9]{64}$/.test(seal.root_sha256) ||
      !/^[a-f0-9]{64}$/.test(seal.inventory_sha256) || inventoryHash(seal.inventory) !== seal.inventory_sha256 || seal.root_sha256 !== seal.inventory_sha256)
    throw Error('Snapshot seal contract invalid');
  validateInventory(seal.inventory);
  const root = await canonicalD(seal.project_root), observed = rows(await inventory(root));
  if (!sameRows(observed, seal.inventory) || manifestName(observed) !== seal.project_manifest) throw Error('Snapshot bytes or manifest mismatch');
  return {verified: true, run_id: seal.source_run_id, snapshot_id: seal.snapshot_id, root_sha256: seal.root_sha256, evidence_id: 'local-byte-recomputation:' + seal.snapshot_id, file_count: observed.length,
    evidence_trust: 'local-byte-consistency-only', engineering_verified: false};
}

export async function copyVerifiedE5Snapshot(options: {seal: E5SnapshotSeal & {project_root: string}; outputRoot: string}) {
  const verified = await verifyE5Snapshot(options.seal);
  const sourceRoot = await canonicalD(options.seal.project_root), parent = await canonicalD(path.dirname(path.resolve(options.outputRoot))), outputRoot = path.resolve(options.outputRoot);
  if (!/^D:\\/i.test(outputRoot) || outputRoot.toLowerCase() === sourceRoot.toLowerCase() ||
      path.relative(sourceRoot, outputRoot) === '' || !path.relative(sourceRoot, outputRoot).startsWith('..' + path.sep) ||
      (path.relative(sourceRoot, path.dirname(outputRoot)) !== '' && !path.relative(sourceRoot, path.dirname(outputRoot)).startsWith('..' + path.sep)))
    throw Error('Fresh external D: reader-copy root required');
  if (await fs.stat(outputRoot).then(() => true).catch(() => false)) throw Error('Reader input copy output already exists');
  const staging = path.join(parent, '.e5-reader-copy-' + crypto.randomUUID()), destination = path.join(staging, 'project');
  try {
    await fs.mkdir(staging, {recursive: false});
    await copyFiles(sourceRoot, destination, options.seal.inventory);
    const copyRows = rows(await inventory(destination)), sourceRows = rows(await inventory(sourceRoot));
    if (!sameRows(copyRows, options.seal.inventory) || !sameRows(sourceRows, options.seal.inventory)) throw Error('Reader copy differs from sealed snapshot');
    const copy = {schema_version: 1, kind: 'e5-reader-input-copy', state: 'byte-copy-verified-candidate', source_snapshot_id: options.seal.snapshot_id,
      source_root_sha256: options.seal.root_sha256, copy_root_sha256: inventoryHash(copyRows), inventory: copyRows, inventory_sha256: inventoryHash(copyRows),
      evidence_trust: 'local-byte-consistency-only', engineering_verified: false};
    await fs.writeFile(path.join(staging, 'reader-copy.json'), JSON.stringify(copy, null, 2) + '\n', {flag: 'wx'});
    await fs.rename(staging, outputRoot);
    return {...copy, project_root: path.join(outputRoot, 'project'), receipt_path: path.join(outputRoot, 'reader-copy.json'), source_snapshot_verified: verified.verified};
  } catch (error) {
    await fs.rm(staging, {recursive: true, force: true});
    throw error;
  }
}
