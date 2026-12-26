import assert from 'node:assert/strict';
import {createHash,webcrypto} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {runInNewContext} from 'node:vm';
import test, {before} from 'node:test';

const dir = new URL('../eext-online-probe/', import.meta.url);
const root = fileURLToPath(new URL('../../../', dir));
const pkg = new URL('../../../.runtime/eext-online-probe/eda-online-context-probe.eext', dir);
let manifest, code;
before(() => {
  execFileSync(process.execPath, [fileURLToPath(new URL('build.mjs', dir))], {cwd: root, windowsHide:true});
  ({manifest, code} = JSON.parse(execFileSync('python', ['-c',
    "import json,sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); assert z.namelist()==['extension.json','dist/index.js']; print(json.dumps(dict(manifest=json.loads(z.read('extension.json')),code=z.read('dist/index.js').decode())))",
    fileURLToPath(pkg)], {cwd:root,encoding:'utf8',windowsHide:true})));
});
function fixture({client=false, moved=false, wrongParent=false, projectError=false, projectDelay=false, absent=false}={}) {
  let reads=0, samples=0;
  const messages=[];
  const host={sys_Environment:{isClient:()=>client},
    dmt_Project:{getCurrentProjectInfo:()=>{reads++; if(projectError) throw Error('private detail'); return projectDelay ? new Promise(resolve=>setTimeout(()=>resolve({uuid:'cloud-1'}),35)) : {uuid:'cloud-1',account:'private detail'};}},
    dmt_SelectControl:absent ? undefined : {getCurrentDocumentInfo:()=>({uuid:moved&&++samples===2?'page-2':'page-1',tabId:'tab-1',parentProjectUuid:wrongParent?'other':'cloud-1',documentType:1})},
    sys_FileManager:{getProjectFile:async()=>({name:'candidate.epro2'})},
    sys_FileSystem:{saveFile:async()=>{}},
    sys_Dialog:{showInformationMessage:message=>messages.push(message)}};
  const globals={eda:host,setTimeout,clearTimeout,performance,crypto:webcrypto,Blob,ArrayBuffer};
  runInNewContext(code,globals);
  return {api:globals.edaEsbuildExportName,host,messages,reads:()=>reads};
}
test('packaged schematic menu is explicit, samples stable identity and excludes account data', async()=>{
  assert.deepEqual(Object.keys(manifest.headerMenus),['schematic']);
  assert.deepEqual(manifest.activationEvents,{});
  const {api,messages,reads}=fixture();
  assert.equal(reads(),0);
  const result=await api[manifest.headerMenus.schematic[0].menuItems[0].registerFn]();
  assert.equal(reads(),2);
  assert.equal(result.state,'context-candidate');
  assert.equal(result.context.page_id,'page-1');
  assert.equal(result.revision_authority,'unknown');
  assert.equal(result.fresh_readback,'not-run');
  assert.equal(result.project_export,'candidate');
  assert.equal(result.engineering_verified,false);
  assert.equal(messages.length,1);
  assert.doesNotMatch(messages[0],/private detail|account/);
});
test('missing export APIs remain unsupported without invoking either API',async()=>{
  const {api,host}=fixture();
  let called=0;
  host.sys_FileManager={getProjectFile:async()=>{called++;return undefined;}};
  host.sys_FileSystem=undefined;
  const result=await api.observeBrowserContext(host);
  assert.equal(result.project_export,'unsupported');
  assert.equal(called,0);
});
for (const [input,reason] of [[{client:true},'browser-required'],[{client:0},'browser-required'],
  [{absent:true},'api-unavailable'],[{moved:true},'identity-changed'],[{wrongParent:true},'identity-unavailable'],[{projectError:true},'host-error']]) {
  test(reason+JSON.stringify(input),async()=>{
    const {api,host,reads}=fixture(input), result=await api.observeBrowserContext(host);
    assert.equal(result.reason,reason);
    assert.equal(result.context,null);
    assert.doesNotMatch(JSON.stringify(result),/private detail/);
    if (['browser-required','api-unavailable'].includes(reason)) assert.equal(reads(),0);
  });
}
test('timeout ignores late host return and never reads the document or starts a second sample',async()=>{
  const {api,host,reads}=fixture({projectDelay:true});
  let documents=0;
  host.dmt_SelectControl.getCurrentDocumentInfo=()=>{documents++;};
  assert.equal((await api.observeBrowserContext(host,10)).reason,'timeout');
  await new Promise(resolve=>setTimeout(resolve,50));
  assert.equal(reads(),1);
  assert.equal(documents,0);
});
test('concurrent menu click does not dispatch another observation',async()=>{
  const {api,reads}=fixture({projectDelay:true});
  const first=api.probeOnlineContext();
  assert.equal((await api.probeOnlineContext()).reason,'busy');
  assert.equal((await first).state,'context-candidate');
  assert.equal(reads(),2);
});
test('digest menu reads once without saveFile and keeps project bytes private',async()=>{
  const {api,host,messages}=fixture();
  host.sys_FileSystem=undefined;
  let calls=0;
  host.sys_FileManager.getProjectFile=async(...args)=>{
    assert.deepEqual(args,[undefined,undefined,'epro2']);calls++;return new Blob(['private detail']);
  };
  const view=await api.probeOnlineContext();
  assert.equal(calls,0);
  assert.equal(view.capabilities.read_project,true);
  assert.equal(view.capabilities.save_file,false);
  const result=await api[manifest.headerMenus.schematic[0].menuItems[1].registerFn]();
  assert.equal(result.state,'digest-candidate');
  assert.equal(result.artifact.sha256,createHash('sha256').update('private detail').digest('hex'));
  assert.equal(result.artifact.persisted,false);
  assert.equal(result.revision_authority,'unknown');
  assert.equal(result.engineering_verified,false);
  assert.equal(calls,1);
  assert.doesNotMatch(messages.join(''),/private detail/);
});
test('digest rejects missing, empty, excessive and denied exports without downloading',async()=>{
  const {api,host,messages}=fixture();
  let saves=0,reads=0;
  host.sys_FileSystem.saveFile=()=>saves++;
  const large=new Blob(['x']);
  Object.defineProperty(large,'size',{value:16*1024*1024+1});
  large.arrayBuffer=()=>reads++;
  for(const file of [undefined,{},new Blob(),large]){
    host.sys_FileManager.getProjectFile=async()=>file;
    assert.equal((await api.probeOnlineDigest()).reason,'invalid-export');
  }
  host.sys_FileManager.getProjectFile=async()=>{throw Error('private detail')};
  assert.equal((await api.probeOnlineDigest()).reason,'host-error');
  delete host.sys_FileManager;
  assert.equal((await api.probeOnlineDigest()).reason,'api-unavailable');
  assert.equal(saves+reads,0);
  assert.doesNotMatch(messages.join(''),/private detail/);
});
test('changed page discards digest and both commands share the busy guard',async()=>{
  const {api,host}=fixture({moved:true});
  host.sys_FileManager.getProjectFile=async()=>new Blob(['x']);
  const reading=api.probeOnlineDigest();
  assert.equal((await api.probeOnlineContext()).reason,'busy');
  const result=await reading;
  assert.equal(result.reason,'identity-changed');
  assert.equal(result.artifact,undefined);
  assert.equal(result.context,null);
});
