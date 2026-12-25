import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const {validateLibraryExportRequest,exportOwnedDeviceLibrary,validateLibraryExportResult}=createRequire(import.meta.url)('../build/owned-library-export.cjs');
const clone=v=>JSON.parse(JSON.stringify(v));
function fixture(){
 const page={project_uuid:'a'.repeat(64),page_uuid:'b'.repeat(32)},d={uuid:'c'.repeat(16),libraryUuid:'d'.repeat(32),name:'Exact MPN'};
 const request={schema_version:1,kind:'owned-device-library-export-request',page,libraryUuid:page.project_uuid,devices:[d],maxBytes:100};
 const device={...d,libraryType:'3',association:{symbol:{uuid:'e'.repeat(16)}}},calls=[];
 const api={dmt_Project:{getCurrentProjectInfo:async()=>({uuid:page.project_uuid})},lib_Device:{get:async(...args)=>{calls.push(['get',...args]);return clone(device);}},
  sys_FileManager:{getDeviceFileByDeviceUuid:async(...args)=>{calls.push(['export',...args]);return new File([new Uint8Array([1,2,3,4])],'parts.elibz2');},extractLibInfo:async()=>({devices:[d],symbols:[],footprints:[]})}};
 return {page,request,device,api,calls};
}
test('bounded request keeps project lookup distinct from original device library identity',()=>{
 const f=fixture();assert.deepEqual(validateLibraryExportRequest(f.request,f.page),f.request);
 for(const change of [r=>r.maxBytes=2*1048576+1,r=>r.devices.push(clone(r.devices[0])),r=>r.libraryUuid='f'.repeat(32),r=>r.code='injected',r=>r.devices[0].name='bad\nname',r=>r.page.project_uuid='f'.repeat(64)]){
  const bad=clone(f.request);change(bad);assert.throws(()=>validateLibraryExportRequest(bad,f.page));
 }
});
test('typed export preserves exact bytes and stable device metadata without import or design write',async()=>{
 const f=fixture(),r=await exportOwnedDeviceLibrary(f.api,f.request);
 assert.equal(r.status,'device-library-exported-unverified',JSON.stringify(r));assert.equal(r.design_write,'not-run');
 assert.deepEqual([...validateLibraryExportResult(r,f.request)],[1,2,3,4]);
 assert.deepEqual(f.calls[1],['export',[f.device.uuid],f.page.project_uuid,'elibz2']);
 assert.equal(f.calls.length,3);
});
test('identity drift, missing file, excessive bytes and extraction errors cannot become exported',async()=>{
 for(const change of [f=>f.device.name='other',f=>f.api.sys_FileManager.getDeviceFileByDeviceUuid=async()=>undefined,
  f=>f.request.maxBytes=3,f=>f.api.sys_FileManager.extractLibInfo=async()=>{throw Error('bad archive');},
  f=>{let n=0;f.api.lib_Device.get=async()=>({...f.device,name:++n===1?f.device.name:'changed'});}]){
  const f=fixture();change(f);const r=await exportOwnedDeviceLibrary(f.api,f.request);assert.equal(r.status,'incomplete');assert.ok(r.error);assert.equal(r.file,undefined);
 }
});
test('main process rejects corrupt base64, changed request and false no-write claims',async()=>{
 const f=fixture(),r=await exportOwnedDeviceLibrary(f.api,f.request);
 for(const change of [v=>v.file.base64='AQIDBA=A',v=>v.file.size=3,v=>v.request.libraryUuid='f'.repeat(32),v=>v.after[0].uuid='f'.repeat(16),v=>v.design_write='unknown']){
  const bad=clone(r);change(bad);assert.throws(()=>validateLibraryExportResult(bad,f.request));
 }
});
test('empty archive metadata cannot grant migration identity and object SDK errors retain detail',async()=>{
 const f=fixture();f.api.sys_FileManager.extractLibInfo=async()=>({devices:[],symbols:[],footprints:[]});
 const r=await exportOwnedDeviceLibrary(f.api,f.request);
 assert.equal(r.status,'device-library-exported-unverified');assert.equal(r.archive_identity_verified,false);assert.equal(r.migration_ready,false);
 assert.equal(validateLibraryExportResult(r,f.request).length,4);
 const forged=clone(r);forged.migration_ready=true;assert.throws(()=>validateLibraryExportResult(forged,f.request));
 f.api.lib_Device.get=async()=>{throw {code:'LIB_NOT_FOUND',message:'Explicit SDK rejection'};};
 const rejected=await exportOwnedDeviceLibrary(f.api,f.request);
 assert.equal(rejected.status,'incomplete');assert.equal(rejected.error_properties.code,'LIB_NOT_FOUND');
 assert.equal(rejected.error_properties.message,'Explicit SDK rejection');assert.equal(rejected.file,undefined);
});

