import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {validateOwnedE5CoordinatorRequest,readOwnedE5CoordinatorRequest,verifyE5CoordinatorProjectFiles,runOwnedE5Coordinator} from '../build/owned-e5-coordinator.js';
import {observeOwnedProjectFiles} from '../build/owned-host-probe.cjs';

const request=()=>({schema_version:1,kind:'owned-e5-coordinator-request',source_root:'D:\\fixtures\\source',output_root:'D:\\runs\\fresh',
  runtime_root:'D:\\runtime\\app',runner_path:'D:\\tools\\e5_job_runner.exe',executable_sha256:'a'.repeat(64),bootstrap_sha256:'b'.repeat(64),
  manifest_name:'P.eprj3',board_uuid:'c'.repeat(16),page_uuid:'d'.repeat(32),timeout_ms:180000});
const digest=raw=>crypto.createHash('sha256').update(raw).digest('hex');
const before=()=>new Map([['P.eprj3',Buffer.from('manifest')],['sch/P1.esch2',Buffer.from('before')]]);
const after=()=>new Map([['P.eprj3',Buffer.from('manifest')],['sch/P1.esch2',Buffer.from('saved')]]);

test('coordinator request is fixed scalar data and frozen independently of input', {skip:process.platform!=='win32'},()=>{
  const input=request(),validated=validateOwnedE5CoordinatorRequest(input);
  assert.ok(Object.isFrozen(validated));assert.deepEqual(validated,input);assert.notEqual(validated,input);
  input.source_root='C:\\wrong';assert.equal(validated.source_root,'D:\\fixtures\\source');
  for(const mutate of [
    v=>{v.command='anything';},v=>{v.verified=true;},v=>{v.env={NODE_OPTIONS:'bad'};},
    v=>{v.runner_path='C:\\tools\\runner.exe';},v=>{v.source_root='D:\\fixtures\\x\\..\\source';},
    v=>{v.output_root=v.source_root;},v=>{v.output_root=v.source_root+'\\child';},
    v=>{v.output_root='D:\\runtime';},v=>{v.timeout_ms=Infinity;},v=>{v.timeout_ms=9999;},
    v=>{v.page_uuid+='\n';},v=>{v.bootstrap_sha256+='\n';},v=>{delete v.board_uuid;},
  ]){const invalid=request();mutate(invalid);assert.throws(()=>validateOwnedE5CoordinatorRequest(invalid));}
});

test('coordinator compares actual saved bytes and preserves read-only reader failure',()=>{
  const left=before(),right=after();
  const writer=observeOwnedProjectFiles(left,right,'e5-writer').observation;
  assert.equal(verifyE5CoordinatorProjectFiles(writer,left,right,true).project_bytes_unchanged,false);
  assert.throws(()=>verifyE5CoordinatorProjectFiles(writer,left,right,false),/disagrees/);
  const reader=observeOwnedProjectFiles(right,right,'project-export').observation;
  assert.equal(verifyE5CoordinatorProjectFiles(reader,right,right,false).project_bytes_unchanged,true);
  for(const mutate of [
    v=>{v.project_files.after[1].sha256=digest('substitution');},v=>{v.project_files.before[1].bytes++;},
    v=>{v.project_files.after.push({...v.project_files.after[1]});},v=>{v.project_bytes_unchanged=true;},
    v=>{v.e5_writer_file_changes.changed=[];},v=>{v.project_files.after[0].bytes='8';},
  ]){const bad=structuredClone(writer);mutate(bad);assert.throws(()=>verifyE5CoordinatorProjectFiles(bad,left,right,true));}
});

test('coordinator strict request reader refuses duplicate members and invalid UTF-8', {skip:process.platform!=='win32'},async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'e5-coordinator-request-'));
  const file=path.join(dir,'request.json');
  try{
    await fs.writeFile(file,JSON.stringify(request()));assert.deepEqual(await readOwnedE5CoordinatorRequest(file),request());
    for(const raw of [Buffer.from('{"kind":"x","ki\\u006ed":"y"}'),Buffer.from('\ufeff'+JSON.stringify(request())),
      Buffer.concat([Buffer.from(JSON.stringify(request())),Buffer.from([0xff])]),Buffer.alloc(16385,32)]){
      await fs.writeFile(file,raw);await assert.rejects(readOwnedE5CoordinatorRequest(file));
    }
  }finally{await fs.rm(dir,{recursive:true,force:true});}
});

test('production coordinator blocks unpinned runtime before any native host launch or snapshot', {skip:process.platform!=='win32'},async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'e5-coordinator-runtime-'));
  const source=path.join(dir,'source'),runtime=path.join(dir,'runtime'),output=path.join(dir,'output'),runner=path.join(dir,'runner.exe');
  await fs.mkdir(source);await fs.mkdir(path.join(runtime,'resources','app'),{recursive:true});
  await fs.mkdir(path.join(runtime,'resources','jlceda-host-engine'),{recursive:true});
  await fs.writeFile(path.join(source,'P.eprj3'),'original-private-input');
  await fs.writeFile(path.join(runtime,'lceda-pro.exe'),'not-a-host');await fs.writeFile(runner,'not-a-runner');
  await fs.writeFile(path.join(runtime,'resources','app','probe-built.cjs'),'not-the-reviewed-bootstrap');
  await fs.writeFile(path.join(runtime,'resources','jlceda-host-engine','app.js'),'not-the-pinned-engine');
  try{
    const result=await runOwnedE5Coordinator({...request(),source_root:source,output_root:output,runtime_root:runtime,runner_path:runner});
    assert.equal(result.state,'blocked');assert.equal(result.engineering_verified,false);assert.match(result.error,/runtime .*identity mismatch/);
    assert.equal(result.writer,undefined);assert.equal(result.saved_snapshot,undefined);assert.equal(result.reader,undefined);
    assert.deepEqual(await fs.readdir(output),['coordinator-result.json']);
    assert.equal(await fs.readFile(path.join(source,'P.eprj3'),'utf8'),'original-private-input');
    await assert.rejects(fs.stat(path.join(dir,'.e5-coordinator.lock')),error=>error.code==='ENOENT');
    await assert.rejects(runOwnedE5Coordinator({...request(),source_root:source,output_root:output,runtime_root:runtime,runner_path:runner}),/EEXIST/);
  }finally{await fs.rm(dir,{recursive:true,force:true});}
});

test('fixed coordinator CLI rejects unknown arguments without creating artifacts',()=>{
  const cli=fileURLToPath(new URL('../build/owned-e5-coordinator-cli.js',import.meta.url));
  const result=spawnSync(process.execPath,[cli,'--command','arbitrary'],{encoding:'utf8',windowsHide:true,timeout:10000});
  assert.equal(result.status,1);assert.match(result.stderr,/Usage:/);assert.equal(result.stdout,'');
});
