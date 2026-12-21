import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, realpath, readFile, writeFile, rm, rename} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {verifyE5InventoryAudit,verifyE5InventoryEndpointsAudit} from '../build/independent-host-readback.js';
import {sealActiveEnet} from '../build/seal-active-enet.js';
import {createOwnedEnetCaptureReader} from '../build/owned-dual-enet-files.js';
import {runIndependentHostReadback} from '../build/owned-independent-readback-runner.js';

const windowsFixture = {skip: process.platform !== 'win32' && 'requires Windows and a D: project temp directory'};

async function fixtureRoot(t, label) {
  const temp = await realpath(tmpdir());
  assert.match(temp, /^D:\\/i, 'load scripts/project-env.ps1 before running this test');
  const projectTemp = fileURLToPath(new URL('../../../.runtime/tmp', import.meta.url));
  assert.equal(temp.toLowerCase(), projectTemp.toLowerCase(), 'load scripts/project-env.ps1 for this worktree');
  const root = await mkdtemp(join(temp, label));
  t.after(async () => {
    const resolved = await realpath(root);
    assert.equal(resolved.toLowerCase(), root.toLowerCase());
    assert.equal(dirname(resolved).toLowerCase(), temp.toLowerCase());
    await rm(resolved, {recursive: true, force: true});
  });
  return root;
}

const sha=b=>createHash('sha256').update(b).digest('hex');
const inventoryHash=files=>sha(JSON.stringify([...files].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([path,b])=>({path,bytes:b.byteLength,sha256:sha(b)}))));

const ids=[{kind:'manifest',id:'Power.eprj3'},{kind:'inventory',id:'whole-tree'},{kind:'schematic-config',id:'sch/Main/Main.ecfg'},{kind:'schematic-page',id:'sch/Main/Page.esch2'},{kind:'pcb-page',id:'pcb/Power.epcb2'},{kind:'enet',id:'power.enet'}];

