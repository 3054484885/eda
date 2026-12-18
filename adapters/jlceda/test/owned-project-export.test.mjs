import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
const require=createRequire(import.meta.url);
const {exportOwnedProjectArchive,validateProjectExportRequest,validateProjectExportResult}=require('../build/owned-project-export.cjs');

const page={project_uuid:'a'.repeat(64),page_uuid:'b'.repeat(16)};
const request={schema_version:1,kind:'owned-project-export-request',page,maxBytes:32};
const valid={schema_version:1,kind:'owned-project-export',status:'project-archive-exported-unverified',design_write:'not-run',engineering_verified:false,request,
 before:{uuid:page.page_uuid,parentProjectUuid:page.project_uuid,tabId:'tab-1',documentType:1},
 after:{uuid:page.page_uuid,parentProjectUuid:page.project_uuid,tabId:'tab-1',documentType:1},
 file:{name:'project.epro2',size:3,base64:'YWJj',sha256:'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'}};

test('project export request is exact, bounded, and identity-bound',()=>{
 assert.deepEqual(validateProjectExportRequest(request,page),request);
 for(const bad of [
   {...request,page:{...page,project_uuid:'c'.repeat(64)}},
   {...request,page:{...page,page_uuid:'c'.repeat(16)}},
   {...request,maxBytes:0}, {...request,maxBytes:512*1024+1},
   {...request,extra:true}, {...request,kind:'other'}
 ]) assert.throws(()=>validateProjectExportRequest(bad,page));
});

test('project export result verifies exact bytes, sha, identity, and read-only state',()=>{
 assert.equal(validateProjectExportResult(valid,request).toString(),'abc');
 for(const bad of [
   {...valid,design_write:'unknown'},
   {...valid,engineering_verified:true},
   {...valid,after:{...valid.after,tabId:'tab-2'}},
   {...valid,file:{...valid.file,size:4}},
   {...valid,file:{...valid.file,base64:'YWJk'}},
   {...valid,file:{...valid.file,sha256:'0'.repeat(64)}},
   {...valid,file:{...valid.file,name:'project.zip'}}
 ]) assert.throws(()=>validateProjectExportResult(bad,request));
});

test('archive-only is explicit and matching wrong identity is never accepted',()=>{
 const archive={...request,archiveOnly:true};
 assert.deepEqual(validateProjectExportRequest(archive,page),archive);
 assert.throws(()=>validateProjectExportRequest({...archive,archiveOnly:false},page));
 assert.throws(()=>validateProjectExportRequest({...archive,archiveOnly:'true'},page));
 const wrong={...valid.before,parentProjectUuid:'c'.repeat(64)};
 assert.throws(()=>validateProjectExportResult({...valid,request:archive,before:wrong,after:wrong},archive));
 assert.equal(validateProjectExportResult({...valid,request:archive},archive).toString(),'abc');
 const reordered={archiveOnly:true,maxBytes:archive.maxBytes,page:{page_uuid:page.page_uuid,project_uuid:page.project_uuid},kind:archive.kind,schema_version:1};
 assert.equal(validateProjectExportResult({...valid,request:reordered},archive).toString(),'abc');
 assert.throws(()=>validateProjectExportResult({...valid,request:{...reordered,maxBytes:31}},archive));
});

test('only archive-only requests can use the 768 KiB cap',()=>{
 const larger={...request,maxBytes:768*1024};
 assert.throws(()=>validateProjectExportRequest(larger,page));
 assert.deepEqual(validateProjectExportRequest({...larger,archiveOnly:true},page),{...larger,archiveOnly:true});
 assert.throws(()=>validateProjectExportRequest({...larger,archiveOnly:true,maxBytes:larger.maxBytes+1},page));
});

test('page source follows pinned active tab and preserves UTF-8 bytes',async()=>{
 const scoped={...request,archiveOnly:true,capturePageSource:true};
 assert.deepEqual(validateProjectExportRequest(scoped,page),scoped);
 assert.throws(()=>validateProjectExportRequest({...request,capturePageSource:true},page));
 const text='\ufeff源\r\n';
 let reads=0,exports=0,tabReads=0,drift=false;
 const api={dmt_SelectControl:{getCurrentDocumentInfo:async()=>{
   tabReads++;return {...valid.before,...(drift&&tabReads===2?{tabId:'wrong'}:{})};
 }},sys_FileManager:{getDocumentSource:async()=>{reads++;return text;},getProjectFileByProjectUuid:async()=>{
   exports++;return new File(['abc'],'project.epro2');
 }}};
 const hit=await exportOwnedProjectArchive(api,scoped);
 assert.equal(reads,1);assert.equal(exports,1);assert.equal(tabReads,3);
 assert.equal(Buffer.from(hit.page_source.base64,'base64').toString(),text);
 hit.file.sha256=valid.file.sha256;
 hit.page_source.sha256=createHash('sha256').update(text).digest('hex');
 assert.equal(validateProjectExportResult(hit,scoped).toString(),'abc');
 assert.throws(()=>validateProjectExportResult({...hit,page_source:{...hit.page_source,sha256:'0'.repeat(64)}},scoped));
 tabReads=0;drift=true;
 const stale=await exportOwnedProjectArchive(api,scoped);
 assert.equal(stale.status,'incomplete');assert.match(stale.error,/tab changed/);assert.equal(exports,1);
 api.sys_FileManager.getDocumentSource=async()=> '界'.repeat(180000);
 const oversized=await exportOwnedProjectArchive(api,scoped);
 assert.equal(oversized.status,'incomplete');assert.match(oversized.error,/UTF-8 budget/);assert.equal(exports,1);
 for(const [result,expected] of [
   [null,/non-string \(null\)/], [{private:'do not echo'},/non-string \(object\)/],
   ['',/empty string/], ['a'.repeat(524289),/524289 UTF-16 code units/],
   ['\ud800',/cannot round trip as UTF-8/],
 ]){
   api.sys_FileManager.getDocumentSource=async()=>result;
   const failure=await exportOwnedProjectArchive(api,scoped);
   assert.equal(failure.status,'incomplete');assert.match(failure.error,expected);
   assert.equal(failure.page_source,undefined);assert.equal(exports,1);
 }
});
