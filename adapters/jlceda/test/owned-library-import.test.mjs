import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {EventEmitter} from 'node:events';
const require=createRequire(import.meta.url);
const {validateLibraryImportRequest,runOwnedLibraryImport,verifyLibraryImportObservation}=require('../build/owned-library-import.cjs');
const {invokeOwnedAssembly}=require('../build/owned-assembly-invoke.cjs');
const {buildOwnedAssemblyCommand}=await import('../build/owned-assembly-command.js');
const page={project_uuid:'a'.repeat(64),page_uuid:'b'.repeat(16)};
function request(){const bytes=Buffer.from([80,75,3,4,0]);return {schema_version:1,kind:'owned-library-file-placement-request',page,
 context:{schematicName:'Schematic1',pageName:'P1'},file:{name:'part.elibz2',base64:bytes.toString('base64'),sha256:createHash('sha256').update(bytes).digest('hex')},
 expected:{deviceUuid:'c'.repeat(16),name:'Part',symbolUuid:'d'.repeat(16),footprintUuid:'e'.repeat(16),
 pins:[{pinNumber:'1',pinName:'1',dx:0,dy:0}],properties:{Value:'10kΩ'}},x:0,y:0};}

test('file placement request rejects hash/encoding/identity/unknown fields before execution',()=>{
 const r=request();assert.deepEqual(validateLibraryImportRequest(r,page),r);
 for(const change of [r=>r.file.sha256='0'.repeat(64),r=>r.file.base64+='=',r=>r.x=1,r=>r.code='execute',
   r=>r.expected.properties.Device='override',r=>r.expected.pins.push({...r.expected.pins[0]}),r=>r.expected.footprintUuid='']){
  const bad=request();change(bad);assert.throws(()=>validateLibraryImportRequest(bad,page));
 }
 const code=buildOwnedAssemblyCommand(r,page);assert.match(code,/runOwnedLibraryImport/);assert.doesNotThrow(()=>new Function('eda',`return (async()=>{${code}})()`));
});

function fixture(){
 const r=request();r.expected.properties.SymbolName=JSON.stringify({name:'Symbol',uuid:r.expected.symbolUuid,source:''});
 r.expected.properties.FootprintName=JSON.stringify({name:'Package',uuid:r.expected.footprintUuid,source:''});
 const doc={uuid:page.page_uuid,parentProjectUuid:page.project_uuid,documentType:1,tabId:'tab'};
 const old={uniqueId:'old',primitiveId:'old-id',designator:'U1',component:{uuid:'f'.repeat(16)}};
 const oldPart={props:{Device:old.component.uuid,Designator:'U1','Unique ID':'old'},pinInfoMap:{'1':{number:'1',name:'VDD',net:'POWER'}}};
 const before={after:doc,components:[old],netlist:JSON.stringify({projectId:page.project_uuid,components:{old:oldPart}}),
  project:{data:[{itemType:'Board',schematic:{name:'Schematic1',page:[{uuid:page.page_uuid,name:'P1'}]}}]}};
 const added={primitiveId:'new-id',designator:'R1'};
 const c={...added,uniqueId:'new',component:{uuid:r.expected.deviceUuid,name:r.expected.name},
  symbol:{uuid:r.expected.symbolUuid,name:'Symbol'},footprint:{uuid:r.expected.footprintUuid,name:'Package'},x:0,y:0,rotation:0,mirror:false};
 const props={Value:'10kΩ',Device:r.expected.deviceUuid,Symbol:r.expected.symbolUuid,Footprint:r.expected.footprintUuid,
  'Unique ID':'new',Designator:'R1'};
 const source={...added,properties:props,pins:[{pinNumber:'1',pinName:'1',x:0,y:0}],x:0,y:0,rotation:0,mirror:false};
 const after={...before,components:[old,c],netlist:JSON.stringify({projectId:page.project_uuid,components:{old:oldPart,
  new:{props:{...props,FootprintName:'Package'},pinInfoMap:{'1':{number:'1',name:'1',net:''}}}}})};
 let reads=0,writes=0,saves=0,closes=0;
 const api={sys_FileManager:{extractLibInfo:async()=>({devices:[{uuid:r.expected.deviceUuid,title:r.expected.name,
  attributes:{...r.expected.properties,Symbol:r.expected.symbolUuid,Footprint:r.expected.footprintUuid}}],
  symbols:[{uuid:r.expected.symbolUuid}],footprints:[{uuid:r.expected.footprintUuid}]})},
  sch_PrimitiveWire:{getAll:async()=>[]},sch_Drc:{check:async(_a,_b,details)=>details?[{severity:'warning'}]:false},
  dmt_SelectControl:{getCurrentDocumentInfo:async()=>doc},
  sch_SourcePrimitiveComponent:{addFromLibraryFile:async()=>{writes++;return {ok:true,value:added};},get:async()=>({ok:true,value:source})},
  sch_SourceDocument:{getPersistState:async()=>({ok:true,value:{isFolder:true,pendingDocs:[],pendingManifest:false}}),waitForPersistReady:async()=>({ok:true,value:{pendingDocs:[]}})},
  sch_Document:{save:async()=>{saves++;return true;}},dmt_EditorControl:{closeDocument:async()=>{closes++;return true;}}};
 return {r,before,after,source,added,api,read:async()=>reads++===0?before:after,counts:()=>({writes,saves,closes})};
}

