// Known events for calibrating an independent Windows collector, not evidence of confinement.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, realpathSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [directory, depth = '0', suppliedId, ...extra] = process.argv.slice(2);
const isD = p => typeof p === 'string' && /^D:\\[^:]*$/iu.test(p);
if (process.platform !== 'win32' || !isD(directory) || extra.length || !['0', '1', '2'].includes(depth) ||
    (depth === '0' ? suppliedId !== undefined : !/^[\da-f-]{36}$/u.test(suppliedId ?? ''))) {
  throw new Error('Use an existing absolute D-drive directory on Windows');
}
const base = realpathSync.native(directory);
if (!isD(base)) throw new Error('Resolved test directory must be on D:');
const id = suppliedId ?? randomUUID();
const root = join(base, `e1-canary-${id}`);
if (depth === '0') mkdirSync(root);
if (realpathSync.native(root).toLowerCase() !== root.toLowerCase()) throw new Error('Run directory redirected');
const from = join(root, `${depth}.tmp`), to = join(root, `${depth}.marker`);
const event = { depth: Number(depth), pid: process.pid, ppid: process.ppid, started: new Date().toISOString(), from, to };
writeFileSync(from, id, { flag: 'wx' });
renameSync(from, to);
if (readFileSync(to, 'utf8') !== id) throw new Error('Sentinel readback differs');
unlinkSync(to);
if (depth !== '2') {
  const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), base, `${Number(depth) + 1}`, id], {
    cwd: root, encoding: 'utf8', shell: false, windowsHide: true, timeout: depth === '0' ? 20000 : 7000,
    env: { ...process.env, NODE_OPTIONS: '', NODE_DISABLE_COMPILE_CACHE: '1' },
  });
  if (child.error || child.status !== 0) throw new Error(`Canary child failed: ${child.error ?? child.stderr}`);
  event.child = JSON.parse(child.stdout);
  if (event.child.ppid !== event.pid || event.child.depth !== event.depth + 1) throw new Error('Unexpected process ancestry');
}
event.finished = new Date().toISOString();
process.stdout.write(`${JSON.stringify(depth === '0' ? { root, event, independent_capture: 'not-checked' } : event)}\n`);
