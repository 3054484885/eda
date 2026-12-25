import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {resolveMissingCanvasLibrary} from '../build/library-namespace-resolution.js';
import {readLibraryHost,validateLibraryObservation} from '../build/library-observation.js';
import {evaluateOriginalReadonlyLifecycle,verifyDependencyEnet} from '../build/owned-original-source-readonly-cli.js';
const require=createRequire(import.meta.url);
const {parseOriginalReadonlyRequest,originalReadonlyStages,captureOriginalReadonlyArtifact,validateOriginalReadonlyArtifact,validateOriginalDependencyObservation}=require('../build/owned-project-export.cjs');
const {captureOriginalReadonlyStages}=require('../build/owned-editor-probe.cjs');
const hash=x=>createHash('sha256').update(x).digest('hex'),clone=structuredClone;
const project=hash('D:\\original'),page='a'.repeat(32),lib='b'.repeat(32),symbol='c'.repeat(32),footprint='d'.repeat(32),deviceId='e'.repeat(32);
const selected={primitive_id:'e1599',unique_id:'gge1',designator:'R1',device_uuid:deviceId,symbol_uuid:symbol,footprint_uuid:footprint};
function request(){const inventory=[{path:'Original.eprj3',bytes:2,sha256:hash('{}')}];return {schema_version:2,kind:'owned-original-source-readonly-request',operation:'capture-source-dependencies',run_id:'10000000-0000-4000-8000-000000000001',project_path:'D:\\original\\Original.eprj3',project_uuid:project,board_uuid:'f'.repeat(16),page_uuid:page,manifest_sha256:hash('{}'),inventory_sha256:hash(JSON.stringify(inventory)),inventory,reconciles_readback_id:'10000000-0000-4000-8000-000000000002',reconciles_receipt_sha256:'f'.repeat(64),components:[clone(selected)]};}
function fixture(){
 const calls=[],bbox={minX:0,minY:0,maxX:1,maxY:1};
 const device={uuid:deviceId,libraryUuid:lib,libraryType:'3',name:'Resistor',subPartNames:[],property:{},association:{symbol:{type:2,uuid:symbol,libraryUuid:lib},footprint:{uuid:footprint,libraryUuid:lib}}};
 const canvas={primitiveId:'e1599',uniqueId:'gge1',designator:'R1',x:10,y:20,rotation:0,mirror:false,subPartName:'R.1',component:{uuid:deviceId,libraryUuid:lib,name:'Resistor'},symbol:{uuid:symbol},footprint:{uuid:footprint}};
 const source={primitiveId:'e1599',designator:'R1',x:10,y:20,rotation:0,mirror:false,subPartName:'R.1',properties:{Device:deviceId,Symbol:symbol,Footprint:footprint,'Unique ID':'gge1'},pins:[{pinNumber:'1',pinName:'1'},{pinNumber:'2',pinName:'2'}]};
 const net={projectId:project,components:{gge1:{props:{Device:deviceId,Designator:'R1','Unique ID':'gge1'},pinInfoMap:{'1':{number:'1',name:'1',net:'VDD'},'2':{number:'2',name:'2',net:'N1'}}}}};
 const api={dmt_Project:{getCurrentProjectInfo:async()=>({uuid:project,data:[{schematic:{name:'S',page:[{uuid:page,name:'P'}]}}]})},dmt_SelectControl:{getCurrentDocumentInfo:async()=>({uuid:page,parentProjectUuid:project,documentType:1,tabId:'tab'})},
 lib_LibrariesList:{getProjectLibraryUuid:async()=>lib},sch_PrimitiveComponent:{getAll:async()=>{calls.push('canvas');return clone([canvas]);}},sch_SourcePrimitiveComponent:{get:async()=>{calls.push('source');return {ok:true,value:clone(source)};}},sch_Netlist:{getNetlist:async()=>JSON.stringify(net)},
 lib_Device:{get:async()=>{calls.push('device');return clone(device);}},
 lib_Symbol:{getGeometry:async()=>{calls.push('symbol-geometry');return {uuid:symbol,bodyBBox:bbox,fullBBox:bbox,textAnchors:[],pins:['1','2'].map((number,i)=>({pinId:'pin'+i,pinNumber:number,pinName:number,x:i,y:0,rotation:0,length:1,side:'left',direction:'Passive'}))};},getDocumentSource:async()=>{calls.push('symbol-source');return 'source symbol';}},
 lib_Footprint:{getGeometry:async()=>{calls.push('footprint-geometry');return {uuid:footprint,bodyBBox:bbox,fullBBox:bbox,pads:['1','2'].map((number,i)=>({padId:'pad'+i,padNumber:number,x:i,y:0,rotation:0,width:1,height:1,plated:false,shape:'RECT',type:'NORMAL',layerIds:[1],bbox}))};},getDocumentSource:async()=>{calls.push('footprint-source');return 'source footprint';}}};
 return {api,calls,device,canvas,source,net};
}
test('v2 is explicit, closed and immutable while v1 keeps exactly three stages',()=>{
 const r=request(),parsed=parseOriginalReadonlyRequest(JSON.stringify(r));assert.equal(Object.isFrozen(parsed.components[0]),true);assert.deepEqual(originalReadonlyStages(parsed),['source','enet','epro2','dependencies']);
 const v1={...r,schema_version:1,operation:'capture-original-source'};delete v1.components;assert.deepEqual(originalReadonlyStages(parseOriginalReadonlyRequest(JSON.stringify(v1))),['source','enet','epro2']);
 for(const alter of [r=>r.operation='capture-original-source',r=>delete r.components,r=>r.components=[],r=>r.components.push(clone(selected)),r=>r.components[0].primitive_id=123,r=>r.components[0].device_uuid='x',r=>r.components[0].extra='bad',r=>r.extra=true,r=>r.components=Array(9).fill(selected)]){const bad=clone(r);alter(bad);assert.throws(()=>parseOriginalReadonlyRequest(JSON.stringify(bad)));}
 assert.throws(()=>parseOriginalReadonlyRequest(JSON.stringify({...r,schema_version:1})));
});
test('actual v2 renderer captures canvas Source ENET and twice-sampled library with exact namespaces',async()=>{
 const f=fixture(),r=request();f.api.lib_LibrariesList.getProjectLibraryUuid=async()=>'project';const result=await captureOriginalReadonlyArtifact(f.api,r,'dependencies',undefined,readLibraryHost),raw=validateOriginalReadonlyArtifact(result,r,'dependencies'),v=JSON.parse(raw);
 assert.equal(v.components[0].canvas.component.libraryUuid,lib);assert.equal(v.project_library_uuid,'project');assert.equal(v.engineering_verified,false);assert.equal(v.inventories.length,1);
 const checked=validateLibraryObservation(v.inventories[0],v.inventories[0].request);assert.equal(checked.pins.length,2);assert.equal(checked.pads.length,2);assert.ok(checked.blockers.includes('device-pin-to-pad-map-not-verified'));
 assert.equal(f.calls.filter(c=>c==='canvas').length,2);assert.equal(f.calls.filter(c=>c==='device').length,3);
});
test('opaque device library namespace remains exact while symbol and footprint UUIDs stay independently bound',async()=>{
 const f=fixture(),r=request();f.canvas.component.libraryUuid='UserLibrary_2026';f.device.libraryUuid='UserLibrary_2026';f.device.association.symbol.libraryUuid=lib;f.device.association.footprint.libraryUuid=lib;
 const value=await captureOriginalReadonlyArtifact(f.api,r,'dependencies',undefined,readLibraryHost),dep=validateOriginalDependencyObservation(JSON.parse(Buffer.from(value.file.base64,'base64')),r);
 assert.equal(dep.components[0].canvas.component.libraryUuid,'UserLibrary_2026');assert.equal(dep.inventories[0].request.libraryUuid,'UserLibrary_2026');assert.equal(dep.inventories[0].before.device.value.association.symbol.libraryUuid,lib);
});
test('serialized dependency renderer retains a blank canvas namespace and binds a separately observed exact candidate',async()=>{
 const f=fixture(),r=request();
 f.canvas.component.libraryUuid='';
 const props={Supplier:'LCSC','Supplier Part':'C123','Manufacturer Part':'ABC-1'};
 Object.assign(f.net.components.gge1.props,props);
 Object.assign(f.source.properties,props);
 f.device.property={supplier:'LCSC',supplierId:'C123',manufacturerId:'ABC-1'};
 let queries=0;
 f.api.lib_Device.getByLcscIds=async(...args)=>{assert.deepEqual(JSON.parse(JSON.stringify(args)),[['C123'],null,true]);queries++;return [{uuid:deviceId,libraryUuid:lib}];};
 const fn=vm.runInNewContext('('+captureOriginalReadonlyArtifact.toString()+')',{setTimeout,clearTimeout,TextEncoder,TextDecoder,btoa});
 const reader=vm.runInNewContext('('+readLibraryHost.toString()+')',{});
 const resolver=vm.runInNewContext('('+resolveMissingCanvasLibrary.toString()+')',{});
 const capture=()=>fn(f.api,r,'dependencies',undefined,reader,resolver);
 const result=await capture(),dep=JSON.parse(validateOriginalReadonlyArtifact(result,r,'dependencies'));
 assert.equal(queries,2);
 assert.equal(dep.schema_version,2);
 assert.equal(dep.components[0].canvas.component.libraryUuid,'');
 assert.equal(dep.components[0].library_resolution.resolved_library_uuid,lib);
 assert.equal(dep.components[0].library_resolution.source_device_uuid,deviceId);
 assert.equal(dep.components[0].library_resolution.device_uuid,deviceId);
 assert.equal(dep.engineering_verified,false);
 verifyDependencyEnet(dep,f.net);
 const independentlyChanged=clone(f.net);
 independentlyChanged.components.gge1.props['Manufacturer Part']='OTHER';
 assert.throws(()=>verifyDependencyEnet(dep,independentlyChanged),/External dependency ENET instance mismatch/);
 for(const change of [
  v=>v.components[0].library_resolution.query.manufacturerId='other',
  v=>v.components[0].canvas.component.libraryUuid=lib,
  v=>v.inventories[0].after.device.value.property.supplierId='C456',
 ]) {
  const bad=clone(dep);change(bad);assert.throws(()=>validateOriginalDependencyObservation(bad,r),/library resolution mismatch/);
 }
 f.api.lib_Device.getByLcscIds=async()=>++queries===3?[{uuid:deviceId,libraryUuid:lib}]:[];
 await assert.rejects(capture,/no-exact-library-candidate/);
});
test('resolved catalog device UUID maps the source identity to independently observed target geometry',async()=>{
 const f=fixture(),r=request(),sourceDevice=deviceId,targetDevice='9'.repeat(32),targetSymbol=f.device.association.symbol.uuid,targetFootprint=f.device.association.footprint.uuid;
 f.canvas.component.libraryUuid='';
 const props={Supplier:'LCSC','Supplier Part':'C123','Manufacturer Part':'ABC-1'};
 Object.assign(f.net.components.gge1.props,props);Object.assign(f.source.properties,props);
 f.device.property={supplier:'LCSC',supplierId:'C123',manufacturerId:'ABC-1'};
 let lookups=0;
 f.api.lib_Device.getByLcscIds=async()=>{lookups++;return [{uuid:targetDevice,libraryUuid:lib}];};
 f.api.lib_Device.get=async(uuid,library)=>{f.calls.push('device:'+uuid+':'+library);return {...clone(f.device),uuid,libraryUuid:library,
   association:{symbol:{type:2,uuid:targetSymbol,libraryUuid:library},footprint:{uuid:targetFootprint,libraryUuid:library}}};};
 f.api.lib_Symbol.getGeometry=async(uuid)=>({uuid,bodyBBox:{minX:0,minY:0,maxX:1,maxY:1},fullBBox:{minX:0,minY:0,maxX:1,maxY:1},textAnchors:[],pins:['1','2'].map((number,i)=>({pinId:'target-pin-'+i,pinNumber:number,pinName:number,x:i,y:0,rotation:0,length:1,side:'left',direction:'Passive'}))});
 f.api.lib_Footprint.getGeometry=async(uuid)=>({uuid,bodyBBox:{minX:0,minY:0,maxX:1,maxY:1},fullBBox:{minX:0,minY:0,maxX:1,maxY:1},pads:['1','2'].map((number,i)=>({padId:'target-pad-'+i,padNumber:number,x:i,y:0,rotation:0,width:1,height:1,plated:false,shape:'RECT',type:'NORMAL',layerIds:[1],bbox:{minX:0,minY:0,maxX:1,maxY:1}}))});
 const fn=vm.runInNewContext('('+captureOriginalReadonlyArtifact.toString()+')',{setTimeout,clearTimeout,TextEncoder,TextDecoder,btoa});
 const reader=vm.runInNewContext('('+readLibraryHost.toString()+')',{}),resolver=vm.runInNewContext('('+resolveMissingCanvasLibrary.toString()+')',{});
 const raw=await fn(f.api,r,'dependencies',undefined,reader,resolver),dep=validateOriginalDependencyObservation(JSON.parse(validateOriginalReadonlyArtifact(raw,r,'dependencies')),r);
 const row=dep.components[0],inventory=validateLibraryObservation(dep.inventories[0],dep.inventories[0].request);
 assert.equal(lookups,2);assert.equal(row.selected.device_uuid,sourceDevice);
 assert.equal(row.canvas.component.uuid,sourceDevice);assert.equal(row.library_resolution.source_device_uuid,sourceDevice);
 assert.equal(row.library_resolution.device_uuid,targetDevice);assert.equal(row.library_resolution.symbol_uuid,targetSymbol);
 assert.equal(row.library_resolution.footprint_uuid,targetFootprint);
 assert.equal(inventory.request.deviceUuid,targetDevice);assert.equal(inventory.request.libraryUuid,lib);
 assert.deepEqual(inventory.pins.map(pin=>pin.number),['1','2']);assert.deepEqual(inventory.pads.map(pad=>pad.number),['1','2']);
 assert.ok(inventory.blockers.includes('device-pin-to-pad-map-not-verified'));
 const forged=clone(dep);forged.components[0].library_resolution.source_device_uuid='6'.repeat(32);
 assert.throws(()=>validateOriginalDependencyObservation(forged,r),/library resolution mismatch/);
});
test('stringified v2 capture and existing library reader execute without Node globals',async()=>{
 const f=fixture(),r=request();const fn=vm.runInNewContext('('+captureOriginalReadonlyArtifact.toString()+')',{setTimeout,clearTimeout,TextEncoder,TextDecoder,btoa});
 const reader=vm.runInNewContext('('+readLibraryHost.toString()+')',{});const value=await fn(f.api,r,'dependencies',undefined,reader);assert.equal(validateOriginalReadonlyArtifact(value,r,'dependencies').length>0,true);
});
for(const [name,alter] of [
 ['duplicate instance',f=>f.api.sch_PrimitiveComponent.getAll=async()=>[f.canvas,clone(f.canvas)]],['wrong canvas symbol',f=>f.canvas.symbol.uuid='f'.repeat(32)],
 ['wrong Source pad owner',f=>f.source.properties.Footprint='f'.repeat(32)],['position mismatch',f=>f.source.x++],['missing pin',f=>f.source.pins.pop()],['duplicate pin',f=>f.source.pins[1]=clone(f.source.pins[0])],
 ['wrong ENET identity',f=>f.net.components.gge1.props.Device='f'.repeat(32)],['changed device association',f=>f.device.association.symbol.uuid='f'.repeat(32)],
 ['unsupported device lookup',f=>f.api.lib_Device.get=async()=>undefined],['duplicate subparts',f=>f.device.subPartNames=['A','A']],
])test(name+' stops dependent reads',async()=>{const f=fixture();alter(f);await assert.rejects(()=>captureOriginalReadonlyArtifact(f.api,request(),'dependencies',undefined,readLibraryHost));assert.equal(f.calls.includes('symbol-geometry'),false);});
test('a failed SDK call latches and no footprint call follows; late continuation never becomes an artifact',async()=>{
 const f=fixture();f.api.lib_Symbol.getGeometry=async()=>{throw Error('offline');};await assert.rejects(()=>captureOriginalReadonlyArtifact(f.api,request(),'dependencies',undefined,readLibraryHost),/stopped/);assert.equal(f.calls.includes('footprint-geometry'),false);
});
test('canvas barrier allows the bounded 15 second settle interval and retains only returned shape on timeout',async()=>{
 const f=fixture();f.api.sch_Document={waitForAllDocsConsistent:async({timeoutMs})=>{assert.equal(timeoutMs,15000);return {ok:false,timeout:true,extra:'private-detail'};}};
 await assert.rejects(()=>captureOriginalReadonlyArtifact(f.api,request(),'enet'),error=>{assert.match(error.message,/object; keys=extra,ok,timeout; ok=false; timeout=true/);assert.equal(error.message.includes('private-detail'),false);return true;});
});
test('post-sample context or source drift cannot produce stable dependency output',async()=>{
 for(const change of [f=>f.source.x++,f=>f.api.dmt_SelectControl.getCurrentDocumentInfo=async()=>({uuid:page,parentProjectUuid:project,documentType:1,tabId:'changed'})]){
  const f=fixture(),old=f.api.lib_Footprint.getDocumentSource;let n=0;f.api.lib_Footprint.getDocumentSource=async()=>{const v=await old();if(++n===2)change(f);return v;};await assert.rejects(()=>captureOriginalReadonlyArtifact(f.api,request(),'dependencies',undefined,readLibraryHost));
 }
});
test('an empty or malformed canvas namespace cannot borrow the project library',async()=>{
 for(const namespace of ['', 'project\n', undefined]) {
  const f=fixture();
  f.api.lib_LibrariesList.getProjectLibraryUuid=async()=>'project';
  f.canvas.component.libraryUuid=namespace;
  await assert.rejects(()=>captureOriginalReadonlyArtifact(f.api,request(),'dependencies',undefined,readLibraryHost),/device-library-namespace/);
  assert.equal(f.calls.includes('device'),false);
 }
});
test('coordinated serialized namespace substitution cannot create library evidence',async()=>{
 const f=fixture(),r=request(),value=await captureOriginalReadonlyArtifact(f.api,r,'dependencies',undefined,readLibraryHost);
 const dep=JSON.parse(Buffer.from(value.file.base64,'base64'));
 for(const namespace of ['', 'project\n', 'x'.repeat(129)]) {
  const bad=clone(dep);
  bad.components[0].canvas.component.libraryUuid=namespace;
  bad.inventories[0].request.libraryUuid=namespace;
  bad.inventories[0].before.device.value.libraryUuid=namespace;
  assert.throws(()=>validateOriginalDependencyObservation(bad,r),/serialized instance\/library mismatch/);
 }
});
test('serialized dependency substitutions cannot pass the external validator',async()=>{
 const f=fixture(),r=request(),value=await captureOriginalReadonlyArtifact(f.api,r,'dependencies',undefined,readLibraryHost),dep=JSON.parse(Buffer.from(value.file.base64,'base64'));
 for(const alter of [v=>v.engineering_verified=true,v=>v.components[0].canvas.primitiveId='wrong',v=>v.components[0].source.properties.Symbol='wrong',v=>v.components[0].source.pins[0].pinNumber='2',v=>v.inventories[0].request.libraryUuid='other',v=>v.inventories[0].before.device.value.association.footprint.uuid='f'.repeat(32),v=>v.components.pop()]){const bad=clone(dep);alter(bad);assert.throws(()=>validateOriginalDependencyObservation(bad,r));}
 assert.throws(()=>validateOriginalReadonlyArtifact(value,{...r,schema_version:1},'dependencies'));
});
test('four-stage writer journals each dependency artifact and v2 cannot qualify with only three',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'source-dependencies-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const r=request(),f=fixture(),dep=await captureOriginalReadonlyArtifact(f.api,r,'dependencies',undefined,readLibraryHost),context=dep.before;
 const stages=[];const result=await captureOriginalReadonlyStages(root,async stage=>{stages.push(stage);const raw=stage==='source'?Buffer.from('source'):stage==='enet'?Buffer.from(JSON.stringify({projectId:project,components:{}})):Buffer.from([80,75,3,4]);const payload=stage==='dependencies'?dep:{...dep,stage,file:{size:raw.length,base64:raw.toString('base64')}};return {payload,bytes:Buffer.from(payload.file.base64,'base64'),invocation_id:stage};},r);
 assert.deepEqual(stages,originalReadonlyStages(r));assert.equal(result.contract,'original-source-readonly-v2');assert.equal(fs.readFileSync(path.join(root,'original-source-readonly-artifacts.jsonl'),'utf8').trim().split('\n').length,4);
 const host={pid:1,mode:'original-source-readonly-v1',status:'probe-operations-returned',design_write:'not-run',project_bytes_unchanged:true,host_observation:{active_before:true,reused:false,active_after_dispose:false}},editor={window_destroyed:true,design_write:'not-run',original_source:result};
 assert.equal(evaluateOriginalReadonlyLifecycle(host,editor,{code:0,signal:null},[],1).engineering_verified,false);editor.original_source.artifacts.pop();assert.throws(()=>evaluateOriginalReadonlyLifecycle(host,editor,{code:0,signal:null},[],1));
});