test('generated renderer command runs the serialized persistence check before save and close',async()=>{
 for(const pendingManifest of [true,false]){
  const f=fixture(),api=f.api;
  api.dmt_Project={getCurrentProjectInfo:async()=>({uuid:page.project_uuid,itemType:'Project',data:[{itemType:'Board',schematic:{name:'Schematic1',page:[{itemType:'Schematic Page',uuid:page.page_uuid,name:'P1'}]}}]}),getReadyState:async()=> 'ready'};
  Object.assign(api.dmt_EditorControl,{openDocument:async()=> 'tab',waitForDocumentReady:async()=>true});
  api.sch_PrimitiveComponent={getAll:async()=>f.counts().writes?f.after.components:f.before.components};
  api.sch_Netlist={getNetlist:async()=>f.counts().writes?f.after.netlist:f.before.netlist};
  api.sch_SourceDocument.getPersistState=async()=>({ok:true,value:{isFolder:true,pendingDocs:[],pendingManifest}});
  const result=await new Function('eda',`return (async()=>{${buildOwnedAssemblyCommand(f.r,page)}})()`)(api);
  assert.deepEqual(f.counts(),{writes:1,saves:pendingManifest?0:1,closes:pendingManifest?0:1},result.error);
  if(pendingManifest)assert.match(result.error,/Folder persistence snapshot is not ready/);
  else assert.equal(result.status,'library-import-persisted-drc-findings',result.error);
 }
});
test('library descriptor projection preserves archive while verifying UUID, names, pins and business values',()=>{
 const f=fixture();validateLibraryImportRequest(f.r,page);
 const v=()=>verifyLibraryImportObservation(f.r,f.before,f.after,{before:[],current:[]},f.added,f.source);
 const check=v();assert.equal(check.property_projections.length,2);assert.equal(check.netlist.props.FootprintName,'Package');
 assert.equal(JSON.parse(f.r.expected.properties.FootprintName).name,'Package');
 for(const key of ['SymbolName','FootprintName']){const bad=structuredClone(f.r);bad.expected.properties[key]='{}';
  assert.throws(()=>validateLibraryImportRequest(bad,page),/reference descriptor/);}
});

