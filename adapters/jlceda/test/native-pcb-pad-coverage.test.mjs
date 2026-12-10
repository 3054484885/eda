import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {inspectNativePcbPadCoverage as inspect} from '../build/native-pcb-pad-coverage.js';
const row=(type,id,payload)=>JSON.stringify({type,id,ticket:1})+'||'+(payload===undefined?'':JSON.stringify(payload))+'|';
const head=(uuid,type)=>JSON.stringify({type:'DOCHEAD'})+'||'+JSON.stringify({uuid,docType:type,client:'test'})+'|';
const pad=(id,num)=>row('PAD',id,{num});
const net=(id,num,payload={padNet:'GND'})=>row('PAD_NET',JSON.stringify(['PAD_NET','c',num,id]),payload);
function source(pads=[pad('p','01')],nets=[net('p','01')],attrs=[row('ATTR','a',{parentId:'c',key:'Footprint',value:'fp'})]){
 return [head('fp','FOOTPRINT'),...pads,head('pcb','PCB'),row('COMPONENT','c',{footprintPrimitives:false}),...attrs,...nets].join('\n');
}
test('same-source exact local ID and opaque pad number retain both original locators',()=>{
 const s=source(),r=inspect(s,'pcb'),c=r.components[0];
 assert.equal(c.state,'exact-declaration-coverage-candidate');assert.equal(r.counts.exact_coverage_candidates,1);
 assert.equal(c.pads[0].number,'01');assert.equal(c.pads[0].declarations[0].pad_id,'p');
 for(const loc of [c.pads[0].locator,c.declarations[0].declaration.locator])assert.equal(Buffer.from(s).subarray(loc.byte_start,loc.byte_end).toString(),loc.quote);
 assert.equal(r.physical_pin_correspondence,'not-proven');assert.equal(r.design_use,'not-authorized');
});
test('same count or number cannot hide wrong local identity or changed number',()=>{
 for(const n of [net('other','01'),net('p','1')]){
  const c=inspect(source(undefined,[n]),'pcb').components[0];assert.equal(c.state,'incomplete');
  assert.ok(c.pads[0].issues.includes('missing-active-pad-net'));
  assert.ok(c.declarations[0].issues.includes('no-exact-live-footprint-pad'));
 }
});
test('unmapped, unknown, duplicate-number and deleted pads cannot silently disappear',()=>{
 for(const pads of [[pad('p','01'),pad('q','2')],[pad('p','01'),pad('q','01')],[row('PAD','p',{})],[row('PAD','p',undefined)]]){
  const c=inspect(source(pads),'pcb').components[0];assert.equal(c.state,'incomplete');assert.equal(c.pads.length,pads.length);
 }
 assert.ok(inspect(source([row('PAD','p',undefined)]),'pcb').components[0].declarations[0].issues.includes('referenced-pad-deleted'));
});
test('missing, null or duplicate footprint references never fall back to name',()=>{
 for(const attrs of [[],[row('ATTR','a',{parentId:'c',key:'Footprint',value:null})],[row('ATTR','a',{parentId:'c',key:'Footprint',value:'fp'}),row('ATTR','b',{parentId:'c',key:'Footprint',value:'fp'})]]){
  const c=inspect(source(undefined,undefined,attrs),'pcb').components[0];assert.equal(c.state,'incomplete');assert.equal(c.footprint,null);
 }
});
test('deleted, missing and ambiguous net declarations retain gaps',()=>{
 for(const nets of [[],[net('p','01',{})],[row('PAD_NET',JSON.stringify(['PAD_NET','c','01','p']),undefined)],
  [net('p','01'),row('PAD_NET','["PAD_NET", "c", "01", "p"]',{padNet:'VDD'})]]){
  assert.equal(inspect(source(undefined,nets),'pcb').components[0].state,'incomplete');
 }
});
test('standalone PCB pads remain separate from component footprint coverage',()=>{
 const r=inspect(source()+'\n'+pad('standalone','1'),'pcb');assert.equal(r.standalone_pcb_pads.length,1);
 assert.equal(r.whole_board_pad_coverage,'not-proven');assert.equal(r.components[0].state,'exact-declaration-coverage-candidate');
});
test('missing or wrong-type referenced documents report exact failure',()=>{
 for(const [ref,problem] of [['absent','missing-footprint-document'],['pcb','wrong-footprint-document-type']]){
  const c=inspect(source(undefined,undefined,[row('ATTR','a',{parentId:'c',key:'Footprint',value:ref})]),'pcb').components[0];
  assert.ok(c.issues.includes(problem));assert.equal(c.state,'incomplete');
 }
});
test('compiled CLI coverage opt-in preserves legacy output and rejects duplicate switch',()=>{
 const dir=mkdtempSync(join(tmpdir(),'coverage-'));
 try{
  const input=join(dir,'source.epcb2'),out=join(dir,'coverage.json'),legacy=join(dir,'legacy.json');writeFileSync(input,source());
  const cli=fileURLToPath(new URL('../build/native-pcb-pad-nets-cli.js',import.meta.url));
  const args=['--input',input,'--pcb-uuid','pcb','--output',out];
  execFileSync(process.execPath,[cli,...args,'--with-footprint-coverage']);
  assert.equal(JSON.parse(readFileSync(out)).counts.exact_coverage_candidates,1);
  execFileSync(process.execPath,[cli,'--input',input,'--pcb-uuid','pcb','--output',legacy]);
  assert.equal(JSON.parse(readFileSync(legacy)).kind,'jlceda-native-pcb-pad-net-inventory');
  assert.throws(()=>execFileSync(process.execPath,[cli,...args,'--with-footprint-coverage','--with-footprint-coverage'],{stdio:'pipe'}));
 }finally{rmSync(dir,{recursive:true,force:true});}
});
