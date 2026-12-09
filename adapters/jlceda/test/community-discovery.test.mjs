import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,readdir,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {checkDiscoveryRequest,discoverCommunityProjects,postDiscoveryBytes,DISCOVERY_URL,DISCOVERY_LIMIT} from '../build/community-discovery.js';

const request={keywords:'四层 电源 buck',page:1,pageSize:2};
const item=(uuid='a'.repeat(32),path='engineer/Buck-Module')=>({uuid,path,name:'四层降压模块',origin:'pro',public:true});
const good=()=>({success:true,code:0,result:{page:1,pageSize:2,totalPage:1,total:2,lists:[item(),item('b'.repeat(32),'another/Power_2')]}});
function transport(value,status=200){return async()=>({status,bytes:Buffer.from(typeof value==='string'?value:JSON.stringify(value))});}

test('functional keywords are sent unchanged; candidates preserve community identity and exact source pointers',async()=>{
 const body=JSON.stringify(good()),seen=[];
 const r=await discoverCommunityProjects(request,async query=>{seen.push(query);return {status:200,bytes:Buffer.from(body)};});
 assert.deepEqual(seen,[request]);assert.equal(r.state,'search-results-candidate');assert.equal(r.error,null);
 assert.equal(r.observation.body_complete,true);assert.equal(Buffer.from(r.observation.body_base64,'base64').toString(),body);
 assert.equal(r.observation.body_sha256,createHash('sha256').update(body).digest('hex'));
 assert.deepEqual(r.candidates.map(c=>c.source_pointer),['/result/lists/0','/result/lists/1']);
 assert.deepEqual(r.candidates.map(c=>c.rank),[1,2]);
 const c=r.candidates[0];assert.equal(c.community_uuid,'a'.repeat(32));assert.equal(c.identity_namespace,'oshwhub-community-project');
 assert.equal(c.path,'engineer/Buck-Module');assert.equal(c.name,'四层降压模块');assert.equal(c.origin,'pro');assert.equal(c.public,true);
 assert.equal(c.canonical_url,'https://oshwhub.com/engineer/Buck-Module');assert.equal(c.native_mapping,'unresolved');
 for(const k of ['layer_count','license','electrical_ratings'])assert.equal(c[k],null);
 assert.equal(r.host_verification,'not-run');assert.equal(r.engineering_verification,'not-run');
});

test('query is snapshotted and transport mutation cannot alter the report request',async()=>{
 const original={...request};
 const r=await discoverCommunityProjects(original,async query=>{query.keywords='mutated';original.keywords='also-mutated';return {status:200,bytes:Buffer.from(JSON.stringify(good()))};});
 assert.equal(r.request.keywords,request.keywords);assert.equal(r.state,'search-results-candidate');
});

test('zero matches are distinct from failures; page ranks use explicit page without automatic pagination',async()=>{
 for(const totalPage of [0,1]){
  const r=await discoverCommunityProjects(request,transport({success:true,code:0,result:{page:1,pageSize:2,total:0,totalPage,lists:[]}}));
  assert.equal(r.state,'no-results');assert.deepEqual(r.candidates,[]);assert.equal(r.error,null);
 }
 const value=good();value.result.page=2;value.result.total=4;value.result.totalPage=2;
 let calls=0;const r=await discoverCommunityProjects({...request,page:2},async()=>{calls++;return transport(value)();});
 assert.equal(calls,1);assert.deepEqual(r.candidates.map(c=>c.rank),[3,4]);
});

test('HTTP status and application status are classified with complete original failure bytes',async()=>{
 for(const [code,state] of [[401,'authentication-required'],[403,'access-denied'],[429,'rate-limited'],[503,'http-error']]){
  let calls=0;const r=await discoverCommunityProjects(request,async()=>{calls++;return transport('original failure',code)();});
  assert.equal(calls,1);assert.equal(r.state,state);assert.deepEqual(r.candidates,[]);assert.equal(r.observation.http_status,code);
  assert.equal(Buffer.from(r.observation.body_base64,'base64').toString(),'original failure');
 }
 for(const [code,state] of [[401,'authentication-required'],[403,'access-denied'],[429,'rate-limited'],[100001,'rate-limited'],[422,'application-error'],[0,'application-error']]){
  const r=await discoverCommunityProjects(request,transport({success:false,code,message:'untrusted text'}));assert.equal(r.state,state);assert.deepEqual(r.candidates,[]);
 }
});

