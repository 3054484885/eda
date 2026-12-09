import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readdir,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {readPublicProject,checkPublicReadRequest,getPublicBytes,PUBLIC_READ_LIMIT} from '../build/community-read.js';
const p='a'.repeat(32),d='b'.repeat(32),request={project_uuid:p,document_uuid:d};
const good=()=>[
 {success:true,code:0,result:{uuid:p,public:true,origin:'pro',g_ticket:12,ticket:4}},
 {success:true,code:0,result:{project_uuid:p,g_ticket:12,ticket:4,schematics:{},schs:{},pcbs:{[d]:2},panels:{},symbols:{},footprints:{},devices:{},blobs:{}}},
 {success:true,code:0,result:{uuid:d,project_uuid:p}}
];
function getter(responses,urls=[]){let i=0;return async url=>{urls.push(url);const v=responses[i++];if(v instanceof Error)throw v;return {status:200,bytes:Buffer.from(typeof v==='string'?v:JSON.stringify(v))};};}
test('three sequential read-only fixed official routes preserve bytes and remain unverified',async()=>{
 const urls=[],inputs=good(),r=await readPublicProject(request,getter(inputs,urls));
 assert.equal(r.state,'document-response-candidate');assert.equal(r.error,null);assert.equal(r.manifest_counts.pcbs,1);assert.equal(r.document_kind,'pcbs');assert.equal(r.native_content_verified,false);assert.equal(r.complete_project_verified,false);assert.equal(r.host_verification,'not-run');
 assert.deepEqual(urls,[`https://pro.lceda.cn/api/v4/projects/${p}`,`https://pro.lceda.cn/api/projects/${p}/ticket?g_ticket=-1`,`https://pro.lceda.cn/api/v2/documents/${d}`]);
 r.observations.forEach((o,i)=>{assert.equal(Buffer.from(o.body_base64,'base64').toString(),JSON.stringify(inputs[i]));assert.match(o.body_sha256,/^[a-f0-9]{64}$/);assert.ok(o.finished_at);});
});
test('HTTP200 application401 stops and preserves failure body, no retry or downstream reads',async()=>{
 for(const index of [0,1,2]){const responses=good(),urls=[];responses[index]={success:false,code:401,message:'login'};const r=await readPublicProject(request,getter(responses,urls));assert.equal(r.state,'authentication-required');assert.equal(urls.length,index+1);assert.equal(r.observations.at(-1).http_status,200);assert.match(r.error,/401/);assert.equal(r.complete_project_verified,false);}
});

test('caller mutations during each awaited read cannot change URLs, project headers or recorded identity',async()=>{
 for(const mutationIndex of [0,1,2]){
  const input={...request},calls=[],responses=good();
  const r=await readPublicProject(input,async(url,project)=>{
   const index=calls.length;calls.push({url,project});
   await Promise.resolve();
   if(index===mutationIndex){input.project_uuid='c'.repeat(32);input.document_uuid='e'.repeat(32);input.extra='not part of the request';}
   return {status:200,bytes:Buffer.from(JSON.stringify(responses[index]))};
  });
  assert.equal(r.state,'document-response-candidate');assert.equal(r.project_uuid,p);assert.equal(r.document_uuid,d);
  assert.equal(Object.hasOwn(r,'extra'),false);
  assert.deepEqual(calls.map(x=>x.project),[p,p,p]);
  assert.deepEqual(calls.map(x=>x.url),[`https://pro.lceda.cn/api/v4/projects/${p}`,`https://pro.lceda.cn/api/projects/${p}/ticket?g_ticket=-1`,`https://pro.lceda.cn/api/v2/documents/${d}`]);
  assert.equal(r.native_content_verified,false);assert.equal(r.complete_project_verified,false);
 }
});

test('mutated input does not relabel an authentication failure or enable downstream reads',async()=>{
 const input={...request},calls=[];
 const r=await readPublicProject(input,async(url,project)=>{
  calls.push({url,project});input.project_uuid='c'.repeat(32);input.document_uuid='e'.repeat(32);
  await Promise.resolve();
  return {status:200,bytes:Buffer.from('{"success":false,"code":401}')};
 });
 assert.equal(r.state,'authentication-required');assert.equal(calls.length,1);
 assert.equal(r.project_uuid,p);assert.equal(r.document_uuid,d);assert.equal(calls[0].project,p);
 assert.equal(r.observations.length,1);assert.equal(r.native_content_verified,false);
});