for (const scenario of ['consistent','missing-capture','missing-enet','capture-saved','capture-reopened','capture-reopened-dispose-failure','first-export','first-close-exit','second-open','second-mutable-baseline','second-export','second-dispose','source-drift','source-unavailable']) test('runner lifecycle: '+scenario, windowsFixture, async t=>{
  const omitEnet=scenario==='missing-enet';
  const root=await fixtureRoot(t,'m41-e5-runner-');
  const source=join(root,'source'), first=join(root,'first'), second=join(root,'second'), out=join(root,'out');
  await mkdir(join(source,'sch','Main'),{recursive:true}); await mkdir(join(source,'pcb'),{recursive:true});
  const manifest=JSON.stringify({format:'folder',profile:{boards:{b:{uuid:'b'}},schematics:{s:{uuid:'s',name:'Main',board:'b'}},sheets:{p:{uuid:'p',schematic_uuid:'s',title:'Page'}},pcbs:{c:{uuid:'c',title:'Power',board:'b'}},panels:{}}});
  await writeFile(join(source,'Power.eprj3'),manifest); await writeFile(join(source,'sch','Main','Main.ecfg'),'sch config'); await writeFile(join(source,'sch','Main','Page.esch2'),'sch page'); await writeFile(join(source,'pcb','Power.epcb2'),'pcb page');
  const captures={};
  const captureFailurePhase=scenario.startsWith('capture-')?(scenario==='capture-saved'?'saved':'reopened'):undefined;
  const disposeFailed=scenario==='capture-reopened-dispose-failure';
  const capturedPhases=[], disposedPhases=[];
  const privateDiagnostic='private capture path and raw ENET payload';
  let starts=0; const driver={preflight:async()=>{},start:async({runId,isolationRoot,projectRoot,sourceSnapshot,snapshotId,phase})=>{ starts++;
    const drift=async boundary=>{ if (scenario===boundary) await writeFile(join(projectRoot,'Power.eprj3'), manifest+' '); };
        if (phase==='second') await drift('second-open');
    if (phase==='second' && scenario==='second-mutable-baseline') {
      const changed = manifest+' ';
      await writeFile(join(projectRoot,'Power.eprj3'),changed);
      sourceSnapshot.set('Power.eprj3',Buffer.from(changed));
    }
    if (starts === 2) await new Promise(resolve=>setTimeout(resolve,10));
    const enet=sha('enet'); const artifactHash=id=>id.kind==='inventory'?inventoryHash(sourceSnapshot):id.kind==='enet'?enet:sha(sourceSnapshot.get(id.id));
    const read=async()=>{
      const key=phase==='first'?'saved':'reopened';
      const context={run_id:runId,snapshot_id:snapshotId,project_uuid:phase,host_session_id:`${phase}-session`,schematic_document_uuid:'p',pcb_document_uuid:'c'};
      const directory=join(isolationRoot,'exports');
      await mkdir(directory);
      const events={}, enet_exports={};
      for (const side of ['schematic','pcb']) {
        const bytes=Buffer.from(JSON.stringify({version:'2.0.0',projectId:phase,designRule:{},differentialPair:{},netClass:{},equalLengthNetGroup:{},
          components:{R:{props:{Designator:'R1'},pinInfoMap:{'1':{number:'1',name:'one',net:`${side}-net`}}}}}));
        const event=events[side]=sealActiveEnet(directory,{side,project_uuid:phase,document_uuid:context[`${side}_document_uuid`]},
          {run_id:runId,host_session_id:context.host_session_id,invocation_id:`${phase}-${side}`},
          {schema_version:1,kind:'active-enet-file',side,project_uuid:phase,document_uuid:context[`${side}_document_uuid`],tab_id:side,byte_length:bytes.length,base64:bytes.toString('base64')});
        enet_exports[side]={export_id:event.export_id,file_identity:event.file_identity,document_uuid:event.document_uuid,bytes:event.byte_length,sha256:event.sha256};
      }
      if (scenario!=='missing-capture' || key==='saved') captures[key]={context,reader:createOwnedEnetCaptureReader(directory,events)};
      return {enet_exports,manifest_path:'Power.eprj3',snapshot_id:snapshotId,artifacts:ids.filter(id=>!omitEnet || id.kind!=='enet').map(id=>({kind:id.kind,id:id.id,state:'observed',comparison_sha256:artifactHash(id)}))}; };
    return {run_id:runId,pid:starts===1?101:202,process_started_ms:Date.now(),isolation_root:isolationRoot,project_root:projectRoot,save:async()=>({result:'saved'}),persist:async()=>({result:'ready',pending_documents:[]}),close:async()=>{if (phase==='first') await drift('first-close-exit'); return {result:'project-closed'};},waitForExit:async()=>({exit_code:0,child_tree:'census-complete',remaining_pids:[]}),readback:async()=>{ await drift(phase+'-export'); return read(); },dispose:async()=>{disposedPhases.push(phase); if (phase==='second') { if (disposeFailed) throw new Error('synthetic dispose failure'); await drift('second-dispose'); if (scenario==='source-drift') await writeFile(join(source,'Power.eprj3'), manifest+' '); if (scenario==='source-unavailable') await rename(source,join(root,'source-moved')); }}};
  }};
  const expectedSourceInventorySha256=inventoryHash(new Map(await Promise.all([
    'Power.eprj3','sch/Main/Main.ecfg','sch/Main/Page.esch2','pcb/Power.epcb2',
  ].map(async path=>[path,await readFile(join(source,path))]))));
  const run=()=>runIndependentHostReadback({captureEnet:async(_handle,phase)=>{
    capturedPhases.push(phase);
    if (phase===captureFailurePhase) throw Object.assign(new Error(privateDiagnostic),{code:'PRIVATE_CAPTURE_CODE'});
    return captures[phase];
  },sourceRoot:source,expectedSourceInventorySha256,manifestPath:'Power.eprj3',runtimeRoot:join(root,'runtime'),scope:ids,firstIsolationRoot:first,secondIsolationRoot:second,outputRoot:out,driver});
  if (captureFailurePhase) {
    if (disposeFailed) await assert.rejects(run);
    else await assert.rejects(run,{code:'E5_ENET_CAPTURE_FAILED',message:`ENET capture failed at ${captureFailurePhase}`});
    const savedFailed=captureFailurePhase==='saved';
    assert.equal(starts,savedFailed?1:2);
    assert.deepEqual(capturedPhases,savedFailed?['saved']:['saved','reopened']);
    assert.deepEqual(disposedPhases,savedFailed?['first']:['first','second']);
    if (savedFailed) await assert.rejects(realpath(second),{code:'ENOENT'});
    const raw=await readFile(join(out,'e5-independent-readback.json'),'utf8');
    assert.ok(!raw.includes(privateDiagnostic));
    assert.deepEqual(JSON.parse(raw),{schema_version:1,kind:'independent-host-readback-capture-failure',
      status:'blocked',phase:captureFailurePhase,code:'E5_ENET_CAPTURE_FAILED'});
    assert.equal(await readFile(join(source,'Power.eprj3'),'utf8'),manifest);
    return;
  }
  if (scenario==='source-unavailable') {
    await assert.rejects(run,/Source inventory could not be read/);
    const report=JSON.parse(await readFile(join(out,'e5-independent-readback.json'),'utf8'));
    assert.equal(report.reason,'source-inventory-unavailable');
    assert.equal(report.source_input.expected_inventory_sha256,expectedSourceInventorySha256);
    return;
  }
  if (scenario==='source-drift') {
    await assert.rejects(run,/Source project changed during independent readback/);
    assert.equal(starts,2);
    const report=JSON.parse(await readFile(join(out,'e5-independent-readback.json'),'utf8'));
    assert.equal(report.status,'blocked');
    assert.equal(report.boundary,'source-after-readback');
    assert.notDeepEqual(report.before.files,report.after.files);
    assert.equal(report.verification,undefined);
    return;
  }
  if (scenario!=='consistent' && scenario!=='missing-capture' && !omitEnet) {
    const boundary=scenario==='second-mutable-baseline'?'second-open':scenario;
    await assert.rejects(run,new RegExp('Project inventory changed at '+boundary));
    const report=JSON.parse(await readFile(join(out,'e5-independent-readback.json'),'utf8'));
    assert.equal(report.status,'blocked');
    assert.equal(report.boundary,boundary);
    assert.equal(report.before.files.length,4);
    assert.equal(report.after.files.length,4);
    assert.notEqual(report.before.files.find(f=>f.path==='Power.eprj3').sha256,report.after.files.find(f=>f.path==='Power.eprj3').sha256);
    assert.equal(starts,scenario.startsWith('first')?1:2);
    assert.equal(await readFile(join(source,'Power.eprj3'),'utf8'),manifest);
    return;
  }
  const result=await run();
  if (omitEnet) {
    assert.equal(result.verification.state,'blocked');
    assert.ok(result.structural_verification.issues.some(issue=>issue.code==='artifact-coverage-incomplete'));
    } else {
    assert.equal(result.structural_verification.state,'consistent-receipts');
    assert.equal(result.verification.state,scenario==='consistent'?'consistent-dual-enet':'blocked');
    const {input,inventory_audit:audit,source_input}=JSON.parse(await readFile(join(out,'e5-independent-readback.json'),'utf8'));
    assert.equal(source_input.first_run_id,input.first.run_id);
    assert.equal(source_input.expected_inventory_sha256,expectedSourceInventorySha256);
    assert.equal(source_input.observed_inventory_sha256,expectedSourceInventorySha256);
    assert.equal(sha(JSON.stringify(source_input.files)),expectedSourceInventorySha256);
    assert.equal(verifyE5InventoryEndpointsAudit(input,audit),true);
    assert.equal(verifyE5InventoryAudit(input,audit),false);
    assert.equal(verifyE5InventoryAudit(input,audit,undefined,captures),scenario==='consistent');
    assert.equal(verifyE5InventoryAudit(input,undefined,undefined,captures),false);
    const missing=structuredClone(audit);
    missing.observations.pop();
    assert.equal(verifyE5InventoryAudit(input,missing,undefined,captures),false);
    const duplicate=structuredClone(audit);
    duplicate.observations[3]=structuredClone(duplicate.observations[2]);
    assert.equal(verifyE5InventoryAudit(input,duplicate,undefined,captures),false);
    const edited=structuredClone(audit);
    edited.observations[3].snapshot.files[0].sha256=sha('changed bytes');
    assert.equal(verifyE5InventoryAudit(input,edited,undefined,captures),false);
    const wrongRun=structuredClone(audit);
    wrongRun.input_sha256=sha('different run');
    assert.equal(verifyE5InventoryAudit(input,wrongRun,undefined,captures),false);
  }
  assert.equal(result.verification.source_authenticated,false);
});

