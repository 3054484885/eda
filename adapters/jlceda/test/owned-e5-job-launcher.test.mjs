import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
const {runOwnedE5JobChild,runOwnedE5HostChild,E5_JOB_RUNNER_SHA256,validateE5JobRunnerReceipt,validateE5HostReceiptAgainstJob}=createRequire(import.meta.url)('../build/owned-e5-job-launcher.js');
import fs from 'node:fs/promises';
import {createHash} from 'node:crypto';
const adapterRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const runnerPath=path.join(adapterRoot,'build','e5_job_runner.exe');
const powershell=path.join(process.env.SystemRoot??'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
const execFileAsync=promisify(execFile);

test('E5 Job receipt validator rejects identity, precision, escape and residual-process drift',()=>{
 const base={kind:'e5-job-runner',state:'candidate',engineering_verified:false,runner_pid:100,runner_creation_filetime:'134425229342979811',
  root_pid:200,root_creation_filetime:'134425229342979812',job_limit_flags:0x2000,breakaway_ok_flag_set:false,silent_breakaway_ok_flag_set:false,
  assignment_complete:true,query_complete:true,active_process_count:0,exit_code:0};
 assert.equal(validateE5JobRunnerReceipt(base,100),true);
 for(const change of [v=>v.runner_pid=101,v=>v.root_pid=0,v=>v.root_creation_filetime='0',v=>v.root_creation_filetime='1'.repeat(21),
  v=>v.runner_creation_filetime=134425229342979811,v=>v.breakaway_ok_flag_set=true,v=>v.silent_breakaway_ok_flag_set=true,
  v=>v.active_process_count=1,v=>v.query_complete=false,v=>v.job_limit_flags=0,v=>v.exit_code=1.5]){
  const bad={...base};change(bad);assert.equal(validateE5JobRunnerReceipt(bad,100),false);
 }
 assert.equal(validateE5JobRunnerReceipt([],100),false);assert.equal(validateE5JobRunnerReceipt(base,0),false);
});

test('E5 host bridge PID must equal the exact Job root PID',()=>{
 const job={root_pid:321};
 const host={schema_version:1,kind:'owned-host-startup-probe',status:'probe-operations-returned',pid:321,mode:'fixture',host_started:true,engine_sha256:'a'.repeat(64),host_observation:{active_after_dispose:false}};
 assert.equal(validateE5HostReceiptAgainstJob(host,job,'fixture'),true);
 assert.equal(validateE5HostReceiptAgainstJob({...host,pid:322},job,'fixture'),false);
 assert.equal(validateE5HostReceiptAgainstJob({...host,mode:'other'},job,'fixture'),false);
 assert.equal(validateE5HostReceiptAgainstJob({...host,status:'failed'},job,'fixture'),false);
 assert.equal(validateE5HostReceiptAgainstJob({...host,host_observation:{active_after_dispose:true}},job,'fixture'),false);
 assert.equal(validateE5HostReceiptAgainstJob({...host,host_started:false},job,'fixture'),false);
 assert.equal(validateE5HostReceiptAgainstJob({...host,engine_sha256:'unknown'},job,'fixture'),false);
 const pathOnly={...host,mode:'paths-only',host_started:false,path_probe_scope:'configured-process-and-electron-paths-only',
  vendor_engine_loaded:false,data_directory_initialized:false,project_opened:false,daemon_used:false};
 assert.equal(validateE5HostReceiptAgainstJob(pathOnly,job,'paths-only'),true);
 assert.equal(validateE5HostReceiptAgainstJob({...pathOnly,vendor_engine_loaded:true},job,'paths-only'),false);
});

test('owned E5 launcher pins runner bytes and retains direct-child identity plus raw Job candidate', {skip:process.platform!=='win32'}, async()=>{
 const result=await runOwnedE5JobChild({runnerPath,executablePath:powershell,args:['-NoLogo','-NoProfile','-Command','exit 0']});
 assert.equal(result.state,'candidate');assert.equal(result.engineering_verified,false);assert.equal(result.evidence_trust,'direct-child-capture-candidate');
 assert.equal(result.runner_sha256,E5_JOB_RUNNER_SHA256);assert.ok(result.runner_pid>0);assert.equal(result.runner_exit_code,0);
 assert.equal(result.receipt.runner_pid,result.runner_pid);assert.equal(result.receipt.active_process_count,0);
 assert.equal(result.receipt.breakaway_ok_flag_set,false);assert.equal(result.receipt.silent_breakaway_ok_flag_set,false);
 assert.match(result.raw_stdout_utf8,/"kind":"e5-job-runner"/);
});

test('owned E5 host launcher binds fake host bridge PID to Job root and hashes raw receipt',{skip:process.platform!=='win32'},async()=>{
 const receiptPath=path.join(adapterRoot,'build','e5-host-receipt-'+process.pid+'.json');
 const executableSha256=createHash('sha256').update(await fs.readFile(powershell)).digest('hex');
 const ownedEnv={...process.env,HOME:path.join(adapterRoot,'build'),USERPROFILE:path.join(adapterRoot,'build'),APPDATA:path.join(adapterRoot,'build'),LOCALAPPDATA:path.join(adapterRoot,'build'),TEMP:path.join(adapterRoot,'build'),TMP:path.join(adapterRoot,'build'),TMPDIR:path.join(adapterRoot,'build')};
 const ownedRoot=path.join(adapterRoot,'build');
 const script=`$r='${receiptPath.replaceAll("'","''")}'; $x=@{schema_version=1;kind='owned-host-startup-probe';status='probe-operations-returned';pid=$PID;mode='fixture';host_started=$true;engine_sha256='${'a'.repeat(64)}';host_observation=@{active_after_dispose=$false}}; $x | ConvertTo-Json -Compress -Depth 5 | Set-Content -Encoding utf8 $r; Start-Sleep -Milliseconds 150`;
 try {
  const result=await runOwnedE5HostChild({runnerPath,executablePath:powershell,expectedExecutableSha256:executableSha256,args:['-NoLogo','-NoProfile','-Command',script],cwd:ownedRoot,env:ownedEnv,hostReceiptPath:receiptPath,expectedMode:'fixture'});
  assert.equal(result.state,'host-process-bound-candidate',result.error);assert.equal(result.engineering_verified,false);
  assert.equal(result.host_receipt.pid,result.job.receipt.root_pid);assert.match(result.host_receipt_sha256,/^[a-f0-9]{64}$/);
 } finally {await fs.rm(receiptPath,{force:true});}
});

test('owned E5 launcher rejects an unpinned runner before process creation', {skip:process.platform!=='win32'}, async()=>{
 const badRunner=path.join(adapterRoot,'build','untrusted-e5-runner-'+process.pid+'.exe');
 const bytes=await fs.readFile(runnerPath);bytes[0]^=0xff;await fs.writeFile(badRunner,bytes,{flag:'wx'});
 try {await assert.rejects(runOwnedE5JobChild({runnerPath:badRunner,executablePath:powershell,args:[]}),/Pinned E5 native runner identity mismatch/);}
 finally {await fs.rm(badRunner,{force:true});}
});

test('owned E5 launcher rejects invalid arguments and timeout before process creation', {skip:process.platform!=='win32'}, async()=>{
 const ownedEnv={...process.env,HOME:path.join(adapterRoot,'build'),USERPROFILE:path.join(adapterRoot,'build'),APPDATA:path.join(adapterRoot,'build'),LOCALAPPDATA:path.join(adapterRoot,'build'),TEMP:path.join(adapterRoot,'build'),TMP:path.join(adapterRoot,'build'),TMPDIR:path.join(adapterRoot,'build')};
 const executableSha256=createHash('sha256').update(await fs.readFile(powershell)).digest('hex');
 await assert.rejects(runOwnedE5JobChild({runnerPath,executablePath:powershell,args:['bad\0arg']}),/argument list invalid/);
 await assert.rejects(runOwnedE5JobChild({runnerPath,executablePath:powershell,args:[],timeoutMs:999}),/timeout invalid/);
 await assert.rejects(runOwnedE5JobChild({runnerPath,executablePath:powershell,args:[],cwd:'C:\\'}),/working directory/);
 await assert.rejects(runOwnedE5JobChild({runnerPath,executablePath:powershell,args:[],env:{NODE_OPTIONS:'--require evil.cjs'}}),/injection switch/);
 await assert.rejects(runOwnedE5HostChild({runnerPath,executablePath:powershell,expectedExecutableSha256:executableSha256,args:[],cwd:adapterRoot,env:ownedEnv,hostReceiptPath:runnerPath,expectedMode:'fixture'}),/Fresh host receipt path/);
 await assert.rejects(runOwnedE5HostChild({runnerPath,executablePath:powershell,args:[],hostReceiptPath:path.join(adapterRoot,'build','missing-receipt.json'),expectedMode:'fixture'}),/explicit isolated D: cwd and environment/);
 await assert.rejects(runOwnedE5HostChild({runnerPath,executablePath:powershell,expectedExecutableSha256:'0'.repeat(64),args:[],cwd:adapterRoot,env:ownedEnv,hostReceiptPath:path.join(adapterRoot,'build','uncreated-receipt.json'),expectedMode:'fixture'}),/executable SHA-256 mismatch/);
});

test('owned E5 launcher observes supervisor cancellation through native Job teardown', {skip:process.platform!=='win32'}, async()=>{
 const controller=new AbortController();
 const marker='E5_CANCEL_FIXTURE_'+process.pid;
 const command=`Start-Sleep -Seconds 30`;
 const running=runOwnedE5JobChild({runnerPath,executablePath:powershell,args:['-NoLogo','-NoProfile','-Command',command],timeoutMs:60000,signal:controller.signal});
 setTimeout(()=>controller.abort(),250);
 const result=await running;
 assert.equal(result.state,'blocked');
 assert.match(result.error,/cancellation requested/);
 assert.ok(result.runner_pid>0);
 const check=`@(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq '${powershell.replaceAll('\\','\\\\')}' -and $_.CommandLine -like '*Start-Sleep -Seconds 30*' }).Count`;
 const {stdout}=await execFileAsync(powershell,['-NoLogo','-NoProfile','-Command',check],{windowsHide:true});
 assert.equal(Number(stdout.trim()),0);
});
