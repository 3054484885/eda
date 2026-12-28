import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {mkdtemp,realpath,rmdir,unlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {validateNativeE5PrimitiveIds,verifyNativeE5ReaderFrame,verifyNativeE5JobSidecars,compareNativeE5PinDeclarations,observeNativeE5EndpointReadback,observeNativeE5EndpointAndPairReadback} from '../build/native-e5-endpoint-readback.js';
import {ENGINE_SHA256} from '../build/owned-host-probe.cjs';
import {projectScopedMultiunitEndpoints} from '../build/scoped-multiunit-endpoints.js';
import {E5_JOB_RUNNER_SHA256} from '../build/owned-e5-job-launcher.js';
import {compareBatteryEndpoints,checkDesignCensus} from '../build/native-e5-endpoint-readback.js';

function batteryFixture(){
  const board='1bfbe5b1d177788a',page='e187997236cb4f72b65467e1c5f6316f',pcb='f61d39bb179e4f0994d11938c0c3db5e';
  const net={raw_name:'bus',endpoints:[]},projection={components:[],nets:[net]},source={components:[],correspondences:[]};
  for(const [i,id] of ['e1599','e1651','outside'].entries()){
    const selected=i<2,sch={document_uuid:page,atom_id:id},part={document_uuid:pcb,atom_id:'pcb'+i};
    const pins=[],number_candidates=[],pad_net_declarations=[];
    projection.components.push({selected,source:sch,primitive_id:id,unique_id:{value:id},designator:{value:id},
      identity_state:'matched-identity',pin_coverage:'exact',footprint_state:'unknown',pins,
      device_footprint:{value:'fp'},enet_component:{identity:{Footprint:'fp'}}});
    source.components.push({board,source:part,pad_net_declarations});
    source.correspondences.push({board,unique_id:id,state:'identity-candidate',schematic:[sch],pcb:[part],number_candidates,
      comparisons:{device:'equal-source-claims',designator:'equal-source-claims',footprint:'unknown'}});
    for(const number of ['1','2']){
      const pin={atom_id:'pin'+number},pad={document_uuid:'fp',atom_id:'pad'+number},pointer='/'+id+'/'+number;
      pins.push({source:pin,state:'matched-pin',number:{value:number},enet_pin:{net:'bus',pointer}});
      net.endpoints.push({component_id:id,pin_id:number,source_pointer:pointer,membership:selected?'selected':'external-mapped-page-pin',
        source_mapping:{component_source:sch,pin_source:pin,selected}});
      const d={source:{document_uuid:pcb,atom_id:pointer},component_id:part.atom_id,local_pad_id:pad.atom_id,
        pad_number:number,net_name:'bus',template_pad:pad,state:'exact-template-reference'};
      pad_net_declarations.push(d);
      number_candidates.push({number,state:'number-equality-candidate',pins:[pin],pads:[pad],net_declarations:[d]});
    }
  }
  return {projection,source};
}
test('OpenBattery compares external as well as selected rows and requires the frozen selection',()=>{
  const {projection,source}=batteryFixture();
  const {comparison,components}=compareBatteryEndpoints(projection,source);
  assert.equal(comparison.state,'equal-source-declarations');
  assert.equal(comparison.endpoints.length,6);
  assert.equal(components.flatMap(c=>c.rows).length,4);
  assert.equal(comparison.physical_mapping,'not-verified');
  projection.components[0].selected=false;
  assert.throws(()=>compareBatteryEndpoints(projection,source),/selection/);
});
test('OpenBattery rejects missing, conflicting, ambiguous and reverse-only declarations',()=>{
  for(const mutate of [
    (p,s,g,row)=>row.pads.push(row.pads[0]),
    (p,s,g,row)=>row.net_declarations[0].net_name='other',
    (p,s,g,row)=>row.net_declarations[0].template_pad={atom_id:'wrong'},
    (p,s,g,row)=>row.net_declarations[0].net_name='',
    (p,s,g)=>s.correspondences.push(g),
    (p,s,g)=>g.comparisons.device='unknown',
    (p,s,g)=>g.board='other',
    p=>p.components[2].device_footprint=null,
    p=>p.nets[0].endpoints.pop(),
    p=>p.nets[0].endpoints[4].source_mapping=null,
    p=>p.nets[0].endpoints[4].source_pointer='wrong',
    (p,s)=>s.components[2].pad_net_declarations.push({net_name:'bus',source:{atom_id:'extra'}}),
  ]){
    const {projection:p,source:s}=batteryFixture(),g=s.correspondences[2];
    mutate(p,s,g,g.number_candidates[0]);
    assert.equal(compareBatteryEndpoints(p,s).comparison.state,'incomplete-or-conflicting',String(mutate));
  }
});

const sha=value=>createHash('sha256').update(value).digest('hex');
function frameFixture(){
  const project='a'.repeat(64),page='b'.repeat(32),board='c'.repeat(16),tab=page+'@'+project;
  const enet=Buffer.from(JSON.stringify({version:'2.0.0',projectId:project,components:{u:{pinInfoMap:{'1':{net:'GND'}}},outside:{pinInfoMap:{'1':{net:'GND'}}}}}));
  const archive=Buffer.from('original archive bytes');
  const artifact=raw=>({size:raw.length,sha256:sha(raw),base64:raw.toString('base64')});
  const request={schema_version:1,kind:'owned-project-export-request',archiveOnly:true,captureEnet:true,maxBytes:786432,page:{project_uuid:project,page_uuid:page}};
  const context={uuid:page,parentProjectUuid:project,tabId:tab,documentType:1};
  const payload={project:{uuid:project},board_uuid:board,board_identity:'manifest-bound-host-board-uuid-unavailable',scope:'archive-context-only',design_write:'not-run',engineering_verified:false,after:context,
    project_export:{status:'project-archive-exported-unverified',request,design_write:'not-run',engineering_verified:false,before:context,after:context,
      file:artifact(archive),enet:{...artifact(enet),project_uuid:project,context_page_uuid:page,context_tab_id:tab,page_scope:'unknown',revision_authority:'unknown'}}};
  const raw=structuredClone(payload);raw.project_export.file.sha256=null;raw.project_export.enet.sha256=null;
  const launch={supervisor_run_id:'reader-run',project_uuid:project,page_uuid:page,board_uuid:board,pid:1234};
  const probe={schema_version:1,kind:'owned-host-startup-probe',status:'probe-operations-returned',host_started:true,
    mode:'project-export',design_write:'not-run',supervisor_run_id:'reader-run',pid:1234,engine_sha256:ENGINE_SHA256,
    host_observation:{active_before:true,reused:false,active_after_dispose:false,editor:{window_destroyed:true,renderer_id:1,session_id:'session',
      handshake:{scope:'read-only-handshake',design_write:'not-run',ack:{ok:true,accepted:true,invocationId:'operation'},
        frame:{sessionId:'session',invocationId:'operation',reply:{ok:true,json:JSON.stringify(raw)}},payload}}}};
  return {probe,launch,request,archive,enet};
}
const verify=value=>verifyNativeE5ReaderFrame(value.probe,value.launch,value.request,value.archive,value.enet);

test('fixed selection rejects unknown data shapes and preserves exact primitive IDs',()=>{
  const ids=['e1','e2'];const selected=validateNativeE5PrimitiveIds(ids);ids[0]='changed';
  assert.deepEqual(selected,['e1','e2']);assert.ok(Object.isFrozen(selected));
  for(const value of [null,{},[],['e1','e1'],[''],['e1\n'],[1],Array(513).fill('id')])assert.throws(()=>validateNativeE5PrimitiveIds(value));
});

test('reader raw frame binds exact artifacts but keeps revision and ENET scope unknown',()=>{
  const input=frameFixture(),raw=input.probe.host_observation.editor.handshake.frame.reply.json;
  const result=verify(input);
  assert.equal(result.enet_sha256,sha(input.enet));assert.equal(result.enet_bytes,input.enet.length);
  assert.equal(result.revision_authority,'unknown');assert.equal(result.enet_page_scope,'unknown');
  assert.equal(result.producer_authenticated,false);assert.equal(result.atomic_snapshot,false);
  assert.equal(input.probe.host_observation.editor.handshake.frame.reply.json,raw,'verification must not overwrite original raw frame');
});

test('wrong run, page, process or project cannot reuse the reader frame',()=>{
  for(const mutate of [v=>{v.launch.supervisor_run_id='other-run';},v=>{v.launch.pid=9999;},v=>{v.launch.project_uuid='f'.repeat(64);},
    v=>{v.launch.page_uuid='f'.repeat(32);},v=>{v.launch.board_uuid='f'.repeat(16);},v=>{v.probe.host_observation.editor.handshake.frame.sessionId='other-session';}]){
    const input=frameFixture();mutate(input);assert.throws(()=>verify(input));
  }
});

test('board observation basis stays explicit and unknown basis cannot authenticate a board',()=>{
  const input=frameFixture(),hand=input.probe.host_observation.editor.handshake;
  assert.equal(verify(input).board_identity,'manifest-bound-host-board-uuid-unavailable');
  hand.payload.board_identity='caller-verified-board';const raw=JSON.parse(hand.frame.reply.json);raw.board_identity='caller-verified-board';hand.frame.reply.json=JSON.stringify(raw);
  assert.throws(()=>verify(input),/board identity/);
});

function jobFixture(){
  const {probe,launch}=frameFixture();
  Object.assign(launch,{schema_version:1,kind:'e5-coordinator-host-launch',role:'reader',process_creation_filetime:'20'});
  const receipt={kind:'e5-job-runner',state:'candidate',engineering_verified:false,runner_pid:500,runner_creation_filetime:'10',
    root_pid:launch.pid,root_creation_filetime:'20',assignment_complete:true,query_complete:true,breakaway_ok_flag_set:false,
    silent_breakaway_ok_flag_set:false,active_process_count:0,job_limit_flags:0x2000,exit_code:0,job_name:'job-test'};
  const probeBytes=Buffer.from(JSON.stringify(probe));
  const job={state:'host-process-bound-candidate',engineering_verified:false,host_receipt_sha256:sha(probeBytes),job:{state:'candidate',engineering_verified:false,
    runner_sha256:E5_JOB_RUNNER_SHA256,runner_pid:500,runner_exit_code:0,runner_signal:null,receipt,raw_stdout_utf8:JSON.stringify(receipt)+'\n',
    job_exit_observation:{active_process_count:0,job_name:'job-test',inspector_pid:501}}};
  job.job.receipt_bytes=Buffer.byteLength(job.job.raw_stdout_utf8);
  const life={pid:launch.pid,supervisor_run_id:launch.supervisor_run_id,exit_code:0,exited:true,engineering_verified:false};
  const coordinatorRole={run_id:launch.supervisor_run_id,root_pid:launch.pid,state:job.state,job_state:job.job.state,host_receipt_sha256:job.host_receipt_sha256};
  return {launch,probe,job,life,coordinatorRole,probeBytes};
}
const verifyJob=v=>verifyNativeE5JobSidecars('reader',v.launch,v.probe,v.job,v.life,v.coordinatorRole,v.probeBytes);
test('paired replay binds PCB reader job to its specific read-only mode',()=>{
  for(const mode of ['paired-netlists-readonly','netlist-file-readonly','project-export','e5-writer']){
    const {launch,probe,job,life,coordinatorRole}=jobFixture();
    Object.assign(launch,{role:'pcb-reader',mode});probe.mode=mode;
    const raw=Buffer.from(JSON.stringify(probe));
    coordinatorRole.host_receipt_sha256=job.host_receipt_sha256=sha(raw);
    const check=()=>verifyNativeE5JobSidecars('pcb-reader',launch,probe,job,life,coordinatorRole,raw);
    if(mode.endsWith('-readonly'))assert.equal(check().engineering_verified,false);
    else assert.throws(check);
    launch.mode=mode==='netlist-file-readonly'?'paired-netlists-readonly':'netlist-file-readonly';
    assert.throws(check);
  }
});
test('native Job sidecars require real zero exits, exact captured byte length and a distinct inspector',()=>{
  assert.equal(verifyJob(jobFixture()).state,'candidate-consistent');
  for(const mutate of [
    v=>{v.job.error='host failed';},v=>{v.job.job.error='runner failed';},v=>{v.coordinatorRole.error='incomplete';},
    v=>{v.job.job.engineering_verified=true;},v=>{v.life.engineering_verified=true;},v=>{delete v.job.job.engineering_verified;},
    v=>{const j=v.job.job;delete j.receipt.job_name;delete j.job_exit_observation.job_name;
      j.raw_stdout_utf8=JSON.stringify(j.receipt);j.receipt_bytes=Buffer.byteLength(j.raw_stdout_utf8);},
    v=>{v.job.job.receipt.exit_code=1;v.job.job.raw_stdout_utf8=JSON.stringify(v.job.job.receipt);v.job.job.receipt_bytes=Buffer.byteLength(v.job.job.raw_stdout_utf8);},
    v=>{v.job.job.runner_exit_code=1;},v=>{v.job.job.runner_signal='SIGTERM';},v=>{v.life.exit_code=1;},
    v=>{v.job.job.receipt_bytes++;},v=>{v.job.job.job_exit_observation.inspector_pid=0;},v=>{v.job.job.job_exit_observation.inspector_pid=500;},
    v=>{v.coordinatorRole.state='verified';},v=>{v.coordinatorRole.job_state='blocked';},v=>{v.coordinatorRole.host_receipt_sha256='0'.repeat(64);},
    v=>{v.job.host_receipt_sha256='0'.repeat(64);},v=>{v.coordinatorRole.run_id='other-run';},
  ]){const invalid=jobFixture();mutate(invalid);assert.throws(()=>verifyJob(invalid));}
});

test('replaced ENET and omitted boundary export pin are rejected against captured frame bytes',()=>{
  const input=frameFixture();input.enet=Buffer.from('different export');assert.throws(()=>verify(input),/artifact bytes/);
  const omitted=frameFixture(),parsed=JSON.parse(omitted.enet);delete parsed.components.outside.pinInfoMap['1'];
  omitted.enet=Buffer.from(JSON.stringify(parsed));assert.throws(()=>verify(omitted),/artifact bytes/);
});

test('raw frame substitutions, duplicate members and fabricated normalized fields fail closed',()=>{
  for(const mutate of [
    hand=>{const raw=JSON.parse(hand.frame.reply.json);raw.project.uuid='other';hand.frame.reply.json=JSON.stringify(raw);},
    hand=>{hand.payload.unobserved='invented';},
    hand=>{hand.frame.reply.json='{"project_export":{},"project_export":{}}';},
    hand=>{const raw=JSON.parse(hand.frame.reply.json);raw.project_export.enet.sha256=hand.payload.project_export.enet.sha256;hand.frame.reply.json=JSON.stringify(raw);},
  ]){const input=frameFixture();mutate(input.probe.host_observation.editor.handshake);assert.throws(()=>verify(input));}
  const upgraded=frameFixture(),hand=upgraded.probe.host_observation.editor.handshake;
  hand.payload.project_export.enet.page_scope='verified';const raw=JSON.parse(hand.frame.reply.json);raw.project_export.enet.page_scope='verified';hand.frame.reply.json=JSON.stringify(raw);
  assert.throws(()=>verify(upgraded),/scope cannot be upgraded/);
});

const locator=(id)=>({path:'sch/page.esch2',sha256:'d'.repeat(64),document_uuid:'page',document_type:'SYMBOL',atom_id:id,line:1});
function declarationFixture(){
  const first={primitive_id:'s1',selected:true,unique_id:{value:'u1'},designator:{value:'U1'},identity_state:'matched-identity',identity_issues:[],pin_coverage:'exact',
    footprint:{state:'missing',value:null},device_footprint:{value:'meta-footprint'},pins:[{number:{value:'1'},name:{value:'P'},source:locator('p1'),
      state:'matched-pin',enet_pin:{net:'GND'},network_state:'reported-network'}]};
  const second={...structuredClone(first),primitive_id:'s2',unique_id:{value:'h2'},designator:{value:'H2'},pins:[{...structuredClone(first.pins[0]),source:locator('p2')}]};
  const c1={...structuredClone(first),primitive_id:'c1',selected:false,unique_id:{value:'outside'},designator:{value:'C1'},
    identity_state:'identity-conflict-or-unknown',identity_issues:['unknown-source-device','enet-device-mismatch'],
    device:{state:'empty-reported',value:'',claims:[{value:'',source:locator('device-attr')}]},symbol:{state:'explicit',value:'symbol'},
    enet_component:{identity:{Device:'enet-device'}}};
  const projection={components:[first,second,c1],nets:[{raw_name:'GND',state:'external-endpoints',endpoints:[
    {component_id:'u1',pin_id:'1',membership:'selected',source_mapping:{pin_source:locator('p1')}},
    {component_id:'h2',pin_id:'1',membership:'selected',source_mapping:{pin_source:locator('p2')}},
    {component_id:'outside',pin_id:'1',membership:'outside-selected-ids-export-only',source_mapping:null},
  ]}]};
  const locators={components:[['U1','s1'],['H2','s2']].map(([designator,id])=>({designator,rows:[{number:'1',schematic_instance:{atom_id:id},
    footprint_pad:locator('pad-'+id),pcb_pad_net:{net_name:'GND',source:locator('padnet-'+id)},symbol_binding:{basis:'source-candidate'}}]}))};
  return {projection,locators};
}

test('selected declaration comparison retains every boundary and explicit empty source Device conflict',()=>{
  const {projection,locators}=declarationFixture();const result=compareNativeE5PinDeclarations(projection,locators);
  assert.equal(result.summary.selected_pin_rows,2);assert.equal(result.summary.equal_source_net_declarations,2);
  assert.equal(result.summary.boundary_endpoint_references,1);assert.equal(result.summary.unresolved_external_endpoint_references,1);
  assert.equal(result.boundary_endpoints[0].component_id,'outside');
  const conflict=result.unresolved_external_components[0].source_candidates[0];
  assert.equal(conflict.device.state,'empty-reported');assert.equal(conflict.device.value,'');assert.equal(conflict.enet_component.identity.Device,'enet-device');
  assert.equal(result.footprint_inheritance[0].instance_claim.state,'missing');assert.equal(result.physical_mapping,'not-verified');
});

test('missing pad data and unequal networks remain explicit rows rather than false success',()=>{
  const {projection,locators}=declarationFixture();locators.components[0].rows[0].pcb_pad_net.net_name='other';locators.components[1].rows=[];
  const result=compareNativeE5PinDeclarations(projection,locators);
  assert.equal(result.rows.length,2);assert.equal(result.summary.conflicting_source_net_declarations,1);assert.equal(result.summary.unmapped_selected_pin_rows,1);
  assert.equal(result.rows[1].footprint_pad,null);assert.equal(result.rows[1].state,'missing-or-ambiguous-source-declaration');
});

test('unknown selection and missing native run refuse before producing a candidate',async()=>{
  await assert.rejects(observeNativeE5EndpointReadback('D:\\missing-native-fixture',['e1','e1']),/distinct/);
  await assert.rejects(observeNativeE5EndpointReadback('D:\\missing-native-fixture',['absent']));
});

test('combined replay refuses invalid selection and an incomplete paired capture',async t=>{
  await assert.rejects(observeNativeE5EndpointAndPairReadback('C:\\invalid',['e1','e1'],true,'C:\\invalid'),/distinct/);
  await assert.rejects(observeNativeE5EndpointAndPairReadback('C:\\invalid',['e1'],true,'C:\\invalid'),/absolute D:/);
  if(process.platform!=='win32') return t.skip('Windows D-only evidence paths');
  const root=await mkdtemp(join(await realpath(tmpdir()),'m41-pair-incomplete-'));
  const coordinator=join(root,'coordinator-result.json');
  t.after(async()=>{await unlink(coordinator);await rmdir(root);});
  await writeFile(coordinator,'{"kind":"unverified-test-input"}');
  await assert.rejects(observeNativeE5EndpointAndPairReadback('C:\\invalid',['e1'],true,root),
    error=>error.code==='ENOENT'&&error.path.endsWith('pcb-reader\\launch-request.json'));
});

test('existing endpoint projection rejects selected IDs absent from the exact source page',()=>{
  const page='a'.repeat(32),project='b'.repeat(64);
  const binding={doc_type:'SCH_PAGE',uuid:page,board:'c'.repeat(16),parent:'d'.repeat(32),path:'sch/page.esch2',
    observation:{source:{sha256:'e'.repeat(64)},documents:[{uuid:page,doc_type:'SCH_PAGE',atoms:[]}]}};
  const net=Buffer.from(JSON.stringify({version:'2.0.0',projectId:project,designRule:{},differentialPair:{},netClass:{},equalLengthNetGroup:{},components:{x:{props:{'Unique ID':'x',Designator:'X'},
    pinInfoMap:{'1':{number:'1',name:'1',net:'GND'}}}}}));
  assert.throws(()=>projectScopedMultiunitEndpoints(binding,net,project,['absent-source-primitive']),/Selection must contain distinct selected-page/);
});

test('CLI accepts only run root and selection; it does not run arbitrary options',()=>{
  const cli=fileURLToPath(new URL('../build/native-e5-endpoint-readback-cli.js',import.meta.url));
  const result=spawnSync(process.execPath,[cli,'--command','[]','extra'],{encoding:'utf8',windowsHide:true,timeout:10000});
  assert.equal(result.status,1);assert.match(result.stderr,/Expected native D:/);assert.equal(result.stdout,'');
});

test('archive and page replay require exactly one native run and refuse partial or combined inputs',()=>{
  const cli=fileURLToPath(new URL('../build/native-e5-coverage-cli.js',import.meta.url));
  for(const args of [[],[''],['C:\\wrong'],['D:\\absent','--project-tree']]){
    const r=spawnSync(process.execPath,[cli,'D:\\absent','--paired-run',...args],{encoding:'utf8',windowsHide:true,timeout:10000});
    assert.equal(r.status,1);assert.equal(r.stdout,'');assert.equal(JSON.parse(r.stderr).state,'blocked');
  }
  for(const mode of ['--archive-tree','--archive-design','--page-census','--footprint-claims'])for(const extra of [[],['--project-tree'],['--archive-geometry']]){
    const result=spawnSync(process.execPath,[cli,'D:\\missing-native-fixture',mode,...extra],
      {encoding:'utf8',windowsHide:true,timeout:10000});
    assert.equal(result.status,1);
    assert.equal(result.stdout,'');
    const error=JSON.parse(result.stderr);
    assert.equal(error.state,'blocked');
    assert.equal(error.engineering_verified,false);
    assert.equal(error.error.startsWith('Expected one canonical'),extra.length>0);
  }
});

test('design audit binds both record counts, document identity and revision limits',()=>{
  const pcb={uuid:'p',doc_type:'PCB'},page={uuid:'s',doc_type:'SCH_PAGE'},head={revision_authority:'unknown'};
  const docs=[{...pcb,source_records:5,archive_records:4},{...page,source_records:4,archive_records:4}];
  const check=[{...pcb,head,non_placeholder_rows:2,tombstones:1,placeholders:{unchanged:0,changed:1,source_only:1,
    archive_only:0,changes:[{state:'changed'},{state:'source_only'}],meaning:'unknown'}},
    {...page,head,page_and_symbols:[{...page,body_rows:3,unchanged_rows:1,marked_rows:2,tombstones:0}]}];
  checkDesignCensus(docs,check);
  for(const mutate of [a=>a.pop(),a=>a.reverse(),a=>a[0].uuid='other',a=>a[0].head.revision_authority='verified',
    a=>a[0].placeholders.source_only=false,a=>a[0].placeholders.changes.pop(),a=>a[0].non_placeholder_rows--,
    a=>a[1].page_and_symbols[0].marked_rows++,a=>a[1].page_and_symbols[0].uuid='foreign']){
    const a=structuredClone(check);mutate(a);
    assert.throws(()=>checkDesignCensus(docs,a),/census mismatch/);
  }
});
