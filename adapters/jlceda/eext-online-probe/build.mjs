import {execFileSync} from 'node:child_process';
import {readFile, mkdir, mkdtemp, writeFile, unlink, rmdir, realpath} from 'node:fs/promises';
import {dirname, join, resolve, parse} from 'node:path';
import {fileURLToPath} from 'node:url';
import {sharedChecks} from '../build-online-check.mjs';
import ts from 'typescript';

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
  const entry=join(here,'src/index.ts');
  run(process.execPath,[join(here,'../node_modules/typescript/bin/tsc'),'--target','ES2022','--module','NodeNext',
    '--strict','--noEmit','--skipLibCheck','--typeRoots',join(here,'../node_modules/@types'),entry]);
  const compiled=ts.transpileModule(await readFile(entry,'utf8'),{compilerOptions:{
    module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,newLine:ts.NewLineKind.LineFeed}}).outputText;
  const contract=sharedChecks()+"const shared=lookup('./browser-pins.js'), checks=lookup('./browser-compare.js'), sources=lookup('./browser-source.js');\n";
  if (/\brequire\s*\(|\bprocess\.|node:|\bBuffer\b|\beval\s*\(|\bFunction\s*\(/u.test(compiled+'\n'+contract))
    throw Error('Browser bundle requires an unsupported primitive');
  const wrap = body => '(function () {\nvar exports = {};\n'+body+'\nreturn exports;\n})();\n';
  const bundle = 'var edaEsbuildExportName = '+wrap(contract+compiled);
  const source = join(stage, 'bundle.js');
  await writeFile(source, bundle, {flag: 'wx'});
  const pack = join(stage, 'probe.eext');
  const printed = run('python', [join(here, '../eext-intake/package.py'), join(here, 'extension.json'), source, pack]);
  await writeFile(join(output, 'eda-online-context-probe.eext'), await readFile(pack));
  console.log(printed.trim());
} finally {
  for (const name of ['bundle.js', 'probe.eext']) {
    try { await unlink(join(stage, name)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  await rmdir(stage);
}