test('actual wrong names, UUIDs, source geometry, missing pins, occupied networks and changed baselines are rejected',()=>{
 for(const alter of [f=>f.after.components[1].symbol.name='Other',f=>f.after.components[1].footprint.uuid='f'.repeat(16),
  f=>f.source.x=5,f=>f.source.pins=[],f=>f.source.properties.Value='1kΩ',
  f=>{const n=JSON.parse(f.after.netlist);n.components.new.pinInfoMap['1'].net='POWER';f.after.netlist=JSON.stringify(n);},
  f=>{f.after=structuredClone(f.after);f.after.components[0].designator='U9';},
  f=>{const n=JSON.parse(f.after.netlist);n.components.old.pinInfoMap['1'].net='OTHER';f.after.netlist=JSON.stringify(n);}
 ]){const f=fixture();alter(f);assert.throws(()=>verifyLibraryImportObservation(f.r,f.before,f.after,{before:[],current:[]},f.added,f.source));}
});

test('official file import retains DRC findings and verifies both reads after actual save/close calls',async()=>{
 const f=fixture(),result=await runOwnedLibraryImport(f.api,f.r,f.read);
 assert.equal(result.status,'library-import-persisted-drc-findings',result.error);
 assert.deepEqual(f.counts(),{writes:1,saves:1,closes:1});assert.equal(result.verification_observations.length,2);
 assert.equal(result.engineering_verified,false);assert.equal(result.fresh_process_verified,false);
});

test('project-wide other-page entries cannot change, disappear or be replaced',()=>{
 for(const change of [n=>n.components.other.props.Value='CHANGED',n=>n.components.other.pinInfoMap['1'].net='SHORT',
  n=>{delete n.components.other;n.components.replacement={props:{},pinInfoMap:{}};}]){
  const f=fixture(),old=JSON.parse(f.before.netlist),now=JSON.parse(f.after.netlist);
  old.components.other={props:{Value:'original'},pinInfoMap:{'1':{number:'1',name:'VCC',net:'POWER'}}};
  now.components.other=structuredClone(old.components.other);change(now);
  f.before.netlist=JSON.stringify(old);f.after.netlist=JSON.stringify(now);
  assert.throws(()=>verifyLibraryImportObservation(f.r,f.before,f.after,{before:[],current:[]},f.added,f.source),/project-wide/);
 }
});

test('fresh target UUID remapping preserves candidate provenance but never saves on name/pin agreement alone',async()=>{
 const f=fixture();f.after.components[1].component.uuid='f'.repeat(16);
 const result=await runOwnedLibraryImport(f.api,f.r,f.read);
 assert.equal(result.status,'incomplete');assert.equal(result.mutation_state,'unknown');
 assert.match(result.error,/remapped/);assert.equal(f.counts().saves,0);
 assert.equal(result.identity_mapping_candidate.mapping[0].source_uuid,f.r.expected.deviceUuid);
 assert.equal(result.identity_mapping_candidate.mapping[0].target_uuid,'f'.repeat(16));
 assert.equal(result.identity_mapping_candidate.content_equivalence_verified,false);
 assert.equal(result.identity_mapping_candidate.archive_sha256,f.r.file.sha256);
 assert.equal(result.library_content_observations.length,9);
 assert.ok(result.library_content_observations.every(o=>o.state==='unsupported'));
});

test('remapped library diagnostics preserve public read errors and source content without permitting save',async()=>{
 const f=fixture();f.after.components[1].component.uuid='f'.repeat(16);
 for(const key of ['component','symbol','footprint'])f.after.components[1][key].libraryUuid='9'.repeat(32);
 f.api.lib_Device={get:async()=>{throw Error('library not available');}};
 f.api.lib_Symbol={getDocumentSource:async()=>undefined};
 f.api.lib_Footprint={getDocumentSource:async()=>'{"source":"data only"}'};
 const result=await runOwnedLibraryImport(f.api,f.r,f.read);
 assert.deepEqual(result.library_content_observations.map(o=>o.state),['error','undefined','value','error','undefined','value','error','undefined','value']);
 assert.equal(result.library_content_observations[2].value,'{"source":"data only"}');
 assert.equal(result.library_content_observations[0].library_uuid,'9'.repeat(32));
 assert.equal(result.library_content_observations[3].library_uuid,page.project_uuid);
 assert.equal(result.library_content_observations[0].lookup_scope,'target-reference');
 assert.equal(result.library_content_observations[3].lookup_scope,'target-project');
 assert.equal(f.counts().saves,0);assert.equal(result.identity_mapping_candidate.content_equivalence_verified,false);
});