test('incomplete/failed transport never records a hash or base64 of an incomplete prefix',async()=>{
 for(const t of [async()=>{throw new Error('offline');},async()=>({status:999,bytes:Buffer.from('{}')}),async()=>({status:200,bytes:new Uint8Array(DISCOVERY_LIMIT+1)})]){
  const r=await discoverCommunityProjects(request,t);assert.equal(r.state,'fetch-error');assert.equal(r.observation.body_complete,false);assert.equal(r.observation.body_sha256,null);assert.equal(r.observation.body_base64,null);assert.deepEqual(r.candidates,[]);
 }
 const r=await discoverCommunityProjects(request,async()=>{throw new Error('x'.repeat(10000));});assert.equal(r.error.length,512);
});

test('schema drift is explicit and rejected atomically even after a valid first item',async()=>{
 const changes=[v=>delete v.result.lists[1].uuid,v=>v.result.lists[1].uuid='A'.repeat(32),v=>v.result.lists[1].uuid='a'.repeat(32),v=>v.result.lists[1].path=v.result.lists[0].path,
  v=>v.result.lists[1].name='',v=>v.result.lists[1].origin=null,v=>v.result.lists[1].public='true',v=>v.result.page=2,v=>v.result.pageSize=3,v=>v.result.totalPage=4,v=>v.result.total=-1,v=>v.result.total=0,
  v=>v.success='true',v=>v.code=401,v=>delete v.result.total,v=>v.result.lists={},v=>v.result.page=true,v=>v.result.lists[1].name='\ud800',v=>v.result.lists=[],v=>v.result.lists.pop()];
 for(const change of changes){const value=good();change(value);const r=await discoverCommunityProjects(request,transport(value));assert.equal(r.state,'schema-error',r.error);assert.deepEqual(r.candidates,[]);assert.equal(r.pagination,null);assert.ok(r.error);}
});

test('foreign/encoded/traversal/credential paths never become canonical community URLs',async()=>{
 for(const path of ['https://evil.test/x','//evil.test/x','../secret','user/..','user/%2e%2e','user/a?x=1','user/a#hash','user/a/b','user\\x/slug','user:pass/slug','user/%2fsecret','user/\u0000bad']){
  const v=good();v.result.lists[1].path=path;const r=await discoverCommunityProjects(request,transport(v));assert.equal(r.state,'schema-error',path);assert.deepEqual(r.candidates,[]);
 }
});

test('literal std/unknown origin/public false remain literal metadata with no inferred Professional mapping',async()=>{
 const v=good();v.result.lists[0].origin='std';v.result.lists[1].origin='new-origin';v.result.lists[1].public=false;
 const r=await discoverCommunityProjects(request,transport(v));assert.equal(r.state,'search-results-candidate');assert.equal(r.candidates[0].origin,'std');assert.equal(r.candidates[1].origin,'new-origin');assert.equal(r.candidates[1].public,false);assert.equal(r.candidates[1].native_mapping,'unresolved');
});

test('strict JSON rejects duplicate keys, unsafe numbers, trailing envelope escape, deep nesting and invalid UTF8',async()=>{
 const malformed=['{"success":true,"success":false,"code":0}', '{"success":true,"code":0,"result":{"total":9007199254740993}}',JSON.stringify(good())+',"smuggled":true','{"x":'+ '['.repeat(65)+']'.repeat(65)+'}', '<html>login</html>'];
 for(const text of malformed){const r=await discoverCommunityProjects(request,transport(text));assert.equal(r.state,'schema-error');assert.deepEqual(r.candidates,[]);assert.equal(r.observation.body_complete,true);}
 const r=await discoverCommunityProjects(request,async()=>({status:200,bytes:Buffer.from([0xc3,0x28])}));assert.equal(r.state,'schema-error');assert.equal(r.observation.body_complete,true);
});

