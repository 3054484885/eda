import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {writeE5WriterFinalInventory} from '../build/e5-writer-final-inventory.js';

const hash = value => createHash('sha256').update(value).digest('hex');
const describe = files => Object.entries(files).map(([name,value]) => ({path:name,bytes:Buffer.byteLength(value),sha256:hash(value)}))
  .sort((a,b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
async function fixture(t,changed=true) {
  const root=await fs.mkdtemp(path.join(tmpdir(),'e5-final-inventory-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const project=path.join(root,'input','project'); await fs.mkdir(path.join(project,'sch'),{recursive:true});
  const before=describe({'design.eprj3':'manifest','sch/page.esch2':'old'});
  const current={'design.eprj3':'manifest','sch/page.esch2':changed?'saved':'old'};
  for(const [name,value] of Object.entries(current)) await fs.writeFile(path.join(project,...name.split('/')),value);
  const after=describe(current), inputSha=hash(JSON.stringify(before));
  const launch={supervisor_run_id:'writer-run-1',pid:42,inventory_sha256:inputSha,started_utc:new Date(Date.now()-2000).toISOString()};
  const lifecycle={supervisor_run_id:'writer-run-1',pid:42,exited:true,exit_code:0,possible_residual_pids:[],census_error:null,
    observed_utc:new Date(Date.now()-1000).toISOString()};
  const probe={supervisor_run_id:'writer-run-1',pid:42,mode:'e5-writer',status:'probe-operations-returned',design_write:'save-close-host-candidate',
    e5_writer_lifecycle:{state:'tab-closed-process-exit-pending',engineering_verified:false,fresh_process_verified:false},
    scoped_page_preflight:{inventory_sha256:inputSha},project_files:{before,after},project_bytes_unchanged:!changed};
  const persist=async()=>{for(const [name,value] of Object.entries({'launch.json':launch,'lifecycle-observation.json':lifecycle,'probe-result.json':probe}))
    await fs.writeFile(path.join(root,name),JSON.stringify(value));};
  await persist(); return {root,project,before,after,launch,lifecycle,probe,persist};
}
async function noReceipt(root) {
  await assert.rejects(fs.stat(path.join(root,'final-project-inventory.json')),error=>error.code==='ENOENT');
}

test('post-exit producer retains A input and independently recomputes saved B sibling bytes',async t=>{
  const f=await fixture(t), result=await writeE5WriterFinalInventory(f.root);
  assert.equal(result.receipt.input_inventory_sha256,hash(JSON.stringify(f.before)));
  assert.equal(result.receipt.inventory_sha256,hash(JSON.stringify(f.after)));
  assert.notEqual(result.receipt.input_inventory_sha256,result.receipt.inventory_sha256);
  assert.deepEqual(result.receipt.inventory,f.after);
  assert.equal(result.receipt.project_root,'input/project');
  assert.equal(result.receipt.state,'post-exit-byte-observation-candidate');
  assert.equal(result.receipt.engineering_verified,undefined);
  assert.deepEqual(JSON.parse(await fs.readFile(result.receipt_path,'utf8')),result.receipt);
  await assert.rejects(writeE5WriterFinalInventory(f.root),error=>error.code==='EEXIST');
});

test('unchanged saves remain representable without losing separate input/final identity',async t=>{
  const f=await fixture(t,false), {receipt}=await writeE5WriterFinalInventory(f.root);
  assert.equal(receipt.input_inventory_sha256,receipt.inventory_sha256);
  assert.equal(receipt.run_id,f.launch.supervisor_run_id);
});

test('changed, extra and missing actual saved files are rejected against host after bytes',async t=>{
  for(const change of [
    project=>fs.writeFile(path.join(project,'sch','page.esch2'),'changed after exit'),
    project=>fs.writeFile(path.join(project,'extra.bin'),'extra sibling'),
    project=>fs.rm(path.join(project,'sch','page.esch2')),
  ]){
    const f=await fixture(t);await change(f.project);
    await assert.rejects(writeE5WriterFinalInventory(f.root),/final bytes disagree/);await noReceipt(f.root);
  }
});

test('cross-run, unconfirmed exit, malformed fields and input A substitution fail closed',async t=>{
  for(const edit of [
    f=>f.lifecycle.supervisor_run_id='foreign',f=>f.lifecycle.pid=43,
    f=>f.lifecycle.exited=false,f=>f.lifecycle.exit_code=false,f=>delete f.lifecycle.possible_residual_pids,
    f=>f.lifecycle.possible_residual_pids=[99],f=>f.lifecycle.census_error='query unavailable',
    f=>f.launch.pid=true,f=>f.probe.pid=43,f=>f.probe.supervisor_run_id='foreign',
    f=>f.probe.mode='e5-tab-readonly',f=>f.probe.e5_writer_lifecycle.engineering_verified=true,
    f=>f.probe.project_bytes_unchanged=true,f=>f.probe.project_files.before=f.after,
  ]){
    const f=await fixture(t);edit(f);await f.persist();
    await assert.rejects(writeE5WriterFinalInventory(f.root));await noReceipt(f.root);
  }
});

test('missing manifest, path aliases and ambiguous inventory rows cannot become complete',async t=>{
  for(const edit of [
    f=>f.probe.project_files.after[0].path='../design.eprj3',
    f=>f.probe.project_files.after.push({...f.probe.project_files.after[0],path:'DESIGN.eprj3'}),
    f=>f.probe.project_files.after[0].extra=true,
    f=>f.probe.project_files.before[0].bytes=true,
  ]){
    const f=await fixture(t);edit(f);await f.persist();
    await assert.rejects(writeE5WriterFinalInventory(f.root));await noReceipt(f.root);
  }
});

test('duplicate members, bad UTF-8, BOM and linked sidecars are rejected before publication',async t=>{
  for(const raw of [Buffer.from('{"pid":42,"p\\u0069d":42}'),Buffer.from('\ufeff{}'),Buffer.from([123,0xff,125])]){
    const f=await fixture(t);await fs.writeFile(path.join(f.root,'launch.json'),raw);
    await assert.rejects(writeE5WriterFinalInventory(f.root));await noReceipt(f.root);
  }
  const f=await fixture(t);await fs.link(path.join(f.root,'launch.json'),path.join(f.root,'alias.json'));
  await assert.rejects(writeE5WriterFinalInventory(f.root),/Canonical unlinked/);await noReceipt(f.root);
});

test('future exit and exit before launch do not authorize post-exit final inventory',async t=>{
  for(const edit of [
    f=>f.lifecycle.observed_utc=new Date(Date.now()+60000).toISOString(),
    f=>f.lifecycle.observed_utc=new Date(Date.now()-60000).toISOString(),
    f=>f.lifecycle.observed_utc='not-time',
  ]){
    const f=await fixture(t);edit(f);await f.persist();
    await assert.rejects(writeE5WriterFinalInventory(f.root),/timestamp|ordering/);await noReceipt(f.root);
  }
});
