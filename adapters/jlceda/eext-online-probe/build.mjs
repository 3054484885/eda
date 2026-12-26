import {execFileSync} from 'node:child_process';
import {readFile, mkdir, mkdtemp, writeFile, unlink, rmdir, realpath} from 'node:fs/promises';
import {dirname, join, resolve, parse} from 'node:path';
import {fileURLToPath} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
const d = p => typeof p === 'string' && parse(p).root.toLowerCase() === 'd:\\';
const envKeys = ['TEMP', 'TMP', 'TMPDIR', 'PYTHONPYCACHEPREFIX', 'npm_config_cache'];
if (!d(root) || !envKeys.every(key => d(process.env[key]))) throw Error('Load scripts/project-env.ps1 first');
const output = join(root, '.runtime', 'eext-online-probe');
await mkdir(output, {recursive: true});
if ((await realpath(output)).toLowerCase() !== output.toLowerCase()) throw Error('Unexpected output location');
const stage = await mkdtemp(join(output, 'build-'));
const run = (exe, args) => execFileSync(exe, args, {cwd: root, encoding: 'utf8', windowsHide: true});
try {
  const compiler = join(here, '../node_modules/typescript/bin/tsc');
  if (run(process.execPath, [compiler, '--version']).trim() !== 'Version 5.9.3') throw Error('Unexpected TypeScript version');
  run(process.execPath, [compiler, '--target', 'ES2022', '--module', 'commonjs', '--strict', '--noEmitOnError',
    '--skipLibCheck', '--outDir', stage, join(here, 'src/index.ts')]);
  const compiled = await readFile(join(stage, 'eext-online-probe/src/index.js'), 'utf8');
  const contract = await readFile(join(stage, 'src/browser-pins.js'), 'utf8');
  if (/\brequire\s*\(|\bprocess\.|node:|\bBuffer\b|\beval\s*\(|\bFunction\s*\(/u.test(compiled+'\n'+contract))
    throw Error('Browser bundle requires an unsupported primitive');
  const wrap = body => '(function () {\nvar exports = {};\n'+body+'\nreturn exports;\n})();\n';
  const bundle = 'var edaEsbuildExportName = '+wrap('const shared = '+wrap(contract)+compiled);
  const source = join(stage, 'bundle.js');
  await writeFile(source, bundle, {flag: 'wx'});
  const pack = join(stage, 'probe.eext');
  const printed = run('python', [join(here, '../eext-intake/package.py'), join(here, 'extension.json'), source, pack]);
  await writeFile(join(output, 'eda-online-context-probe.eext'), await readFile(pack));
  console.log(printed.trim());
} finally {
  for (const name of ['eext-online-probe/src/index.js', 'src/browser-pins.js', 'bundle.js', 'probe.eext']) {
    try { await unlink(join(stage, name)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  for (const name of ['eext-online-probe/src','eext-online-probe','src','']) {
    try { await rmdir(join(stage,name)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}