test('runner rejects a driver that reuses the first process', windowsFixture, async t=>{
  const root=await fixtureRoot(t,'m41-e5-runner-fail-'); const source=join(root,'source');
  await mkdir(join(source,'sch','Main'),{recursive:true}); await mkdir(join(source,'pcb'),{recursive:true});
  await writeFile(join(source,'Power.eprj3'),JSON.stringify({format:'folder',profile:{boards:{b:{uuid:'b'}},schematics:{s:{uuid:'s',name:'Main',board:'b'}},sheets:{p:{uuid:'p',schematic_uuid:'s',title:'Page'}},pcbs:{c:{uuid:'c',title:'Power',board:'b'}},panels:{}}})); await writeFile(join(source,'sch','Main','Main.ecfg'),'x'); await writeFile(join(source,'sch','Main','Page.esch2'),'x'); await writeFile(join(source,'pcb','Power.epcb2'),'x');
  const driver={preflight:async()=>{},start:async({runId,isolationRoot,projectRoot})=>({run_id:runId,pid:77,process_started_ms:100,isolation_root:isolationRoot,project_root:projectRoot,save:async()=>({result:'saved'}),persist:async()=>({result:'ready',pending_documents:[]}),close:async()=>({result:'project-closed'}),waitForExit:async()=>({exit_code:0,child_tree:'census-complete',remaining_pids:[]}),readback:async()=>({manifest_path:'Power.eprj3',snapshot_id:'frozen',artifacts:[]}),dispose:async()=>{}})};
  await assert.rejects(()=>runIndependentHostReadback({sourceRoot:source,manifestPath:'Power.eprj3',runtimeRoot:join(root,'runtime'),scope:ids,firstIsolationRoot:join(root,'a'),secondIsolationRoot:join(root,'b'),outputRoot:join(root,'out'),driver}),/Second process is not independent/);
});