test('request exact fields and bounds reject before transport including arbitrary URL or credential injection',async()=>{
 let calls=0;
 for(const value of [{...request,url:'https://evil.test'},{...request,type:'device'},{...request,keywords:''},{...request,keywords:'  '},{...request,keywords:'x'.repeat(257)},{...request,keywords:'x\ny'},{...request,keywords:'\ud800'},{...request,page:0},{...request,page:101},{...request,pageSize:21},{...request,page:true},{...request,pageSize:1.5}]){
  assert.throws(()=>checkDiscoveryRequest(value));await assert.rejects(()=>discoverCommunityProjects(value,async()=>{calls++;throw new Error('must not run');}));
 }
 assert.equal(calls,0);for(const keywords of ['电源','buck','battery charger','power module 24V to 5V'])assert.doesNotThrow(()=>checkDiscoveryRequest({...request,keywords}));
});

test('actual fetch boundary uses only fixed credential-free nonredirecting read-only POST and cancels oversized body',async()=>{
 const previous=globalThis.fetch,calls=[];
 try{
  globalThis.fetch=async(url,opts)=>{calls.push({url:String(url),opts});return new Response(JSON.stringify(good()));};
  const r=await discoverCommunityProjects(request);assert.equal(r.state,'search-results-candidate');assert.equal(calls.length,1);const call=calls[0];
  assert.equal(call.url,DISCOVERY_URL);assert.equal(call.opts.method,'POST');assert.equal(call.opts.credentials,'omit');assert.equal(call.opts.redirect,'error');
  assert.deepEqual(call.opts.headers,{Accept:'application/json','Content-Type':'application/json'});
  assert.deepEqual(JSON.parse(call.opts.body),{type:'project',keywords:request.keywords,category:'all',sort:'',page:1,pageSize:2});
  let cancelled=false,released=false;
  globalThis.fetch=async()=>({status:200,body:{getReader:()=>({read:async()=>({done:false,value:new Uint8Array(DISCOVERY_LIMIT+1)}),cancel:async()=>{cancelled=true;},releaseLock:()=>{released=true;}})}});
  const oversized=await discoverCommunityProjects(request);assert.equal(oversized.state,'fetch-error');assert.equal(oversized.observation.body_sha256,null);assert.equal(cancelled,true);assert.equal(released,true);
 }finally{globalThis.fetch=previous;}
});

test('30-second abort remains active after headers while waiting for body, with no retry',async()=>{
 const previousFetch=globalThis.fetch,previousTimer=globalThis.setTimeout;let delay,calls=0,cancelled=false,released=false;
 try{
  globalThis.setTimeout=(callback,ms,...args)=>{delay=ms;return previousTimer(callback,0,...args);};
  globalThis.fetch=async(_url,opts)=>{calls++;return {status:200,body:{getReader:()=>({read:()=>new Promise((_resolve,reject)=>opts.signal.addEventListener('abort',()=>reject(new Error('aborted during body')),{once:true})),cancel:async()=>{cancelled=true;},releaseLock:()=>{released=true;}})}};};
  const r=await discoverCommunityProjects(request);assert.equal(delay,30000);assert.equal(calls,1);assert.equal(r.state,'fetch-error');assert.equal(r.observation.body_complete,false);assert.equal(cancelled,true);assert.equal(released,true);
 }finally{globalThis.fetch=previousFetch;globalThis.setTimeout=previousTimer;}
});

test('built CLI rejects C output, existing destination and ambiguous arguments before any network request',async()=>{
 assert.match(tmpdir(),/^D:[\\/]/i);const folder=await mkdtemp(join(tmpdir(),'community-discovery-'));
 try{
  const cli=fileURLToPath(new URL('../build/community-discovery-cli.js',import.meta.url));
  const base=['--keywords','buck power','--page','1','--page-size','2','--output-dir'];
  for(const output of ['C:/discovery-test',folder]){const p=spawnSync(process.execPath,[cli,...base,output],{encoding:'utf8',timeout:5000});assert.equal(p.status,1,p.stderr);}
  for(const args of [['--keywords','buck','--page','01'],['--keywords','buck','--keywords','again']]){const p=spawnSync(process.execPath,[cli,...args],{encoding:'utf8',timeout:5000});assert.equal(p.status,1);}
  assert.deepEqual(await readdir(folder),[]);
 }finally{await rm(folder,{recursive:true,force:true});}
});