test('page source and target archive observations remain diagnostics even when metadata is readable',async()=>{
 const f=fixture();f.after.components[1].component.uuid='f'.repeat(16);
 const bytes=new Uint8Array([80,75,3,4]);
 f.api.sys_FileManager.getDocumentSource=async()=>'{"page":"data"}';
 f.api.sys_FileManager.getDeviceFileByDeviceUuid=async()=>({name:'target.elibz2',size:bytes.length,arrayBuffer:async()=>bytes.buffer});
 const r=await runOwnedLibraryImport(f.api,f.r,f.read);
 assert.equal(r.page_source_observation.value,'{"page":"data"}');
 assert.equal(r.target_archive_observation.state,'value');assert.equal(r.target_archive_observation.size,4);
 assert.equal(r.target_archive_observation.base64,Buffer.from(bytes).toString('base64'));
 assert.equal(f.counts().saves,0);assert.equal(r.status,'incomplete');
});

test('oversized source, broken export and changed archive byte length never become evidence success',async()=>{
 for(const scenario of ['source','export','bytes']){
  const f=fixture();f.after.components[1].component.uuid='f'.repeat(16);
  f.api.sys_FileManager.getDocumentSource=async()=>scenario==='source'?'x'.repeat(2*1024*1024+1):undefined;
  f.api.sys_FileManager.getDeviceFileByDeviceUuid=async()=>{
   if(scenario==='export')throw Error('database unavailable');
   return {name:'target.elibz2',size:4,arrayBuffer:async()=>new Uint8Array([80,75]).buffer};
  };
  const r=await runOwnedLibraryImport(f.api,f.r,f.read);
  assert.equal(r.target_archive_observation.state,'error');
  assert.equal(r.page_source_observation.state,scenario==='source'?'error':'undefined');
  assert.equal(f.counts().saves,0);assert.equal(r.content_equivalence_verified,undefined);
 }
});

test('public project export uses exact project context and never falls back after a supported call fails',async()=>{
 for(const broken of [false,true]){
  const f=fixture();f.after.components[1].component.uuid='f'.repeat(16);let deviceCalls=0;
  f.api.sys_FileManager.getDeviceFileByDeviceUuid=async()=>{deviceCalls++;throw Error('must not use category route');};
  f.api.sys_FileManager.getProjectFileByProjectUuid=async(...args)=>{
   assert.deepEqual(args,[page.project_uuid,'import-evidence',undefined,'epro2']);
   if(broken)throw Error('project export unavailable');
   return {name:'import-evidence.epro2',size:4,arrayBuffer:async()=>new Uint8Array([80,75,3,4]).buffer};
  };
  f.api.sys_FileManager.extractProjectInfo=async()=>({project:{name:'test'}});
  const r=await runOwnedLibraryImport(f.api,f.r,f.read);
  assert.equal(r.target_archive_observation.archive_kind,'epro2');
  assert.equal(r.target_archive_observation.state,broken?'error':'value');assert.equal(deviceCalls,0);
  assert.equal(f.counts().saves,0);assert.equal(r.status,'incomplete');
 }
});

