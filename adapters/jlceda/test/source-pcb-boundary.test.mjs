import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {observeBundle} from '../build/source-bundle.js';
import {preparePcbBoundary} from '../build/source-pcb-boundary.js';
import {validatePcbBoundaryTransport} from '../build/source-pcb-boundary-cli.js';
const row=(type,id,data)=>JSON.stringify({type,...(id?{id,ticket:1}:{})})+'||'+JSON.stringify(data)+'|\n';
const head=(type,id)=>row('DOCHEAD',null,{docType:type,uuid:id,client:'fixture'});
const region={schema_version:1,unit:'mil',bounds:[[0,0],[10,10]],evidence:'synthetic region, not module ownership'};
function fixture(extra=''){
 return observeBundle('source.epru',Buffer.from(head('BOARD','b')+row('META','m',{title:'Board'})+
  head('PCB','pcb')+row('META','m',{title:'Board',board:'b',parent:''})+row('COMPONENT','a',{x:5,y:5})+
  row('PAD_NET',JSON.stringify(['PAD_NET','a','1','p']),{padNet:'N'})+
  row('LINE','line',{netName:'N',layerId:1,width:0.5,startX:-5,startY:5,endX:15,endY:5})+
  row('VIA','via',{netName:'N',centerX:5,centerY:5})+row('LINE','other',{netName:'X',startX:1,startY:1,endX:2,endY:2})+extra));
}
test('source boundary transport preserves line width/net/layer and unsupported copper without ownership claims',()=>{
 const project=fixture(),before=JSON.stringify(project),p=preparePcbBoundary(project,'pcb',['a'],region);
 assert.equal(JSON.stringify(project),before);assert.deepEqual(p.request.bounds,[[0,0],[100000,100000]]);
 assert.deepEqual(p.request.segments,[{id:'line',net:'N',layer:1,width:5000,start:[-50000,50000],end:[150000,50000]}]);
 assert.equal(p.unsupported[0].type,'VIA');assert.equal(p.assessment.copy_ready,false);
 assert.ok(p.module.remaining_board_atoms.some(a=>a.atom.id==='other'));
});
test('invalid/subgrid region and line geometry cannot be rounded or silently clipped',()=>{
 for(const r of [null,{}, {...region,unit:'mm'},{...region,bounds:[[0,0],[0,1]]},
  {...region,bounds:[[0,0],[1.00001,1]]},{...region,evidence:''}])assert.throws(()=>preparePcbBoundary(fixture(),'pcb',['a'],r));
 const p=preparePcbBoundary(fixture(row('LINE','bad',{netName:'N',layerId:1,width:0,startX:1,startY:1,endX:2,endY:2})),'pcb',['a'],region);
 assert.equal(p.request.segments.length,1);assert.ok(p.unsupported.some(a=>a.reason==='unsupported-line-geometry'));
});
test('actual boundary kernel consumes source and transport rejects identity/shape/status tampering',()=>{
 const p=preparePcbBoundary(fixture(),'pcb',['a'],region);
 const exe=fileURLToPath(new URL('../../../.runtime/pcb-transform-kernel/build/eda_pcb_boundary_cli.exe',import.meta.url));
 const run=spawnSync(exe,[],{input:JSON.stringify(p.request),encoding:'utf8',timeout:15000,windowsHide:true});
 assert.equal(run.status,0,run.stderr);const r=JSON.parse(run.stdout);validatePcbBoundaryTransport(r,p.request);
 assert.equal(r.rows[0].relation,'clipped');assert.equal(r.rows[0].boundary_points.length,2);
 assert.deepEqual(r.rows[0].interval,[{numerator:'1',denominator:'4'},{numerator:'3',denominator:'4'}]);
 for(const edit of [r=>r.rows.pop(),r=>r.rows[0].net='X',r=>r.rows[0].width=1,
  r=>r.rows[0].interval[0].denominator='0',r=>r.rows[0].relation='accepted',r=>r.module_ownership='verified']){
  const bad=structuredClone(r);edit(bad);assert.throws(()=>validatePcbBoundaryTransport(bad,p.request));
 }
});

test('actual boundary CLI preserves source, rejects overwrite and refuses invalid region before output',async()=>{
 const dir=await mkdtemp(fileURLToPath(new URL('../../../.runtime/pcb-boundary-test-',import.meta.url)));
 try{
  await mkdir(join(dir,'input'));
  const p=fixture(),bytes=p.observation.documents.map(d=>head(d.doc_type,d.uuid)+d.atoms.map(a=>row(a.type,a.id,a.data)).join('')).join('');
  const input=join(dir,'input','source.epru'),regionPath=join(dir,'region.json'),output=join(dir,'report.json');
  await writeFile(input,bytes);await writeFile(regionPath,JSON.stringify(region));
  const kernel=fileURLToPath(new URL('../../../.runtime/pcb-transform-kernel/build/eda_pcb_boundary_cli.exe',import.meta.url));
  const args=['build/source-pcb-boundary-cli.js','--input',input,'--pcb','pcb','--components','["a"]','--region',regionPath,'--kernel',kernel,'--output',output];
  const invoke=()=>spawnSync(process.execPath,args,{encoding:'utf8',timeout:15000,windowsHide:true});
  const first=invoke();assert.equal(first.status,0,first.stderr);
  const report=await readFile(output);assert.equal(JSON.parse(report).result.rows[0].relation,'clipped');
  assert.notEqual(invoke().status,0);assert.deepEqual(await readFile(output),report);
  args[12]=join(dir,'bad.json');await writeFile(regionPath,JSON.stringify({...region,bounds:[[0,0],[0,0]]}));
  assert.notEqual(invoke().status,0);await assert.rejects(readFile(join(dir,'bad.json')),e=>e.code==='ENOENT');
  await writeFile(regionPath,JSON.stringify(region));args[12]=join(dir,'input','bad.json');assert.notEqual(invoke().status,0);
  assert.equal(await readFile(input,'utf8'),bytes);
 }finally{await rm(dir,{recursive:true,force:true});}
});
