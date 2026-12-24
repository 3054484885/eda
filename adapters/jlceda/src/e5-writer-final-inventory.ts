/** Post-exit byte observation shared by the E5 PowerShell launcher and coordinator.
 * Sidecars and local hashes are candidate evidence, never authenticated OS/EDA authority.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {inventory} from './project-inventory.js';
import {parseStrictJson, requireDPath} from './probe.js';

interface FileRow {path: string; bytes: number; sha256: string}
export interface E5WriterFinalInventory {
  schema_version: 1;
  kind: 'e5-writer-final-inventory';
  state: 'post-exit-byte-observation-candidate';
  run_id: string;
  pid: number;
  project_root: 'input/project';
  input_inventory_sha256: string;
  inventory: FileRow[];
  inventory_sha256: string;
  writer_exit_observed_at: string;
  observed_at: string;
}
const hash = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');
const object = (value: unknown): value is Record<string, any> => value !== null && typeof value === 'object' && !Array.isArray(value);
const sha = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/u.test(value) && !/[\r\n]/u.test(value);
const ordinal = (a: FileRow, b: FileRow) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
const digest = (rows: FileRow[]) => hash(JSON.stringify(rows));
function rows(value: unknown): FileRow[] {
  if (!Array.isArray(value) || !value.length || value.length > 512) throw Error('E5 final inventory coverage invalid');
  const seen = new Set<string>();
  let total = 0;
  const result = value.map(row => {
    if (!object(row) || Object.keys(row).length !== 3 || !['path','bytes','sha256'].every(k => Object.hasOwn(row,k)) ||
        typeof row.path !== 'string' || !row.path || /[\\:\u0000-\u001f\u007f]/u.test(row.path) ||
        row.path.split('/').some((part: string) => !part || part === '.' || part === '..') ||
        !Number.isSafeInteger(row.bytes) || row.bytes < 0 || !sha(row.sha256) || seen.has(row.path.toLowerCase()))
      throw Error('E5 final inventory row invalid or ambiguous');
    seen.add(row.path.toLowerCase()); total += row.bytes;
    if (total > 128*1024*1024) throw Error('E5 final inventory byte budget exceeded');
    return {path:row.path as string,bytes:row.bytes as number,sha256:row.sha256};
  }).sort(ordinal);
  if (result.filter(row => row.path.toLowerCase().endsWith('.eprj3')).length !== 1)
    throw Error('E5 final inventory must retain exactly one complete EPRJ3 manifest');
  return result;
}
async function canonical(location: string, directory: boolean) {
  const resolved = path.resolve(requireDPath(location));
  const actual = await fs.realpath(resolved), stat = await fs.lstat(resolved);
  if (actual.toLowerCase() !== resolved.toLowerCase() || stat.isSymbolicLink() ||
      (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1))
    throw Error('Canonical unlinked D: evidence required');
  return resolved;
}
function instant(value: unknown): number {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,7})?(?:Z|[+-]\d\d:\d\d)$/u.test(value) || /[\r\n]/u.test(value))
    throw Error('E5 final inventory timestamp invalid');
  const stamp = Date.parse(value);
  if (!Number.isFinite(stamp)) throw Error('E5 final inventory timestamp invalid');
  return stamp;
}

export async function writeE5WriterFinalInventory(writerRunRoot: string): Promise<{receipt:E5WriterFinalInventory;receipt_path:string}> {
  const root = await canonical(writerRunRoot,true);
  const projectRoot = await canonical(path.join(root,'input','project'),true);
  const captured = new Map<string,Buffer>();
  const read = async (name: string) => {
    const file = await canonical(path.join(root,name),false), stat = await fs.stat(file);
    if (stat.size < 2 || stat.size > 2*1024*1024) throw Error('E5 final inventory sidecar byte budget invalid');
    const raw = await fs.readFile(file);
    if (raw.length !== stat.size) throw Error('E5 sidecar changed during read');
    const text = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(raw);
    if (text.charCodeAt(0) === 0xfeff) throw Error('E5 final inventory sidecar BOM unsupported');
    const value = parseStrictJson(text);
    if (!object(value)) throw Error('E5 final inventory sidecar must be an object');
    captured.set(name,raw); return value;
  };
  const launch = await read('launch.json'), lifecycle = await read('lifecycle-observation.json'), probe = await read('probe-result.json');
  if (typeof launch.supervisor_run_id !== 'string' || !/^[a-z0-9](?:[a-z0-9-]{0,126}[a-z0-9])?$/u.test(launch.supervisor_run_id) ||
      /[\r\n]/u.test(launch.supervisor_run_id) || !Number.isSafeInteger(launch.pid) || launch.pid < 1 || !sha(launch.inventory_sha256))
    throw Error('E5 final inventory launch identity invalid');
  if (lifecycle.supervisor_run_id !== launch.supervisor_run_id || lifecycle.pid !== launch.pid || lifecycle.exited !== true ||
      lifecycle.exit_code !== 0 || !Array.isArray(lifecycle.possible_residual_pids) || lifecycle.possible_residual_pids.length || lifecycle.census_error !== null)
    throw Error('E5 writer exit observation missing or inconsistent');
  if (probe.supervisor_run_id !== launch.supervisor_run_id || probe.pid !== launch.pid || probe.mode !== 'e5-writer' ||
      probe.status !== 'probe-operations-returned' || probe.design_write !== 'save-close-host-candidate' ||
      probe.e5_writer_lifecycle?.state !== 'tab-closed-process-exit-pending' || probe.e5_writer_lifecycle.engineering_verified !== false ||
      probe.e5_writer_lifecycle.fresh_process_verified !== false || probe.scoped_page_preflight?.inventory_sha256 !== launch.inventory_sha256)
    throw Error('E5 writer host observation identity invalid');
  const before = rows(probe.project_files?.before), after = rows(probe.project_files?.after);
  if (digest(before) !== launch.inventory_sha256) throw Error('E5 writer input inventory mismatch');
  const files = await inventory(projectRoot);
  for (const name of files.keys()) await canonical(path.join(projectRoot,...name.split('/')),false);
  const actual = rows([...files].map(([name,bytes]) => ({path:name,bytes:bytes.length,sha256:hash(bytes)})));
  if (JSON.stringify(actual) !== JSON.stringify(after)) throw Error('E5 writer final bytes disagree with host after inventory');
  const unchanged = digest(before) === digest(actual);
  if (typeof probe.project_bytes_unchanged !== 'boolean' || probe.project_bytes_unchanged !== unchanged)
    throw Error('E5 writer change flag disagrees with final bytes');
  const observedAt = new Date().toISOString();
  if (instant(launch.started_utc) > instant(lifecycle.observed_utc) || instant(lifecycle.observed_utc) > instant(observedAt))
    throw Error('E5 writer exit/final inventory ordering invalid');
  for (const [name,raw] of captured) {
    await canonical(path.join(root,name),false);
    if (!(await fs.readFile(path.join(root,name))).equals(raw)) throw Error('E5 sidecar changed during final inventory observation');
  }
  const receipt:E5WriterFinalInventory = {schema_version:1,kind:'e5-writer-final-inventory',state:'post-exit-byte-observation-candidate',
    run_id:launch.supervisor_run_id,pid:launch.pid,project_root:'input/project',input_inventory_sha256:launch.inventory_sha256,
    inventory:actual,inventory_sha256:digest(actual),writer_exit_observed_at:lifecycle.observed_utc,observed_at:observedAt};
  const receiptPath = path.join(root,'final-project-inventory.json');
  await fs.writeFile(receiptPath,JSON.stringify(receipt,null,2)+'\n',{flag:'wx'});
  return {receipt,receipt_path:receiptPath};
}
