import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const {runOwnedE5Supervisor,validateE5JobExitWitness}=createRequire(import.meta.url)('../build/owned-e5-supervisor.js');

test('E5 Job Object witness requires complete no-breakaway zero-process census bound to exact writer',()=>{
 const writer={run_id:'run-a',process_identity:{pid:123,instance_key:'pid-start-identity'}};
 const witness={kind:'windows-job-object-exit-witness',state:'candidate',run_id:'run-a',root_pid:123,root_instance_key:'pid-start-identity',
  job_instance_key:'job-start-identity',breakaway_allowed:false,assignment_complete:true,query_complete:true,active_process_count:0,
  residual_processes:[],writer_exit_at_unix_ms:1000,observed_at_unix_ms:1001,collector_build_id:'build-a'};
 assert.deepEqual(validateE5JobExitWitness(witness,writer),{accepted:true,evidence_trust:'candidate-unverified',engineering_verified:false,
  reason:'Witness structure is coherent but collector provenance is not authenticated'});
 for(const mutate of [w=>w.breakaway_allowed=true,w=>w.assignment_complete=false,w=>w.query_complete=false,w=>w.active_process_count=1,
  w=>w.residual_processes=[{pid:456}],w=>w.root_pid=124,w=>w.root_instance_key='other',w=>w.run_id='foreign',
  w=>w.observed_at_unix_ms=999]){
  const bad=structuredClone(witness);mutate(bad);assert.equal(validateE5JobExitWitness(bad,writer).accepted,false);
 }
});

function fixture(){
 const calls=[],root='a'.repeat(64),writer={state:'tab-closed-process-exit-pending',fresh_process_verified:false,run_id:'writer-run',process_identity:{pid:111,instance_key:'writer-instance'}};
 const saved={state:'byte-snapshot-sealed-candidate',snapshot_id:'saved-snapshot',root_sha256:root,source_run_id:'writer-run'};
 const reader={state:'readback-captured',run_id:'reader-run',snapshot_id:saved.snapshot_id,root_sha256:root,process_identity:{pid:222,instance_key:'reader-instance'}};
 const ports={
  runWriter:async()=>{calls.push('writer');return structuredClone(writer);},
  verifyWriterProcessTreeExit:async w=>{calls.push('process-exit');return {verified:true,run_id:w.run_id,process_identity:w.process_identity,residual_pids:[],evidence_id:'exit-evidence'};},
  sealSavedSnapshot:async(w)=>{calls.push('snapshot-seal');return {...saved,source_run_id:w.run_id};},
  verifySnapshotSeal:async(w,_p,s)=>{calls.push('verify-seal');return {verified:true,evidence_trust:'local-byte-consistency-only',engineering_verified:false,run_id:w.run_id,snapshot_id:s.snapshot_id,root_sha256:s.root_sha256,evidence_id:'seal-evidence'};},
  runFreshReader:async s=>{calls.push('reader');return {...reader,snapshot_id:s.snapshot_id,root_sha256:s.root_sha256};},
  verifyReaderProcessTreeExit:async r=>{calls.push('reader-process-exit');return {verified:true,run_id:r.run_id,process_identity:r.process_identity,residual_pids:[],evidence_id:'reader-exit-evidence'};},
  verifyReaderInputCopy:async(s,r)=>{calls.push('reader-copy');return {verified:true,snapshot_id:s.snapshot_id,root_sha256:s.root_sha256,reader_run_id:r.run_id};}
 };
 return {ports,calls};
}

test('reader launches only after verified process-tree exit and sealed complete-root candidate',async()=>{
 const f=fixture(),r=await runOwnedE5Supervisor(f.ports);
 assert.equal(r.state,'reader-observed-pending-e5-validation');assert.equal(r.evidence_trust,'candidate-unverified');assert.equal(r.engineering_verified,false);
 assert.deepEqual(f.calls,['writer','process-exit','snapshot-seal','verify-seal','reader','reader-process-exit','reader-copy']);
});

test('unconfirmed process exit or residual renderer blocks before snapshot and reader',async()=>{
 for(const change of [p=>p.verifyWriterProcessTreeExit=async()=>({verified:false,residual_pids:[333],evidence_id:'exit'}),
  p=>p.verifyWriterProcessTreeExit=async()=>({verified:true,run_id:'other',process_identity:{pid:111,instance_key:'writer-instance'},residual_pids:[],evidence_id:'exit'}),
  p=>p.verifyWriterProcessTreeExit=async w=>({verified:true,run_id:w.run_id,process_identity:w.process_identity,residual_pids:[333],evidence_id:'exit'})]){
  const f=fixture();change(f.ports);const r=await runOwnedE5Supervisor(f.ports);
  assert.equal(r.state,'blocked');assert.equal(r.reader_started,false);assert.equal(f.calls.includes('reader'),false);assert.equal(f.calls.includes('snapshot-seal'),false);
 }
});

test('failed or mismatched snapshot seal blocks before reader',async()=>{
 for(const change of [p=>p.verifySnapshotSeal=async()=>({verified:false,evidence_id:'bad'}),
  p=>p.verifySnapshotSeal=async()=>({verified:true,evidence_trust:'local-byte-consistency-only',engineering_verified:false,run_id:'writer-run',snapshot_id:'wrong',root_sha256:'b'.repeat(64),evidence_id:'wrong'}),
  p=>p.sealSavedSnapshot=async()=>({state:'sealed',snapshot_id:'saved-snapshot',root_sha256:'not-a-digest',source_run_id:'writer-run'})]){
  const f=fixture();change(f.ports);const r=await runOwnedE5Supervisor(f.ports);
  assert.equal(r.state,'blocked');assert.equal(r.reader_started,false);assert.equal(f.calls.includes('reader'),false);
 }
});

