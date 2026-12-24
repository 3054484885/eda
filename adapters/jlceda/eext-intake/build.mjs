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
await mkdir(output,{recursive:true});
await mkdir(stage); // A stale staging directory is an explicit cleanup problem, not reusable input.
try{
  for(const name of names)await rm(join(output,name),{force:true});
  const compiler=join(root,'adapters/jlceda/node_modules/typescript/bin/tsc');
  const compilerVersion=run(process.execPath,[compiler,'--version']).trim();
  if(compilerVersion!=='Version 5.9.3')throw Error('Unexpected compiler version: '+compilerVersion);
  run(process.execPath,[compiler,'--project',join(here,'tsconfig.json'),'--outDir',stage]);
  const compiled=await readFile(join(stage,'index.js'),'utf8');
  if(/\brequire\s*\(|\bprocess\.|node:|\bBuffer\b|\beval\s*\(|\bFunction\s*\(/u.test(compiled))
    throw Error('Browser bundle contains an unsupported execution or Node primitive.');
  if(/[A-Z]:\\(?:Users|eda agent)\\/iu.test(compiled))throw Error('Bundle contains a private local path.');
  const bundle='var edaEsbuildExportName = (function () {\nvar exports = {};\n'+compiled+'\nreturn exports;\n})();\n';
  await writeFile(join(output,'host-bundle.js'),bundle,'utf8');
  const packed=JSON.parse(run('python',[join(here,'package.py'),join(here,'extension.json'),join(output,'host-bundle.js'),join(output,'eda-source-intake.eext')]));
  const manifest=JSON.parse(await readFile(join(here,'extension.json'),'utf8'));
  if(manifest.entry!=='./dist/index'||manifest.headerMenus.home[0].menuItems[0].registerFn!=='intakeSource')throw Error('Unexpected extension entry contract.');
  if(manifest.engines?.eda!=='~3.2.0'||manifest.categories!=='Project'||manifest.images!==undefined||!/^[a-z0-9]{32}$/u.test(manifest.uuid))
    throw Error('Manifest differs from the reviewed engine, category, image or UUID contract.');
  if(manifest.version!=='0.2.0'||manifest.activationEvents?.onStartupFinished!==true||!compiled.includes('exports.activate = activate;')||!compiled.includes('exports.deactivate = deactivate;'))
    throw Error('Background activation exports/version differ from the reviewed contract.');
  const provenance=JSON.parse(await readFile(join(here,'provenance.json'),'utf8'));
  const receipt={schema_version:1,kind:'eda-source-intake-build-receipt',extension_version:manifest.version,compiler:compilerVersion,
    official_sdk_build:false,upstream_commit_pin:provenance.bundling_contract.sdk_commit,global_name:'edaEsbuildExportName',menu_export:'intakeSource',
    bundle_sha256:createHash('sha256').update(bundle).digest('hex'),...packed,engineering_verified:false};
  await writeFile(join(output,'build-receipt.json'),JSON.stringify(receipt,null,2)+'\n','utf8');
  console.log(JSON.stringify(receipt,null,2));
}catch(error){
  for(const name of names)await rm(join(output,name),{force:true});
  throw error;
}finally{
  await rm(stage,{recursive:true,force:true});
}
