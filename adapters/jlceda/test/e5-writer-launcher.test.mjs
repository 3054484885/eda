import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {createRequire} from 'node:module';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const require = createRequire(import.meta.url);
const {validateOwnedE5WriterRequest} = require('../build/owned-host-probe.cjs');
// Load only these trusted repository function definitions, never the launcher
// body. JSON fixture input remains data; no EDA or runtime is launched.
const helper = String.raw`
$ErrorActionPreference='Stop'
. (Join-Path $env:EDA_E5_TEST_ROOT 'scripts/project-env.ps1')
$tokens=$null;$errors=$null
$ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $env:EDA_E5_TEST_ROOT 'scripts/run-scoped-host-export.ps1'),[ref]$tokens,[ref]$errors)
if($errors.Count){throw ('Launcher parse error: '+$errors[0].Message)}
$names=@('Compare-Pinned','New-E5WriterRequest','Assert-E5WriterRequestBinding','Assert-E5InventoryReadback')
foreach($name in $names){
 $functions=@($ast.FindAll({param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq $name},$true))
 if($functions.Count -ne 1){throw ('Expected one trusted function: '+$name)}
 Invoke-Expression $functions[0].Extent.Text
}
$case=[Console]::In.ReadToEnd() | ConvertFrom-Json -AsHashtable
try{
 if($case.operation -ceq 'request'){
  $result=New-E5WriterRequest $case.identity.run_id $case.identity.project_uuid $case.identity.board_uuid $case.identity.page_uuid $case.identity.inventory_sha256
 }elseif($case.operation -ceq 'binding'){
  Assert-E5WriterRequestBinding $case.expected $case.launch $case.probe $case.sha $case.bytes
  $result=@{accepted=$true}
 }elseif($case.operation -ceq 'inventory'){
  $result=Assert-E5InventoryReadback @($case.original_before) @($case.original_after) @($case.copy_before) @($case.copy_after) $case.probe ([bool]$case.writer)
 }else{throw 'Unknown fixed test operation'}
 @{ok=$true;result=$result} | ConvertTo-Json -Depth 20 -Compress
}catch{
 @{ok=$false;error=$_.Exception.Message} | ConvertTo-Json -Compress
}
`;
function invoke(input) {
  const output = spawnSync('pwsh', ['-NoProfile','-NonInteractive','-Command',helper],
    {encoding:'utf8',input:JSON.stringify(input),windowsHide:true,timeout:15_000,
      env:{...process.env,EDA_E5_TEST_ROOT:root},cwd:resolve(root)});
  assert.ifError(output.error);
  assert.equal(output.status,0,output.stderr);
  return JSON.parse(output.stdout.replace(/^\uFEFF/,''));
}
const row = (path, content) => ({path,bytes:Buffer.byteLength(content),sha256:createHash('sha256').update(content).digest('hex')});
const source = () => [row('P.eprj3','manifest'),row('sch/P1.esch2','before'),row('obsolete.txt','old')];
const saved = () => [row('P.eprj3','manifest'),row('sch/P1.esch2','saved'),row('new.txt','added')];
const inventoryCase = (writer=true,changed=true) => ({operation:'inventory',writer,
  original_before:source(),original_after:source(),copy_before:source(),copy_after:changed?saved():source(),
  probe:{project_files:{before:source(),after:changed?saved():source()},project_bytes_unchanged:!changed,
    e5_writer_file_changes:{added:changed?['new.txt']:[],removed:changed?['obsolete.txt']:[],changed:changed?['sch/P1.esch2']:[],unchanged:!changed}}});
const identity = () => ({run_id:'writer-run-1',project_uuid:'a'.repeat(64),board_uuid:'b'.repeat(16),page_uuid:'c'.repeat(32),inventory_sha256:'d'.repeat(64)});
const request = () => ({schema_version:1,kind:'owned-e5-writer-request',operation:'save-close-schematic',...identity()});
const bindingCase = () => ({operation:'binding',expected:request(),sha:'e'.repeat(64),bytes:480,
  launch:{e5_writer_request:{relative_path:'e5-writer-request.json',request:request(),sha256:'e'.repeat(64),bytes:480}},
  probe:{e5_writer_request:{request:request(),sha256:'e'.repeat(64),bytes:480},
    e5_writer_lifecycle:{state:'tab-closed-process-exit-pending',engineering_verified:false,fresh_process_verified:false,
      process_tree_exit:'external-observation-required',snapshot_seal:'not-run'}}});

test('PowerShell launch producer and TypeScript writer consume the same exact request', () => {
  const observed=invoke({operation:'request',identity:identity()});
  assert.equal(observed.ok,true,observed.error);
  assert.deepEqual(validateOwnedE5WriterRequest(observed.result,identity()),request());
});
test('external writer inventory accepts actual save deltas and unchanged save separately', () => {
  const changed=invoke(inventoryCase());
  assert.equal(changed.ok,true,changed.error);
  assert.deepEqual(changed.result,{unchanged:false,added:['new.txt'],removed:['obsolete.txt'],changed:['sch/P1.esch2'],basis:'external-complete-inventory-comparison'});
  const unchanged=invoke(inventoryCase(true,false));
  assert.equal(unchanged.ok,true,unchanged.error);
  assert.equal(unchanged.result.unchanged,true);
});
test('external source changes block writer even when its copy/probe agree', () => {
  const input=inventoryCase();input.original_after=saved();
  const observed=invoke(input);assert.equal(observed.ok,false);assert.match(observed.error,/Pinned source digest mismatch/);
});
test('reader changes remain rejected by the shared external inventory guard', () => {
  const observed=invoke(inventoryCase(false));assert.equal(observed.ok,false);assert.match(observed.error,/Read-only copy changed/);
  assert.equal(invoke(inventoryCase(false,false)).ok,true);
});
test('writer probe cannot substitute copied project bytes or change summaries', () => {
  for(const mutate of [
    value=>{value.probe.project_files.after=source();},value=>{value.probe.project_files.before=saved();},
    value=>{value.probe.project_bytes_unchanged=true;},value=>{value.probe.e5_writer_file_changes.changed=[];},
    value=>{value.probe.e5_writer_file_changes.added=['wrong.txt'];},value=>{delete value.probe.e5_writer_file_changes.removed;},
  ]){
    const input=inventoryCase();mutate(input);const observed=invoke(input);
    assert.equal(observed.ok,false,JSON.stringify(input));
  }
});
test('writer request binding retains candidates and rejects launch/probe substitution or state promotion', () => {
  const good=invoke(bindingCase());assert.equal(good.ok,true,good.error);
  for(const mutate of [
    value=>{value.probe.e5_writer_request.request.run_id='other-run';},
    value=>{value.launch.e5_writer_request.sha256='f'.repeat(64);},
    value=>{value.probe.e5_writer_request.request.verified=true;},
    value=>{value.probe.e5_writer_lifecycle.engineering_verified=true;},
    value=>{value.probe.e5_writer_lifecycle.process_tree_exit='verified';},
  ]){
    const input=bindingCase();mutate(input);assert.equal(invoke(input).ok,false);
  }
});
