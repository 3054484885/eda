import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {dirname,join,resolve,parse} from 'node:path';
import {mkdir,readFile,writeFile,rm} from 'node:fs/promises';

const here=dirname(fileURLToPath(import.meta.url));
const root=resolve(here,'../../..');
const output=join(root,'.runtime/eext-intake');
const stage=join(output,'staging');
const names=['eda-source-intake.eext','host-bundle.js','build-receipt.json'];
const dPath=value=>typeof value==='string'&&parse(resolve(value)).root.toLowerCase()==='d:\\';
if(!dPath(root)||!['TEMP','TMP','TMPDIR','PYTHONPYCACHEPREFIX','npm_config_cache'].every(key=>dPath(process.env[key])))
  throw Error('Load scripts/project-env.ps1 in this process before building; all project outputs must stay on D:.');
const run=(executable,args)=>{
  const result=spawnSync(executable,args,{cwd:root,env:process.env,encoding:'utf8',windowsHide:true,maxBuffer:1024*1024});
  if(result.error)throw result.error;
  if(result.status!==0)throw Error(`${executable} failed (${result.status})\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
};
// Preserve the upstream algorithm verbatim; remove only its optional Node/module adapters.
// Each splice is pinned to the exact published source bytes and fails closed on drift.
async function browserSha256(){
  const vendor=await readFile(join(here,'third_party/js-sha256/sha256.js'));
  const license=await readFile(join(here,'third_party/js-sha256/LICENSE.txt'),'utf8');
  if(createHash('sha256').update(vendor).digest('hex')!=='2db6c8e554fbee14672368a0d7551a8ddd841ee96c91526eb7987a0179cfc717'||
    createHash('sha256').update(license).digest('hex')!=='0fea2e0cffe72ee17adc25c42e55daf5c87c6e9cd5b3362ee4213890bda0ee7c')throw Error('Pinned SHA-256 dependency bytes changed');
  let source=vendor.toString('utf8').replaceAll('\r\n','\n');
  const splice=(start,end,replacement)=>{
    const first=source.indexOf(start),last=source.indexOf(end,first+start.length);
    if(first<0||last<0||source.indexOf(start,first+start.length)>=0)throw Error('Pinned browser adapter markers changed');
    source=source.slice(0,first)+replacement+source.slice(last);
  };
  splice('  var WINDOW =', '  var ARRAY_BUFFER =', '  var root = {};\n');
  const nodeCall='    if (NODE_JS) {\n      method = nodeWrap(method, is224);\n    }\n';
  if(!source.includes(nodeCall))throw Error('Pinned Node adapter call changed');
  source=source.replace(nodeCall,'');
  splice('  var nodeWrap = function', '  var createHmacOutputMethod =', '');
  const footer=source.indexOf('  if (COMMON_JS) {');
  if(footer<0||source.indexOf('  if (COMMON_JS) {',footer+1)>=0||!source.endsWith('})();\n'))throw Error('Pinned module footer changed');
  source=source.slice(0,footer)+'  return exports.sha256;\n})();\n';
  source=source.replace('(function () {','var sourceIntakeSha256 = (function () {');
  if(/\brequire\s*\(|\bprocess\.|node:|\bBuffer\b|\beval\s*\(|\bFunction\s*\(/u.test(source))throw Error('Browser hash adapter retained a Node/execution primitive');
  return '/* js-sha256 0.11.1: upstream MIT license\n'+license+'\n*/\n'+source;
}
await mkdir(output,{recursive:true});
await mkdir(stage); // A stale staging directory is an explicit cleanup problem, not reusable input.
try{
  for(const name of names)await rm(join(output,name),{force:true});
  const compiler=join(root,'adapters/jlceda/node_modules/typescript/bin/tsc');
  const compilerVersion=run(process.execPath,[compiler,'--version']).trim();
  if(compilerVersion!=='Version 5.9.3')throw Error('Unexpected compiler version: '+compilerVersion);
  run(process.execPath,[compiler,'--project',join(here,'tsconfig.json'),'--outDir',stage]);
  const compiled=await readFile(join(stage,'index.js'),'utf8');
  const readback=await readFile(join(stage,'source-readback.js'),'utf8');
  if(/\brequire\s*\(|\bprocess\.|node:|\bBuffer\b|\beval\s*\(|\bFunction\s*\(/u.test(compiled+'\n'+readback))
    throw Error('Browser bundle contains an unsupported execution or Node primitive.');
  if(/[A-Z]:\\(?:Users|eda agent)\\/iu.test(compiled+'\n'+readback))throw Error('Bundle contains a private local path.');
  const hashProvider=await browserSha256();
  const bundle='var edaEsbuildExportName = (function () {\n'+hashProvider+
    '\nvar sourceReadbackModule = (function () {\nvar exports = {};\n'+readback+'\nreturn exports;\n})();\n'+
    'var exports = {};\n'+compiled+'\nreturn exports;\n})();\n';
  await writeFile(join(output,'host-bundle.js'),bundle,'utf8');
  const packed=JSON.parse(run('python',[join(here,'package.py'),join(here,'extension.json'),join(output,'host-bundle.js'),join(output,'eda-source-intake.eext')]));
  const manifest=JSON.parse(await readFile(join(here,'extension.json'),'utf8'));
  if(manifest.entry!=='./dist/index'||manifest.headerMenus.home[0].menuItems[0].registerFn!=='intakeSource')throw Error('Unexpected extension entry contract.');
  if(manifest.engines?.eda!=='~3.2.0'||manifest.categories!=='Project'||manifest.images!==undefined||!/^[a-z0-9]{32}$/u.test(manifest.uuid))
    throw Error('Manifest differs from the reviewed engine, category, image or UUID contract.');
  if(manifest.version!=='0.4.1'||manifest.activationEvents?.onStartupFinished!==true||!compiled.includes('exports.activate = activate;')||!compiled.includes('exports.deactivate = deactivate;')||manifest.headerMenus.home[0].menuItems[1]?.registerFn!=='startBackgroundWorker')
    throw Error('Background activation exports/version differ from the reviewed contract.');
  if(manifest.headerMenus.schematic?.[0]?.menuItems?.[0]?.registerFn!=='readbackSource'||
    manifest.headerMenus.sch!==undefined||
    manifest.headerMenus.home.some(menu=>menu.menuItems?.some(item=>item.registerFn==='readbackSource'))||
    !compiled.includes('exports.readbackSource = readbackSource;'))
    throw Error('Fixed source readback must be reachable in the active schematic, not the home page.');
  const menuIds=new Set();
  for(const menus of Object.values(manifest.headerMenus))for(const menu of menus)for(const item of [menu,...(menu.menuItems??[])]){
    if(typeof item.id!=='string'||!item.id||menuIds.has(item.id))throw Error('Header menu IDs must be globally unique.');
    menuIds.add(item.id);
  }
  const provenance=JSON.parse(await readFile(join(here,'provenance.json'),'utf8'));
  const receipt={schema_version:1,kind:'eda-source-intake-build-receipt',extension_version:manifest.version,compiler:compilerVersion,
    official_sdk_build:false,upstream_commit_pin:provenance.bundling_contract.sdk_commit,global_name:'edaEsbuildExportName',menu_export:'intakeSource',
    readback_menu_environment:'schematic',readback_menu_export:'readbackSource',
    bundle_sha256:createHash('sha256').update(bundle).digest('hex'),...packed,engineering_verified:false};
  await writeFile(join(output,'build-receipt.json'),JSON.stringify(receipt,null,2)+'\n','utf8');
  console.log(JSON.stringify(receipt,null,2));
}catch(error){
  for(const name of names)await rm(join(output,name),{force:true});
  throw error;
}finally{
  await rm(stage,{recursive:true,force:true});
}
