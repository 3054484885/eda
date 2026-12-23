import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
const {runOwnedE5JobChild,E5_JOB_RUNNER_SHA256}=createRequire(import.meta.url)('../build/owned-e5-job-launcher.js');
const adapterRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const runnerPath=path.join(adapterRoot,'build','e5_job_runner.exe');
const powershell=path.join(process.env.SystemRoot??'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');

test('owned E5 launcher pins runner bytes and retains direct-child identity plus raw Job candidate', {skip:process.platform!=='win32'}, async()=>{
 const result=await runOwnedE5JobChild({runnerPath,executablePath:powershell,args:['-NoLogo','-NoProfile','-Command','exit 0']});
 assert.equal(result.state,'candidate');assert.equal(result.engineering_verified,false);assert.equal(result.evidence_trust,'direct-child-capture-candidate');
 assert.equal(result.runner_sha256,E5_JOB_RUNNER_SHA256);assert.ok(result.runner_pid>0);assert.equal(result.runner_exit_code,0);
 assert.equal(result.receipt.runner_pid,result.runner_pid);assert.equal(result.receipt.active_process_count,0);
 assert.equal(result.receipt.breakaway_ok_flag_set,false);assert.equal(result.receipt.silent_breakaway_ok_flag_set,false);
 assert.match(result.raw_stdout_utf8,/"kind":"e5-job-runner"/);
});

test('owned E5 launcher rejects an unpinned runner before process creation', {skip:process.platform!=='win32'}, async()=>{
 await assert.rejects(runOwnedE5JobChild({runnerPath:process.execPath,executablePath:process.execPath,args:[]} ),/Pinned E5 native runner identity mismatch/);
});

test('owned E5 launcher rejects invalid arguments and timeout before process creation', {skip:process.platform!=='win32'}, async()=>{
 await assert.rejects(runOwnedE5JobChild({runnerPath,executablePath:powershell,args:['bad\0arg']}),/argument list invalid/);
 await assert.rejects(runOwnedE5JobChild({runnerPath,executablePath:powershell,args:[],timeoutMs:999}),/timeout invalid/);
});