test('reader must be a distinct run/process bound to the sealed snapshot',async()=>{
 for(const change of [p=>p.runFreshReader=async()=>({state:'readback-captured',run_id:'writer-run',snapshot_id:'saved-snapshot',root_sha256:'a'.repeat(64),process_identity:{pid:111,instance_key:'writer-instance'}}),
  p=>p.verifyReaderInputCopy=async()=>({verified:false}),
  p=>p.verifyReaderInputCopy=async()=>({verified:true,snapshot_id:'wrong',root_sha256:'a'.repeat(64)})]){
  const f=fixture();change(f.ports);const r=await runOwnedE5Supervisor(f.ports);
  assert.equal(r.state,'blocked');assert.equal(r.reader_started,true);assert.equal(r.engineering_verified,false);
 }
});

test('malformed reader identity or snapshot blocks before any reader verifier is called',async()=>{
 const edits=[
  r=>delete r.run_id,r=>r.run_id=null,r=>r.run_id='',r=>r.run_id=' ',r=>r.run_id='writer-run',
  r=>delete r.process_identity.instance_key,r=>r.process_identity.instance_key=null,
  r=>r.process_identity.instance_key='',r=>r.process_identity.instance_key=' ',r=>r.process_identity.instance_key='writer-instance',
  r=>r.process_identity.pid=0,r=>r.process_identity.pid=1.5,r=>r.process_identity=null,
  r=>r.state='unknown',r=>r.snapshot_id='foreign-snapshot',r=>r.root_sha256='b'.repeat(64),
 ];
 for(const edit of edits){
  const f=fixture(),read=f.ports.runFreshReader;
  f.ports.runFreshReader=async s=>{const reader=await read(s);edit(reader);return reader;};
  const result=await runOwnedE5Supervisor(f.ports);
  assert.equal(result.state,'blocked');assert.equal(result.reader_started,true);
  assert.match(result.error,/Reader run\/process identity or sealed snapshot binding invalid/);
  assert.equal(f.calls.includes('reader-process-exit'),false);
  assert.equal(f.calls.includes('reader-copy'),false);
  assert.equal(result.engineering_verified,false);
 }
});

test('reader input-copy evidence must identify the exact reader run',async()=>{
 for(const runId of [undefined,null,'',' ','foreign-run','writer-run']){
  const f=fixture();
  f.ports.verifyReaderInputCopy=async(s)=>{
   f.calls.push('reader-copy');
   return {verified:true,snapshot_id:s.snapshot_id,root_sha256:s.root_sha256,...(runId===undefined?{}:{reader_run_id:runId})};
  };
  const result=await runOwnedE5Supervisor(f.ports);
  assert.equal(result.state,'blocked');assert.match(result.error,/Reader input copy\/readback not verified/);
  assert.equal(f.calls.includes('reader-process-exit'),true);
  assert.equal(f.calls.includes('reader-copy'),true);
  assert.equal(result.engineering_verified,false);
 }
});

test('reader input copy is not accepted until the reader process tree has exited',async()=>{
 const f=fixture();f.ports.verifyReaderProcessTreeExit=async r=>({verified:false,run_id:r.run_id,process_identity:r.process_identity,residual_pids:[333],evidence_id:'reader-exit'});
 const r=await runOwnedE5Supervisor(f.ports);
 assert.equal(r.state,'blocked');assert.equal(r.engineering_verified,false);assert.equal(f.calls.includes('reader-copy'),false);
});

test('missing ports block before the writer launches',async()=>{
 const f=fixture();delete f.ports.sealSavedSnapshot;const r=await runOwnedE5Supervisor(f.ports);
 assert.equal(r.state,'blocked');assert.equal(r.reader_started,false);assert.deepEqual(f.calls,[]);
});

test('writer timeout or invalid supervisor deadline blocks before reader',async()=>{
 const f=fixture();let observedSignal;f.ports.runWriter=signal=>{observedSignal=signal;return new Promise(()=>{});};
 const r=await runOwnedE5Supervisor(f.ports,20);
 assert.equal(r.state,'blocked');assert.equal(r.reader_started,false);assert.match(r.error,/writer timed out/);
 assert.equal(observedSignal.aborted,true);
 const bad=fixture(),invalid=await runOwnedE5Supervisor(bad.ports,0);
 assert.equal(invalid.state,'blocked');assert.deepEqual(bad.calls,[]);
});

test('one absolute deadline is shared across sequential stages and aborts a late reader check',async()=>{
 const f=fixture();let readerSignal;f.ports.verifyReaderProcessTreeExit=(_reader,signal)=>{readerSignal=signal;return new Promise(()=>{});};
 const started=Date.now(),r=await runOwnedE5Supervisor(f.ports,50),elapsed=Date.now()-started;
 assert.equal(r.state,'blocked');assert.equal(r.reader_started,true);assert.match(r.error,/reader-process-tree-exit-verification timed out/);
 assert.equal(readerSignal.aborted,true);assert.equal(f.calls.includes('reader-copy'),false);assert.ok(elapsed<250);
});
