import test from 'node:test';
import assert from 'node:assert/strict';
import {observeBundle} from '../build/source-bundle.js';
import {prepareSourceEndpoints} from '../build/source-endpoints.js';
import {validateEndpointResult} from '../build/endpoint-result.js';
import {spawnSync} from 'node:child_process';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
const row=(type,id,data)=>JSON.stringify({type,...(id?{id}:{}),ticket:1})+'||'+JSON.stringify(data)+'|\n';
const head=(docType,uuid)=>row('DOCHEAD',null,{docType,uuid,client:'fixture'});
test('kernel transport rejects duplicate cross-category hits and malformed references',()=>{
 const request={pins:[{id:'p'}],segments:[{id:'s',group:'w'}]};
 const good={schema_version:2,kind:'exact-wire-endpoints',unit:'sch-raw-0.01inch',axis:'up',electrical_connectivity:'not-verified',rows:[{id:'p',point:[0,0],endpoint_hits:[{segment_id:'s',group:'w'}],interior_hits:[]}]};
 assert.equal(validateEndpointResult(good,request),1);
 for(const mutate of [r=>{r.extra=1;},r=>{r.rows[0].extra=1;},r=>{r.rows[0].interior_hits=[{segment_id:'s',group:'w'}];},r=>{r.rows[0].endpoint_hits[0].group='wrong';},r=>{r.rows[0].id='missing';},r=>{r.rows[0].point=[NaN,0];},r=>{r.rows[0].endpoint_hits[0].extra=1;},r=>{r.rows=[];}]){
  const bad=structuredClone(good);mutate(bad);assert.throws(()=>validateEndpointResult(bad,request));
 }
});
function fixture({rotation=90,mirror=false,axis,extra='',line={}}={}){
 const direction=axis===undefined?{}:{yAxisDirection:axis};
 return observeBundle('fixture.epru',Buffer.from(head('SYMBOL','sym')+row('PART','part',{})+row('PIN','pin',{partId:'part',x:2,y:3,...direction})+
 head('BOARD','b')+row('META','META',{title:'B'})+head('SCH','s')+row('META','META',{title:'S',board:'b'})+
 head('SCH_PAGE','p')+row('META','META',{title:'P',schematic:'s'})+row('COMPONENT','c',{partId:'part',x:10,y:20,rotation,isMirror:mirror,...direction})+
 row('ATTR','symbol',{parentId:'c',key:'Symbol',value:'sym'})+row('WIRE','w',{})+
 row('LINE','l',{lineGroup:'w',startX:13,startY:18,endX:14,endY:18,...direction,...line})+extra));
}
test('source request preserves axis basis and rotation without claiming net connectivity',()=>{
 const r=prepareSourceEndpoints(fixture(),'p');
 assert.equal(r.request.schema_version,2);assert.equal(r.request.pins[0].origin_axis,'down');
 assert.equal(r.request.pins[0].rotation,90);assert.equal(r.components[0].axis.basis,'absent-default-down');
 assert.equal(r.components[0].pins[0].source.document_uuid,'sym');
 assert.equal(r.summary.electrical_connectivity,'not-verified');
 assert.equal(prepareSourceEndpoints(fixture({axis:'up'}),'p').request.pins[0].local_axis,'up');
 assert.throws(()=>prepareSourceEndpoints(fixture(),'missing'));
});
test('actual endpoint CLI runs C++ and protects originals and existing outputs',async()=>{
 const repo=fileURLToPath(new URL('../../../',import.meta.url));
 const base=await mkdtemp(join(resolve(repo,'.runtime'),'endpoint-cli-test-'));
 try{
  const sources=join(base,'sources');await mkdir(sources);
  const input=join(sources,'source.epru'),output=join(base,'report.json');
  // Fresh serialization uses the original partial fixture bytes, not a report as source.
  const observed=fixture();
  const original=[];
  for(const d of observed.observation.documents){original.push(JSON.stringify(d.shell)+'||'+JSON.stringify(d.header)+'|\n');for(const a of d.atoms)original.push(JSON.stringify(a.shell)+'||'+JSON.stringify(a.data)+'|\n');}
  const bytes=original.join('');await writeFile(input,bytes);
  const cli=fileURLToPath(new URL('../build/source-endpoints-cli.js',import.meta.url));
  const kernel=resolve(repo,'.runtime/endpoint-k1-kernel/build/eda_endpoint_cli.exe');
  const args=['--input',input,'--page','p','--kernel',kernel,'--output',output];
  const run=(a)=>spawnSync(process.execPath,[cli,...a],{encoding:'utf8',env:process.env});
  const first=run(args);assert.equal(first.status,0,first.stderr);
  const report=JSON.parse(await readFile(output,'utf8'));
  assert.deepEqual(report.result.rows[0].point,[13,-18]);
  assert.equal(report.result.rows[0].endpoint_hits.length,1);
  assert.equal(report.electrical_connectivity,'not-verified');
  const saved=await readFile(output);assert.equal(run(args).status,1);
  assert.deepEqual(await readFile(output),saved);assert.equal(await readFile(input,'utf8'),bytes);
  assert.equal(run([...args.slice(0,-1),join(sources,'bad.json')]).status,1);
 }finally{await rm(base,{recursive:true,force:true});}
});
test('unsupported transforms and unknown instance attributes remain visible',()=>{
 for(const options of [{mirror:true},{rotation:45},{axis:null},{extra:row('ATTR','override',{parentId:'c-pin',key:'Pin Number',value:'2'})}]){
  const r=prepareSourceEndpoints(fixture(options),'p');assert.equal(r.request.pins.length,0);
  assert.equal(r.components.length,1);assert.ok(r.components[0].pins[0].issues.length);
 }
 for(const line of [{lineGroup:'missing'},{endX:13},{endY:19},{startX:1.5}]){
  const r=prepareSourceEndpoints(fixture({line}),'p');assert.equal(r.request.segments.length,0);assert.ok(r.lines[0].issues.length);
 }
});
