import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {mkdtempSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {inspectNativeWireEndpoints as inspect,compareNativeWirePcb as compare} from '../build/native-wire-endpoints.js';
const kernel=fileURLToPath(new URL('../../../.runtime/endpoint-k1-kernel/build/eda_endpoint_cli.exe',import.meta.url));
const row=(type,id,p)=>JSON.stringify({type,id,ticket:1})+'||'+JSON.stringify(p)+'|\n';
const head=(uuid,docType)=>JSON.stringify({type:'DOCHEAD'})+'||'+JSON.stringify({uuid,docType,client:'test'})+'|\n';
const attr=(id,parentId,key,value)=>row('ATTR',id,{parentId,key,value});
function source({rotation=0,isMirror=false,axis='up',net='GND',extra='',endX=5,override=false}={}){
 return head('sym','SYMBOL')+row('META','m',{docType:2})+row('PART','part',{})+
 row('PIN','pin',{partId:'part',x:-5,y:0,yAxisDirection:'up'})+attr('num','pin','Pin Number','01')+
 head('page','SCH_PAGE')+row('COMPONENT','c',{partId:'part',x:10,y:20,rotation,isMirror,yAxisDirection:axis})+
 attr('s','c','Symbol','sym')+attr('uid','c','Unique ID','u')+attr('d','c','Designator','U1')+attr('dev','c','Device','dev')+
 row('WIRE','wire',{})+row('LINE','line',{lineGroup:'wire',startX:0,startY:20,endX,endY:20,yAxisDirection:'up'})+attr('net','wire','NET',net)+
 (override?attr('override','c-pin','NO_CONNECT','yes'):'')+extra;
}
function board(net='GND'){return head('fp','FOOTPRINT')+row('PAD','p',{num:'01'})+head('pcb','PCB')+
 row('COMPONENT','b',{attrs:{'Unique ID':'u'}})+attr('fp','b','Footprint','fp')+attr('d','b','Designator','U1')+attr('dev','b','Device','dev')+
 row('PAD_NET',JSON.stringify(['PAD_NET','b','01','p']),{padNet:net});}
test('compiled C++ endpoint consumer retains original wire, line, attribute and pin evidence',()=>{
 const s=source(),r=inspect(s,'page',kernel),p=r.pin_nets[0];assert.equal(r.counts.candidates,1);assert.equal(p.net,'GND');
 assert.deepEqual(p.geometry.point,[5,20]);assert.equal(p.wire_groups[0].net_attributes[0].payload.value,'GND');assert.match(r.kernel_sha256,/^[0-9a-f]{64}$/);
 for(const loc of [p.pin_record.locator,p.wire_groups[0].record.locator,r.line_observations[0].record.locator])assert.equal(Buffer.from(s).subarray(loc.byte_start,loc.byte_end).toString(),loc.quote);
});
test('different WIRE groups remain ambiguous even when NET strings match',()=>{
 const extra=row('WIRE','other',{})+row('LINE','other-line',{lineGroup:'other',startX:5,startY:20,endX:5,endY:25,yAxisDirection:'up'})+attr('other-net','other','NET','GND');
 const p=inspect(source({extra}),'page',kernel).pin_nets[0];assert.equal(p.state,'unresolved');assert.ok(p.issues.includes('multiple-wire-groups'));
});
test('midsegment hits, unknown net, absent endpoint and unsupported transforms never become NC',()=>{
 for(const options of [{endX:10},{endX:4},{net:null},{net:''},{rotation:90},{isMirror:true},{axis:'down'},{override:true}]){
  const r=inspect(source(options),'page',kernel);assert.equal(r.counts.candidates,0);assert.equal(r.pin_nets[0].state,'unresolved');
 }
});
test('orphan, diagonal and invalid coordinate lines leave explicit page gaps',()=>{
 for(const p of [{lineGroup:'absent',startX:0,startY:0,endX:1,endY:0,yAxisDirection:'up'},
 {lineGroup:'wire',startX:0,startY:0,endX:1,endY:1,yAxisDirection:'up'},
 {lineGroup:'wire',startX:0,startY:0,endX:0.5,endY:0,yAxisDirection:'up'}]){
  const r=inspect(source({extra:row('LINE','bad',p)}),'page',kernel);assert.equal(r.counts.candidates,0);assert.ok(r.issues.includes('unsupported-or-orphan-lines'));
 }
});
test('same wire multiple matching segments preserve all endpoint evidence',()=>{
 const extra=row('LINE','second',{lineGroup:'wire',startX:5,startY:20,endX:5,endY:25,yAxisDirection:'up'});
 const r=inspect(source({extra}),'page',kernel);assert.equal(r.counts.candidates,1);assert.equal(r.pin_nets[0].geometry.endpoint_hits.length,2);
});
test('network comparison distinguishes equal, different and unresolved declarations',()=>{
 assert.equal(compare(source(),board(),'page','pcb',kernel).counts.equal_declarations,1);
 assert.equal(compare(source(),board('VDD'),'page','pcb',kernel).counts.different_declarations,1);
 const r=compare(source({rotation:90}),board(),'page','pcb',kernel);assert.equal(r.counts.unresolved,1);assert.equal(r.rows[0].schematic_net,null);
 assert.equal(r.electrical_connectivity,'not-verified');assert.equal(r.project_synchronization,'unknown');
});
test('kernel failure and wrong source page reject rather than emit partial success',()=>{
 assert.throws(()=>inspect(source(),'wrong',kernel),/page/);assert.throws(()=>inspect(source(),'page',kernel+'.missing'));
});
test('existing compiled comparison CLI explicitly selects endpoint consumer and protects output',()=>{
 const dir=mkdtempSync(join(tmpdir(),'wire-endpoint-'));try{
  const s=join(dir,'s.esch2'),p=join(dir,'p.epcb2'),o=join(dir,'result.json');writeFileSync(s,source());writeFileSync(p,board());
  const cli=fileURLToPath(new URL('../build/native-sch-pcb-correspondence-cli.js',import.meta.url));
  const args=[cli,'--schematic',s,'--pcb',p,'--page-uuid','page','--pcb-uuid','pcb','--output',o,'--endpoint-kernel',kernel];
  const run=spawnSync(process.execPath,args);assert.equal(run.status,0,run.stderr.toString());
  const result=JSON.parse(readFileSync(o));assert.equal(result.kind,'jlceda-native-wire-pcb-comparison');assert.equal(result.counts.equal_declarations,1);
  assert.notEqual(spawnSync(process.execPath,args).status,0);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