test('the captured request is revalidated before any transport work',async()=>{
 let reads=0,calls=0;
 const input={get project_uuid(){return ++reads<=2?p:'../not-a-project';},document_uuid:d};
 await assert.rejects(()=>readPublicProject(input,async()=>{calls++;throw new Error('must not fetch');}),/Exact lowercase/);
 assert.equal(calls,0);
});
test('HTTP403 is access denied; malformed success or failures never become candidates',async()=>{
 let r=await readPublicProject(request,async()=>({status:403,bytes:Buffer.from('denied')}));assert.equal(r.state,'access-denied');assert.equal(r.observations.length,1);
 for(const first of [{success:'true',code:0,result:{}},{success:true,code:401,result:{}},{success:false,code:0,result:{}},'<html>login</html>','{"success":true,"success":false,"code":0}', '{"success":true,"code":0,"result":{"g_ticket":1e999}}',JSON.stringify(good()[0])+',"smuggled":true']){r=await readPublicProject(request,getter([first]));assert.equal(r.state,'error');assert.ok(r.error);assert.equal(r.observations.length,1);}
});
test('project identity/public origin, versions and missing categories gate document request',async()=>{
 const mutations=[xs=>xs[0].result.uuid=d,xs=>xs[0].result.public=false,xs=>xs[0].result.origin='std',xs=>xs[1].result.project_uuid=d,xs=>xs[1].result.g_ticket++,xs=>delete xs[1].result.symbols,xs=>xs[1].result.pcbs[d]=-1,xs=>delete xs[1].result.pcbs[d],xs=>xs[1].result.schs[d]=1];
 for(const mutate of mutations){const xs=good(),urls=[];mutate(xs);const r=await readPublicProject(request,getter(xs,urls));assert.equal(r.state,'error');assert.ok(urls.length<3,r.error);}
});
test('missing or mismatched native document identity is rejected, metadata is never native verification',async()=>{
 for(const result of [{},{uuid:p},{uuid:d,project_uuid:d}]){const xs=good();xs[2].result=result;const r=await readPublicProject(request,getter(xs));assert.equal(r.state,'error');assert.match(r.error,/Document identity/);}
});
test('network failures, oversized bodies, invalid status and malformed UTF8 remain errors',async()=>{
 const getters=[getter([new Error('timeout')]),async()=>({status:200,bytes:new Uint8Array(PUBLIC_READ_LIMIT+1)}),async()=>({status:999,bytes:Buffer.from('{}')}),async()=>({status:200,bytes:Buffer.from([0xc3,0x28])})];
 for(const get of getters){const r=await readPublicProject(request,get);assert.equal(r.state,'error');assert.equal(r.observations.length,1);assert.ok(r.error);}
 const missing=await readPublicProject(request,getter([new Error('offline')]));assert.equal(missing.observations[0].body_bytes,null);assert.equal(missing.observations[0].body_sha256,null);assert.equal(missing.observations[0].http_status,null);
});
test('transport rejects foreign/mutating routes and uses credential-free nonredirecting GET with public path header',async()=>{
 const previous=globalThis.fetch, calls=[];
 try{
  globalThis.fetch=async(url,opts)=>{calls.push({url:String(url),opts});return new Response('{"success":false,"code":401}',{status:200});};
  for(const url of ['https://example.org/api/v4/projects/'+p,'https://pro.lceda.cn/api/projects/'+p+'/delete','https://pro.lceda.cn/api/v2/documents/'+d+'?path='+p,'https://user:password@pro.lceda.cn/api/v4/projects/'+p])await assert.rejects(()=>getPublicBytes(url,p),/fixed official/);
  assert.equal(calls.length,0);const raw=await getPublicBytes('https://pro.lceda.cn/api/v2/documents/'+d,p);assert.equal(raw.status,200);assert.equal(calls.length,1);
  assert.equal(calls[0].opts.method,'GET');assert.equal(calls[0].opts.redirect,'error');assert.equal(calls[0].opts.credentials,'omit');assert.deepEqual(calls[0].opts.headers,{Accept:'application/json',path:p});
  globalThis.fetch=async()=>new Response(new Uint8Array(PUBLIC_READ_LIMIT+1),{status:200});
  await assert.rejects(()=>getPublicBytes('https://pro.lceda.cn/api/v2/documents/'+d,p),/exceeds 4 MiB/);
 }finally{globalThis.fetch=previous;}
});
test('request injection/extra fields and CLI C paths/overwrites fail before any network work',async()=>{
 for(const r of [{...request,project_uuid:'../api'},{...request,document_uuid:'B'.repeat(32)},{...request,url:'https://example.org'}])assert.throws(()=>checkPublicReadRequest(r));
 assert.match(tmpdir(),/^D:[\\/]/i);const dir=await mkdtemp(join(tmpdir(),'community-read-'));
 try{const cli=fileURLToPath(new URL('../build/community-read-cli.js',import.meta.url));for(const target of ['C:/public-test',dir]){const result=spawnSync(process.execPath,[cli,'--project-uuid',p,'--document-uuid',d,'--output-dir',target],{encoding:'utf8',timeout:5000});assert.equal(result.status,1,result.stderr);}assert.deepEqual(await readdir(dir),[]);}
 finally{await rm(dir,{recursive:true,force:true});}
});