test('failed save or changed reopened source cannot be reported persisted; observations survive rejection',async()=>{
 for(const scenario of ['save','reopen','place','manifest']){
  const f=fixture();
  if(scenario==='save')f.api.sch_Document.save=async()=>false;
  if(scenario==='place')f.api.sch_SourcePrimitiveComponent.addFromLibraryFile=async()=>{throw Error('write response lost');};
  let calls=0;if(scenario==='reopen')f.api.sch_SourcePrimitiveComponent.get=async()=>({ok:true,value:
   calls++===0?structuredClone(f.source):{...f.source,x:5}});
  if(scenario==='manifest')f.api.sch_SourceDocument.getPersistState=async()=>({ok:true,value:{isFolder:true,pendingDocs:[],pendingManifest:true}});
  const result=await runOwnedLibraryImport(f.api,f.r,f.read);
  assert.equal(result.status,'incomplete');assert.equal(result.mutation_state,'unknown');assert.ok(result.error);
  if(scenario==='manifest')assert.deepEqual(f.counts(),{writes:1,saves:0,closes:0});
  if(scenario==='save')assert.equal(f.counts().closes,0);
  if(scenario==='reopen')assert.equal(result.verification_observations.length,2);
 }
});

test('owner independently rejects forged persisted labels with changed pin or geometry evidence',async()=>{
 const f=fixture(),valid=await runOwnedLibraryImport(f.api,f.r,f.read);
 const changes=[()=>{},p=>p.verification_observations[1].source.pins[0].pinName='OTHER',
  p=>p.verification_observations[1].source.x=5,p=>p.saved='true',p=>p.verification_observations.pop(),p=>p.fresh_process_verified=true,
  p=>{p.kind='owned-source-module-assembly';p.status='assembly-persisted-drc-clean';},
  p=>{const c=p.reopened.components.find(c=>c.uniqueId==='new');c.uniqueId='changed';
   const n=JSON.parse(p.reopened.netlist);n.components.changed=n.components.new;delete n.components.new;
   n.components.changed.props['Unique ID']='changed';p.reopened.netlist=JSON.stringify(n);
   p.verification_observations[1].source.properties['Unique ID']='changed';
   p.reopened_check=verifyLibraryImportObservation(f.r,p.before,p.reopened,
    {before:p.old_wires,current:p.verification_observations[1].wires},p.add.value,p.verification_observations[1].source);}
 ];
 for(const [index,alter] of changes.entries()){
  const p=structuredClone(valid);alter(p);const ipc=new EventEmitter();let input,count=0;
  const contents={id:7,executeJavaScript:async()=>{count++;ipc.emit('cliResult',{sender:{id:7}},JSON.stringify({sessionId:input.sessionId,
   invocationId:input.invocationId,reply:{ok:true,json:JSON.stringify(p)}}));return {ok:true,accepted:true,invocationId:input.invocationId};}};
  const result=await invokeOwnedAssembly(ipc,contents,x=>{input=x;return 'fixed';},'session',f.r,page,100);
  assert.equal(result.status,index===0?'library-import-persisted-drc-findings':'incomplete');
  assert.equal(count,1);assert.equal(ipc.listenerCount('cliResult'),0);
 }
});

test('archive metadata mismatch fails before mutation or save and retains template default',async()=>{
 const r=request();let writes=0;
 const before={after:{uuid:page.page_uuid,parentProjectUuid:page.project_uuid,documentType:1,tabId:'tab'},
  project:{data:[{itemType:'Board',schematic:{name:'Schematic1',page:[{uuid:page.page_uuid,name:'P1'}]}}]}};
 const api={sys_FileManager:{extractLibInfo:async()=>({devices:[{uuid:'f'.repeat(16)}]})},
  sch_SourcePrimitiveComponent:{addFromLibraryFile:async()=>{writes++;}},sch_Document:{save:async()=>{writes++;}}};
 const result=await runOwnedLibraryImport(api,r,async()=>before);
 assert.match(result.error,/single-device identity/);assert.equal(result.mutation_state,'not-started');assert.equal(writes,0);
 assert.equal(r.expected.properties.Value,'10kΩ');
});
