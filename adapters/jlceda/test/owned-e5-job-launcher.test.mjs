import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
const {runOwnedE5JobChild,runOwnedE5HostChild,E5_JOB_RUNNER_SHA256,MAX_E5_HOST_RECEIPT_BYTES,validateE5JobRunnerReceipt,validateE5HostReceiptAgainstJob}=createRequire(import.meta.url)('../build/owned-e5-job-launcher.js');
import fs from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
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
 assert.equal(result.job_exit_observation.job_name,result.receipt.job_name);
 assert.equal(result.job_exit_observation.active_process_count,0);
 assert.ok(result.job_exit_observation.inspector_pid>0);
 assert.notEqual(result.job_exit_observation.inspector_pid,result.runner_pid);
 assert.equal(validateE5JobRunnerReceipt(result.receipt,result.runner_pid,'EDA-E5-'+randomUUID()),false);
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
  await fs.unlink(receiptPath);
  const failed=await runOwnedE5HostChild({runnerPath,executablePath:powershell,expectedExecutableSha256:executableSha256,args:['-NoLogo','-NoProfile','-Command',script+'; exit 7'],cwd:ownedRoot,env:ownedEnv,hostReceiptPath:receiptPath,expectedMode:'fixture'});
  assert.equal(failed.job.receipt.exit_code,7);
  assert.equal(failed.state,'blocked');assert.match(failed.error,/exited unsuccessfully/);
 } finally {await fs.rm(receiptPath,{force:true});}
});

test('owned E5 launcher rejects an unpinned runner before process creation', {skip:process.platform!=='win32'}, async()=>{
 const badRunner=path.join(adapterRoot,'build','untrusted-e5-runner-'+process.pid+'.exe');
 const bytes=await fs.readFile(runnerPath);bytes[0]^=0xff;await fs.writeFile(badRunner,bytes,{flag:'wx'});
 try {await assert.rejects(runOwnedE5JobChild({runnerPath:badRunner,executablePath:powershell,args:[]}),/Pinned E5 native runner identity mismatch/);}
 finally {await fs.rm(badRunner,{force:true});}
});

test('large project-export host receipts use a separate bounded budget from native stdout',{skip:process.platform!=='win32'},async()=>{
 assert.equal(MAX_E5_HOST_RECEIPT_BYTES,16*1024*1024);
 const root=await fs.mkdtemp(path.join(process.env.TEMP,'e5-large-host-receipt-'));
 const receiptPath=path.join(root,'probe-result.json');
 const executableSha256=createHash('sha256').update(await fs.readFile(powershell)).digest('hex');
 const ownedEnv={...process.env,HOME:root,USERPROFILE:root,APPDATA:root,LOCALAPPDATA:root,TEMP:root,TMP:root,TMPDIR:root};
 try{
  const run=async padding=>{
   const script=`$r='${receiptPath.replaceAll("'","''")}'; $x=@{schema_version=1;kind='owned-host-startup-probe';status='probe-operations-returned';pid=$PID;mode='project-export';host_started=$true;engine_sha256='${'a'.repeat(64)}';host_observation=@{active_after_dispose=$false};fixture_padding=('x'*${padding})}; [IO.File]::WriteAllText($r,($x|ConvertTo-Json -Compress -Depth 5),[Text.UTF8Encoding]::new($false)); Start-Sleep -Milliseconds 150`;
   return runOwnedE5HostChild({runnerPath,executablePath:powershell,expectedExecutableSha256:executableSha256,
    args:['-NoLogo','-NoProfile','-Command',script],cwd:root,env:ownedEnv,hostReceiptPath:receiptPath,expectedMode:'project-export'});
  };
  const accepted=await run(3*1024*1024);
  assert.equal(accepted.state,'host-process-bound-candidate',accepted.error);assert.equal(accepted.engineering_verified,false);
  assert.ok((await fs.stat(receiptPath)).size>2*1024*1024);
  assert.ok(accepted.job.receipt_bytes<16*1024,'native stdout remains a small Job receipt');
  await fs.unlink(receiptPath);
  const rejected=await run(MAX_E5_HOST_RECEIPT_BYTES);
  assert.equal(rejected.state,'blocked');assert.match(rejected.error,/Host receipt file boundary invalid/);
  assert.equal(rejected.host_receipt,undefined);
 }finally{await fs.rm(root,{recursive:true,force:true});}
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

test('owned E5 cancellation stops a confirmed live child', {skip:process.platform!=='win32'}, async()=>{
 const controller=new AbortController();
 const dir=await fs.mkdtemp(path.join(adapterRoot,'build','e5-cancel-'));
 const ready=path.join(dir,'ready');
 const nonce=randomUUID();
 const command=`$f='${ready.replaceAll("'","''")}'; [IO.File]::WriteAllText($f+'.tmp',('${nonce} '+$PID+' '+(Get-Process -Id $PID).StartTime.ToFileTimeUtc())); [IO.File]::Move($f+'.tmp',$f); Start-Sleep -Seconds 60`;
 const running=runOwnedE5JobChild({runnerPath,executablePath:powershell,args:['-NoLogo','-NoProfile','-Command',command],timeoutMs:30000,signal:controller.signal});
 const delay=()=>new Promise(resolve=>setTimeout(resolve,50));
 try {
  let data;
  for(let i=0;i<200&&!data;i++){
   try {data=await fs.readFile(ready,'utf8');} catch(error){if(error.code!=='ENOENT')throw error;await delay();}
  }
  assert.ok(data,'fixture never became ready');
  const [tag,pid,created]=data.split(' ');
  assert.equal(tag,nonce);assert.match(pid,/^[1-9]\d*$/);assert.match(created,/^\d+$/);
  const observe=async()=>{
   const query=`$ErrorActionPreference='Stop'; try { $p=[Diagnostics.Process]::GetProcessById(${pid}); $p.StartTime.ToFileTimeUtc() } catch [ArgumentException] { 'absent' }`;
   return (await execFileAsync(powershell,['-NoProfile','-NonInteractive','-Command',query],{timeout:5000,windowsHide:true})).stdout.trim();
  };
  assert.equal(await observe(),created);
  controller.abort();
  const result=await running;
  assert.equal(result.state,'blocked');assert.match(result.error,/cancellation requested/);
  assert.ok(result.runner_pid>0);
  let state=await observe();
  for(let i=0;i<6&&state===created;i++){await delay();state=await observe();}
  assert.equal(state,'absent');
 } finally {
  controller.abort();await running;
  await fs.rm(dir,{recursive:true,force:true});
 }
});

test('E5 rejects pre-cancelled launches and invalid or missing Jobs',{skip:process.platform!=='win32'},async()=>{
 await assert.rejects(runOwnedE5JobChild({runnerPath,executablePath:powershell,args:[],signal:AbortSignal.abort()}),/before spawn/);
 const name='EDA-E5-'+randomUUID();
 for(const args of [['--inspect-job',name],['--owned-job',name,'--'],['--owned-job','bad\\name','--',powershell,'-NoProfile','-Command','exit 0']]){
  await assert.rejects(execFileAsync(runnerPath,args,{windowsHide:true,timeout:5000}),{code:args[0]==='--inspect-job'?23:2});
 }
});
