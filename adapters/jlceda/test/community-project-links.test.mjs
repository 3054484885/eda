import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {checkProjectLinksRequest,observeProjectLinks,getProjectLinksBytes} from '../build/community-project-links.js';
import {readPublicProject} from '../build/community-read.js';

const p='a'.repeat(32),s='b'.repeat(32),d='c'.repeat(32),q='d'.repeat(32);
const request={community_uuid:p,path:'example/power'};
const detail=()=>({uuid:p,path:request.path,public:true,publish:true,origin:'pro',license:'Apache 2.0'});
const images=()=>({boards:[{sch:s,pcb:q,schematic:{uuid:s,documents:[{uuid:d,schematic_uuid:s}]},pcb_info:{uuid:q}}],out_schematics:[],out_pcbs:[],panels:[]});
const response=(result)=>({status:200,bytes:Buffer.from(JSON.stringify({success:true,code:0,result}))});
const run=(first=detail(),second=images())=>{const calls=[];return {calls,promise:observeProjectLinks(request,async(url)=>{calls.push(url);return response(calls.length===1?first:second);})};};

test('official detail and explicit document relation yield candidate reader identities with full byte provenance',async()=>{
  const {promise,calls}=run();const r=await promise;assert.equal(r.state,'link-candidates');assert.equal(calls.length,2);
  assert.deepEqual(r.links.map(x=>x.reader_request),[{project_uuid:p,document_uuid:d},{project_uuid:p,document_uuid:q}]);
  assert.equal(r.links[0].source_pointer,'/result/boards/0/schematic/documents/0/uuid');
  assert.equal(r.links[0].editor_url,`https://pro.lceda.cn/editor#id=${p},tab=*${d}`);
  for(const o of r.observations){const raw=Buffer.from(o.body_base64,'base64');assert.equal(raw.length,o.body_bytes);assert.equal(createHash('sha256').update(raw).digest('hex'),o.body_sha256);}
  assert.equal(r.native_content_verified,false);assert.equal(r.complete_project_verified,false);assert.equal(r.pcb_layers,'unknown');
});
test('mapped request reaches existing reader which must independently reject membership/identity',async()=>{
  const mapped=await run().promise;let calls=0;
  const r=await readPublicProject(mapped.links[0].reader_request,async()=>{calls++;return response({...detail(),uuid:'e'.repeat(32),g_ticket:1,ticket:1});});
  assert.equal(calls,1);assert.equal(r.state,'error');assert.match(r.error,/identity/);
});
test('observed 16-character document identity is preserved, never padded for old reader',async()=>{
  const im=images();im.boards[0].schematic.documents[0].uuid='1'.repeat(16);
  const r=await run(detail(),im).promise;assert.equal(r.state,'link-candidates');assert.equal(r.links[0].document_id,'1'.repeat(16));assert.equal(r.links[0].reader_request,null);assert.equal(r.links[0].reader_compatibility,'unsupported-document-id');
});
test('standard and unknown origin stop before images',async()=>{
  for(const origin of ['std','new-origin']){const {promise,calls}=run({...detail(),origin});const r=await promise;assert.equal(r.state,'unresolved');assert.equal(calls.length,1);assert.deepEqual(r.links,[]);}
});
test('caller mutation during asynchronous transport cannot retarget document lookup',async()=>{
  const input={...request};let calls=0;
  const r=await observeProjectLinks(input,async(url)=>{
    calls++;input.community_uuid=q;input.path='other/project';
    assert.ok(url.includes(p));return response(calls===1?detail():images());
  });
  assert.equal(r.state,'link-candidates');assert.deepEqual(r.request,request);assert.equal(r.links[0].reader_request.project_uuid,p);
});
test('detail identity/path/public/publish and missing origin cannot produce mappings',async()=>{
  for(const patch of [{uuid:q},{path:'other/power'},{public:false},{publish:false},{origin:null}]){const {promise,calls}=run({...detail(),...patch});const r=await promise;assert.equal(r.state,'error');assert.equal(calls.length,1);assert.deepEqual(r.links,[]);}
});
test('license absent/null/empty stays unknown; declaration is not engineering approval',async()=>{
  for(const value of [null,'',undefined]){const dt=detail();if(value===undefined)delete dt.license;else dt.license=value;const r=await run(dt).promise;assert.equal(r.declared_license.state,'unknown');}
  assert.equal((await run({...detail(),license:{text:'Apache'}}).promise).state,'error');
});
test('missing categories, ambiguous IDs, invalid parent and missing referenced document invalidate all links',async()=>{
  const cases=[];
  let im=images();delete im.panels;cases.push(im);
  im=images();im.out_pcbs=[{uuid:d}];cases.push(im);
  im=images();im.boards[0].schematic.documents[0].schematic_uuid=q;cases.push(im);
  im=images();im.boards[0].sch=q;cases.push(im);
  im=images();im.boards[0].pcb=q+'0';cases.push(im);
  im=images();delete im.boards[0].pcb_info;cases.push(im);
  im=images();im.out_schematics=Array(257).fill({});cases.push(im);
  for(const value of cases){const r=await run(detail(),value).promise;assert.equal(r.state,'error');assert.deepEqual(r.links,[]);}
});
test('explicit empty categories remain unresolved, never complete native engineering',async()=>{
  const r=await run(detail(),{boards:[],out_schematics:[],out_pcbs:[],panels:[]}).promise;assert.equal(r.state,'unresolved');assert.equal(r.complete_project_verified,false);
});
test('standalone schematic, PCB and panel paths are explicit and unique',async()=>{
  const r=await run(detail(),{boards:[],out_schematics:[{uuid:s,documents:[{uuid:d,schematic_uuid:s}]}],out_pcbs:[{uuid:q}],panels:[{uuid:'f'.repeat(32)}]}).promise;
  assert.equal(r.state,'link-candidates');assert.deepEqual(r.links.map(x=>x.kind),['schs','pcbs','panels']);
});
test('request rejects extra members, traversal, encoded paths and credentials before transport',async()=>{
  for(const invalid of [{...request,extra:1},{...request,path:'../power'},{...request,path:'example/%2fpower'},{...request,path:'https://evil/x'},{...request,community_uuid:p.toUpperCase()}])assert.throws(()=>checkProjectLinksRequest(invalid));
});
test('HTTP/application errors, rate limits and malformed JSON keep complete observations without links',async()=>{
  const cases=[{status:401,bytes:Buffer.from('login')},{status:403,bytes:Buffer.from('denied')},{status:429,bytes:Buffer.from('wait')},... [401,403,100001].map(code=>({status:200,bytes:Buffer.from(JSON.stringify({success:false,code}))}))];
  for(const raw of cases){const r=await observeProjectLinks(request,async()=>raw);assert.ok(['authentication-required','access-denied','rate-limited'].includes(r.state));assert.deepEqual(r.links,[]);assert.equal(r.observations.length,1);assert.ok(r.observations[0].body_sha256);}
  for(const raw of [Buffer.from('{"success":true,"success":false,"code":0,"result":{}}'),Buffer.from([0xff]),Buffer.from('{"success":true,"code":0,"result":{"n":9007199254740993}}'),Buffer.from('{} ,"other":1'),Buffer.alloc(4*1024*1024+1)]){
    const r=await observeProjectLinks(request,async()=>({status:200,bytes:raw}));assert.equal(r.state,'error');assert.deepEqual(r.links,[]);
  }
});
test('transport route allowlist, credentials, redirect and byte cap are enforced',async()=>{
  const saved=globalThis.fetch;const seen=[];
  try{
    globalThis.fetch=async(url,options)=>{seen.push({url:String(url),options});return new Response('{}');};
    for(const url of [`https://evil.test/api/project/${p}`,`https://oshwhub.com/api/project/${p}/fork`,`https://oshwhub.com/api/project/${p}?x=1`])await assert.rejects(()=>getProjectLinksBytes(url,p));
    assert.equal(seen.length,0);await getProjectLinksBytes(`https://oshwhub.com/api/project/${p}/proImages`,p);
    assert.equal(seen[0].options.method,'GET');assert.equal(seen[0].options.credentials,'omit');assert.equal(seen[0].options.redirect,'error');assert.ok(seen[0].options.signal);
    globalThis.fetch=async()=>new Response(Buffer.alloc(4*1024*1024+1));await assert.rejects(()=>getProjectLinksBytes(`https://oshwhub.com/api/project/${p}`,p),/4 MiB/);
    globalThis.fetch=async()=>{throw new Error('redirect or timeout');};const r=await observeProjectLinks(request);assert.equal(r.state,'error');assert.equal(r.observations[0].body_sha256,null);
  }finally{globalThis.fetch=saved;}
});
test('detail timeout still covers a stalled body and does not retry',async()=>{
  const savedFetch=globalThis.fetch,savedTimer=globalThis.setTimeout;let calls=0,delay,cancelled=false;
  try{
    globalThis.setTimeout=(fn,ms,...args)=>{delay=ms;return savedTimer(fn,0,...args);};
    globalThis.fetch=async(_url,opts)=>{calls++;return {status:200,body:{getReader:()=>({read:()=>new Promise((_resolve,reject)=>opts.signal.addEventListener('abort',()=>reject(new Error('body deadline')),{once:true})),cancel:async()=>{cancelled=true;},releaseLock:()=>{}})}};};
    const r=await observeProjectLinks(request);assert.equal(delay,30000);assert.equal(calls,1);assert.equal(cancelled,true);assert.equal(r.state,'error');assert.equal(r.observations[0].body_sha256,null);
  }finally{globalThis.fetch=savedFetch;globalThis.setTimeout=savedTimer;}
});
test('built link CLI rejects C disk and existing output without touching target or requesting content',async()=>{
  assert.match(tmpdir(),/^D:[\\/]/i);const folder=await mkdtemp(join(tmpdir(),'community-links-'));
  try{
    const cli=fileURLToPath(new URL('../build/community-project-links-cli.js',import.meta.url));
    for(const output of ['C:/community-links-test',folder]){
      const r=spawnSync(process.execPath,[cli,'--community-uuid',p,'--path',request.path,'--output-dir',output],{encoding:'utf8',timeout:5000});assert.equal(r.status,1,r.stderr);
    }
    assert.deepEqual(await readdir(folder),[]);
  }finally{await rm(folder,{recursive:true,force:true});}
});
