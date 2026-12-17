import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {launchOwnedAssembly} from '../build/owned-assembly-launch.js';
import {createOwnedChildEnvironment} from '../build/owned-child-environment.js';

test('formal launcher rejects non-D source before reserving output or starting host',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'assembly-launch-'));
 try {
  const out=path.join(root,'output');
  await assert.rejects(launchOwnedAssembly({sourceManifest:'C:/missing.eprj3',requestFile:root,runtimeRoot:root,outputRoot:out}),/D: path/);
  assert.equal(fs.existsSync(out),false);
 } finally {fs.rmSync(root,{recursive:true,force:true});}
});
test('formal launcher refuses existing output without modifying source or output',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'assembly-existing-'));
 try {
  const source=path.join(root,'source.eprj3'),req=path.join(root,'request.json'),out=path.join(root,'output');
  fs.writeFileSync(source,'original');fs.writeFileSync(req,'{}');fs.mkdirSync(out);fs.writeFileSync(path.join(out,'keep'),'keep');
  await assert.rejects(launchOwnedAssembly({sourceManifest:source,requestFile:req,runtimeRoot:root,outputRoot:out}),/Fresh output/);
  assert.equal(fs.readFileSync(source,'utf8'),'original');assert.equal(fs.readFileSync(path.join(out,'keep'),'utf8'),'keep');
 } finally {fs.rmSync(root,{recursive:true,force:true});}
});

test('owned child OS path roots are redirected under fresh D root without changing caller environment',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'owned-env-'));
 try {
  const base={HOME:'C:/Users/original',USERPROFILE:'C:/Users/original',APPDATA:'C:/Users/original/AppData/Roaming',LOCALAPPDATA:'C:/Users/original/AppData/Local',TEMP:'D:/parent/temp',TMP:'D:/parent/temp',NODE_OPTIONS:'--require C:/inject.cjs',NODE_PATH:'C:/node_modules',ELECTRON_RUN_AS_NODE:'1',EDA_OWNED_PROBE_ROOT:'C:/stale',eda_owned_mode:'stale'};
  const env=createOwnedChildEnvironment(root,base,{EDA_OWNED_PROBE_ROOT:root,home:'C:/attacker/home',APPDATA:'C:/attacker/appdata'});
  for(const key of ['HOME','USERPROFILE','APPDATA','LOCALAPPDATA','TEMP','TMP','TMPDIR']) assert.equal(path.relative(root,env[key]).startsWith('..'),false,key);
  assert.equal(env.HOME,env.USERPROFILE);assert.equal(env.TEMP,env.TMP);assert.equal(env.TMPDIR,env.TEMP);
  assert.equal(env.NODE_OPTIONS,undefined);assert.equal(env.NODE_PATH,undefined);assert.equal(env.ELECTRON_RUN_AS_NODE,undefined);assert.equal(env.EDA_OWNED_PROBE_ROOT,root);assert.equal(env.eda_owned_mode,undefined);
  assert.equal(base.HOME,'C:/Users/original');assert.equal(base.APPDATA,'C:/Users/original/AppData/Roaming');
  assert.equal(Object.keys(env).filter(key=>key.toLowerCase()==='home').length,1);
  assert.throws(()=>createOwnedChildEnvironment('C:/outside',base),/Owned child environment root must be on D:/);
 } finally {fs.rmSync(root,{recursive:true,force:true});}
});

test('formal launcher rejects non-D TEMP before reserving output',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'assembly-temp-'));
 const oldTemp=process.env.TEMP;
 const out=path.join(path.dirname(root),path.basename(root)+'-output');
 try {
  assert.match(root,/^D:\\/i,'test temporary root must be on D:');
  const source=path.join(root,'source.eprj3'),request=path.join(root,'request.json');
  fs.writeFileSync(source,'{}');fs.writeFileSync(request,'{}');
  process.env.TEMP='C:\\temp';
  await assert.rejects(launchOwnedAssembly({sourceManifest:source,requestFile:request,runtimeRoot:root,outputRoot:out}),/Load scripts/);
  assert.equal(fs.existsSync(out),false);
 } finally {
  if(oldTemp===undefined) delete process.env.TEMP; else process.env.TEMP=oldTemp;
  fs.rmSync(root,{recursive:true,force:true});
  fs.rmSync(out,{recursive:true,force:true});
 }
});