function pageFixture(){
 const f=fixture(),d=f.request.devices[0];
 f.request.schema_version=2;f.request.identitySource='page-source';
 const c={component:clone(d),primitiveId:'1'.repeat(16),uniqueId:'gge1',designator:'R1',symbol:{uuid:'2'.repeat(16)},
  footprint:{uuid:'3'.repeat(16)},subPartName:'R.1',x:100,y:200,rotation:0,mirror:false};
 const s={primitiveId:c.primitiveId,designator:c.designator,subPartName:c.subPartName,x:c.x,y:c.y,rotation:c.rotation,mirror:c.mirror,
  properties:{Device:d.uuid,Symbol:c.symbol.uuid,Footprint:c.footprint.uuid,'Unique ID':c.uniqueId},
  pins:[{pinNumber:'1',pinName:'A'},{pinNumber:'2',pinName:'B'}]};
 const n={props:{Device:d.uuid,Designator:c.designator,'Unique ID':c.uniqueId},pinInfoMap:{'1':{number:'1',name:'A',net:'VCC'},'2':{number:'2',name:'B',net:''}}};
 f.api.dmt_Project.getCurrentProjectInfo=async()=>({uuid:f.page.project_uuid,data:[{itemType:'Board',schematic:{name:'Schematic',page:[{itemType:'Schematic Page',uuid:f.page.page_uuid,name:'P1'}]}}]});
 f.api.dmt_SelectControl={getCurrentDocumentInfo:async()=>({uuid:f.page.page_uuid,parentProjectUuid:f.page.project_uuid,documentType:1,tabId:'tab'})};
 f.api.sch_PrimitiveComponent={getAll:async()=>[clone(c)]};
 f.api.sch_Netlist={getNetlist:async()=>JSON.stringify({projectId:f.page.project_uuid,components:{[c.uniqueId]:n}})};
 f.api.sch_SourcePrimitiveComponent={get:async()=>({ok:true,value:clone(s)})};
 f.api.lib_Device.get=async()=>{throw Error('Page-source mode must not fall back to broken library lookup');};
 return {...f,c,s,n};
}

test('schema 2 explicitly selects fresh page Source/netlist identity independently of library lookup',async()=>{
 const f=pageFixture();assert.deepEqual(validateLibraryExportRequest(f.request,f.page),f.request);
 const r=await exportOwnedDeviceLibrary(f.api,f.request);
 assert.equal(r.status,'device-library-exported-unverified',JSON.stringify(r));
 assert.equal(r.before[0].identity_source,'page-source');assert.equal(r.before[0].witnesses[0].netlist.pinInfoMap['1'].net,'VCC');
 assert.equal(validateLibraryExportResult(r,f.request).length,4);assert.deepEqual(f.calls.map(c=>c[0]),['export']);
 for(const change of [r=>r.schema_version=1,r=>r.identitySource='guess',r=>delete r.identitySource]){
  const bad=clone(f.request);change(bad);assert.throws(()=>validateLibraryExportRequest(bad,f.page));
 }
});