test('runner rejects an existing second isolation root before starting either host', windowsFixture, async t=>{
  const root=await fixtureRoot(t,'m41-e5-runner-preflight-');
  const source=join(root,'source'), second=join(root,'second');
  await mkdir(source); await mkdir(second);
  const driver={preflight:async()=>{},start:async()=>assert.fail('host start was called')};
  await assert.rejects(()=>runIndependentHostReadback({sourceRoot:source,manifestPath:'Power.eprj3',runtimeRoot:join(root,'runtime'),scope:ids,firstIsolationRoot:join(root,'first'),secondIsolationRoot:second,outputRoot:join(root,'out'),driver}),/Fresh directory required/);
});


test('E5 rejects a pinned fixture with a changed sibling before creating output or starting the host', windowsFixture, async t=>{
  const root=await fixtureRoot(t,'m41-e5-source-pin-');
  const source=join(root,'source'), first=join(root,'first'), second=join(root,'second'), out=join(root,'out');
  await mkdir(join(source,'pcb'),{recursive:true});
  await writeFile(join(source,'Power.eprj3'),'manifest');
  await writeFile(join(source,'pcb','Power.epcb2'),'different');
  const expectedSourceInventorySha256=inventoryHash(new Map([
    ['Power.eprj3',Buffer.from('manifest')],['pcb/Power.epcb2',Buffer.from('original!')],
  ]));
  const driver={preflight:async()=>{},start:async()=>assert.fail('host start was called')};
  await assert.rejects(()=>runIndependentHostReadback({sourceRoot:source,expectedSourceInventorySha256,
    manifestPath:'Power.eprj3',runtimeRoot:join(root,'runtime'),scope:ids,firstIsolationRoot:first,
    secondIsolationRoot:second,outputRoot:out,driver}),/Source inventory SHA-256 does not match/);
  for (const path of [first,second,out]) await assert.rejects(realpath(path),{code:'ENOENT'});
});

for (const [label, contents, code] of [
  ['multiple schematic pages', Buffer.from(JSON.stringify({profile:{
    boards:{b:{uuid:'b'},other:{uuid:'other'}},
    schematics:{s:{board:'b'},elsewhere:{board:'other'}},
    sheets:{p:{schematic_uuid:'s'},extra:{schematic_uuid:'elsewhere'}},
    pcbs:{c:{board:'b'}},panels:{panel:{uuid:'panel'}},
  }})), 'enet-document-scope-unsupported'],
  ['invalid UTF-8', Buffer.from([0xc3,0x28]), 'enet-evidence-unreadable'],
]) {
  test(`E5 capture rejects ${label} before host preflight or workspace creation`, windowsFixture, async t=>{
    const root=await fixtureRoot(t,'m41-e5-capture-scope-');
    const source=join(root,'source'), first=join(root,'first'), second=join(root,'second');
    const runtime=join(root,'runtime'), out=join(root,'output','report');
    await mkdir(source);
    await writeFile(join(source,'Power.eprj3'),contents);
    const expectedSourceInventorySha256=inventoryHash(new Map([['Power.eprj3',contents]]));
    const driver={preflight:async()=>assert.fail('host preflight was called'),start:async()=>assert.fail('host start was called')};
    await assert.rejects(()=>runIndependentHostReadback({sourceRoot:source,expectedSourceInventorySha256,
      manifestPath:'Power.eprj3',runtimeRoot:runtime,scope:ids,firstIsolationRoot:first,
      secondIsolationRoot:second,outputRoot:out,driver,captureEnet:async()=>assert.fail('host capture was called')}),{code});
    for (const path of [first,second,runtime,join(root,'output')]) await assert.rejects(realpath(path),{code:'ENOENT'});
    assert.deepEqual(await readFile(join(source,'Power.eprj3')),contents);
  });
}
