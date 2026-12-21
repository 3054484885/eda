import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {prepareOwnedVisiblePair,reconcileOwnedVisiblePair} from '../build/owned-visible-pair-acquisition.js';

const prefix=['mode-query-started','mode-query-returned','doctor-started','doctor-returned','editor-started','window-visible','command-context-ready'];
const suffix=['editor-returned','dispose-started','dispose-returned','host-disposed'];
const imp=['native-import-intent','native-import-manifest-observed','native-save-selection','native-save-result','native-save-selection','native-save-result'];
const read=['active-tab','export-sealed','active-tab','export-sealed','pads-observed','same-session-captures-returned'];
const pin='a'.repeat(64);
const hash=b=>createHash('sha256').update(b).digest('hex');
const at=n=>`2026-12-21T00:00:0${n}.000Z`;
function bindFrames(x,frames){
  const bytes=Buffer.from(frames.map(f=>JSON.stringify(f)).join('\n')+'\n');
  x.host_log_base64=bytes.toString('base64');x.supervisor.live_log_sha256=hash(bytes);x.supervisor.host_event_count=frames.length;
}
function capture(initial){
  const operation=initial?'native-import-save':'readback',run_id=initial?'i':'r',host_session_id=`s-${run_id}`,pid=initial?10:20;
  const process_created_utc=at(initial?0:4);
  const host={run_id,pid,process_created_utc};
  const inv=[{path:'Demo.eprj3',bytes:2,sha256:pin}];
  const x={launch:{run_root:'C:\\unsupported-path',run_id,pid,operation,started_utc:at(initial?1:5),project_uuid:pin,
    executable_sha256:pin,engine_sha256:pin,module_sha256:pin,bootstrap_sha256:pin,runtime_manifest_sha256:pin,guard_sha256:pin},
    supervisor:{...host,schema_version:1,kind:'retained-process-ui-observation',operation,host_session_id,module_sha256:pin,inventory_sha256:pin,ui_events:[],
      source_revision_verified:false,engineering_verified:false,migration_authorized:false},
    process:{...host,observed_utc:at(initial?2:6),evidence_origin:'retained-process-handle',exited:true,exit_code:0,census_error:null,residual_pids:[]},
    after:{run_id,pid,observed_utc:at(initial?3:7),process_absent:true,exit_code:0,exit_evidence_origin:'retained-process-handle',
      original_unchanged:true,copy_unchanged:true,original_inventory:structuredClone(inv),copy_inventory:structuredClone(inv),original_difference:[],copy_difference:[]},
    before:inv,copy_before:structuredClone(inv)};
  bindFrames(x,[...prefix,...(initial?imp:read),...suffix].map(step=>({step,run_id,host_session_id,...(step==='window-visible'?{
    pid,manifest_name:inv[0].path,manifest_sha256:pin,project_uuid:pin}: {})})));
  return x;
}
const pair=()=>({schema_version:1,expected_archive_sha256:pin,import_capture:capture(true),cold_capture:capture(false)});
function reject(input,reason){
  const result=reconcileOwnedVisiblePair(input);
  assert.equal(result.state,'blocked');assert.match(result.reason,reason);
  assert.equal(result.source_revision_verified,false);
  assert.equal(result.engineering_verified,false);
  assert.equal(result.migration_authorized,false);
}

test('already persisted receipts do not supply missing in-memory event bytes',()=>{
  const input=pair();delete input.import_capture.host_log_base64;
  reject(input,/nonempty observation string/);
});
test('wrong digest and then wrong event session both fail',()=>{
  const input=pair(),c=input.cold_capture;
  const frames=Buffer.from(c.host_log_base64,'base64').toString('utf8').trimEnd().split('\n').map(x=>JSON.parse(x));
  c.supervisor.live_log_sha256='b'.repeat(64);
  reject(input,/stream digest mismatch/);
  frames[8].host_session_id='other';bindFrames(c,frames);
  reject(input,/event identity or order/);
});
test('cold run must start later and use same verified host build',()=>{
  const input=pair();input.cold_capture.launch.engine_sha256='b'.repeat(64);
  reject(input,/later cold run on the same pinned host build/);
  const fresh=pair();fresh.cold_capture.process.process_created_utc=at(3);fresh.cold_capture.supervisor.process_created_utc=at(3);
  reject(fresh,/later cold run on the same pinned host build/);
});
test('independent trigger is not implied by evidence or successful process exit',()=>{
  const input=pair();input.cold_capture.supervisor.source_revision_verified=true;
  reject(input,/retained process observation/);
  const fresh=pair();fresh.import_capture.process.residual_pids.push(123);
  reject(fresh,/retained process observation/);
});
test('cold copy inventory and safe drive are checked before reading material',()=>{
  const input=pair();input.cold_capture.after.copy_inventory[0].sha256='b'.repeat(64);
  reject(input,/working copy inventory changed/);
  reject(pair(),/canonical D: path/);
});

test('invalid pair cannot provide an acquisition to an in-process caller',()=>{
  const input=pair();delete input.import_capture.host_log_base64;
  const prepared=prepareOwnedVisiblePair(input);
  assert.deepEqual(prepared,reconcileOwnedVisiblePair(input));
  assert.equal(prepared.state,'blocked');
  assert.equal('supervisor' in prepared,false);
  assert.equal('expected' in prepared,false);
});