test('page-source mismatched name, library, source identity, symbol, footprint and incomplete pins refuse export',async()=>{
 for(const change of [f=>f.c.component.name='other',f=>f.c.component.libraryUuid='f'.repeat(32),
  f=>f.s.properties['Unique ID']='wrong',f=>f.s.properties.Symbol='wrong',f=>delete f.s.properties.Footprint,
  f=>f.s.pins.pop(),f=>f.s.pins[1].pinNumber='1',f=>delete f.n.pinInfoMap['1'].net,
  f=>f.n.props['Unique ID']='WRONG',f=>f.c.primitiveId='',f=>f.api.sch_PrimitiveComponent.getAll=async()=>[clone(f.c),clone(f.c)],
  f=>f.api.dmt_SelectControl.getCurrentDocumentInfo=async()=>({uuid:'f'.repeat(32)})]){
  const f=pageFixture();change(f);const r=await exportOwnedDeviceLibrary(f.api,f.request);
  assert.equal(r.status,'incomplete',JSON.stringify(r));assert.equal(f.calls.length,0);assert.equal(r.file,undefined);
 }
});

test('page-source post-export instance change cannot retain archive as a stable export',async()=>{
 const f=pageFixture();f.api.sys_FileManager.extractLibInfo=async()=>{f.s.x+=5;f.c.x+=5;return {};};
 const r=await exportOwnedDeviceLibrary(f.api,f.request);assert.equal(r.status,'incomplete');assert.match(r.error,/changed/);assert.equal(r.file,undefined);
});

test('main process rejects stripped or contradictory page-source witnesses',async()=>{
 const f=pageFixture(),r=await exportOwnedDeviceLibrary(f.api,f.request);
 for(const change of [v=>v.before=clone(f.request.devices),v=>v.before[0].witnesses=[],v=>v.before[0].identity_source='library',
  v=>v.before[0].association.symbol.uuid='WRONG',v=>delete v.before[0].association,
  v=>v.before[0].witnesses[0].netlist.props['Unique ID']='WRONG',v=>v.before[0].witnesses[0].source.pins.pop(),
  v=>v.before[0].witnesses.push(clone(v.before[0].witnesses[0]))]){
  const bad=clone(r);change(bad);bad.after=clone(bad.before);assert.throws(()=>validateLibraryExportResult(bad,f.request));
 }
});

test('page export accepts agreeing instances and stops before SDK export on either association conflict',async()=>{
 for(const conflict of [null,'symbol','footprint']){
  const f=pageFixture();
  const c={...clone(f.c),primitiveId:'4'.repeat(16),uniqueId:'gge2',designator:'R2'};
  if(conflict)c[conflict].uuid='5'.repeat(16);
  const s={...clone(f.s),primitiveId:c.primitiveId,designator:c.designator,
    properties:{...f.s.properties,'Unique ID':c.uniqueId,Symbol:c.symbol.uuid,Footprint:c.footprint.uuid}};
  const n={...clone(f.n),props:{...f.n.props,Designator:c.designator,'Unique ID':c.uniqueId}};
  f.api.sch_PrimitiveComponent.getAll=async()=>[clone(f.c),clone(c)];
  f.api.sch_SourcePrimitiveComponent.get=async({designator})=>({ok:true,value:clone(designator===c.designator?s:f.s)});
  f.api.sch_Netlist.getNetlist=async()=>JSON.stringify({projectId:f.page.project_uuid,components:{[f.c.uniqueId]:f.n,[c.uniqueId]:n}});
  const r=await exportOwnedDeviceLibrary(f.api,f.request);
  if(conflict){
   assert.equal(r.status,'incomplete');
   assert.match(r.error,/instances disagree/);
   assert.deepEqual(f.calls,[]);
   assert.equal(r.file,undefined);
  }else{
   assert.equal(r.status,'device-library-exported-unverified',r.error);
   assert.deepEqual(f.calls.map(([op])=>op),['export']);
   assert.equal(r.before[0].witnesses.length,2);
   assert.equal(validateLibraryExportResult(r,f.request).length,4);
  }
 }
});
