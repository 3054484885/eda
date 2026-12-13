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
