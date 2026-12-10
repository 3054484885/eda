import test from 'node:test';
import assert from 'node:assert/strict';
import {compareNativeSchPcb as compare} from '../build/native-sch-pcb-correspondence.js';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
const row=(type,id,payload)=>JSON.stringify({type,id,ticket:1})+'||'+(payload===undefined?'':JSON.stringify(payload))+'|\n';
const head=(uuid,docType)=>JSON.stringify({type:'DOCHEAD'})+'||'+JSON.stringify({uuid,docType,client:'test'})+'|\n';
const attr=(id,parentId,key,value)=>row('ATTR',id,{parentId,key,value});
function sch({number='01',uid='u',designator='U1',device='dev',extra='',symbolType=2}={}){
 return head('sym','SYMBOL')+row('META','m',{docType:symbolType})+row('PART','part',{})+row('PIN','pin',{partId:'part'})+
 attr('pn','pin','Pin Number',number)+row('ATTR','gone',undefined)+head('page','SCH_PAGE')+row('COMPONENT','c',{partId:'part'})+
 attr('s','c','Symbol','sym')+attr('u','c','Unique ID',uid)+attr('d','c','Designator',designator)+attr('v','c','Device',device)+extra;
}
function pcb({number='01',uid='u',designator='U1',device='dev',extra='',padExtra=''}={}){
 return head('fp','FOOTPRINT')+row('PAD','p',{num:number})+padExtra+head('pcb','PCB')+row('COMPONENT','b',{attrs:{'Unique ID':uid}})+
 attr('f','b','Footprint','fp')+attr('d','b','Designator',designator)+attr('v','b','Device',device)+
 row('PAD_NET',JSON.stringify(['PAD_NET','b',number,'p']),{padNet:'GND'})+extra;
}
test('unique stable identities and exact string numbers yield candidates with both sources retained',()=>{
 const r=compare(sch(),pcb(),'page','pcb');assert.equal(r.counts.identity_and_number_candidates,1);
 assert.equal(r.schematic_inventory.deleted_records.length,1);assert.equal(r.rows[0].pin_rows[0].number,'01');
 assert.equal(r.rows[0].pin_rows[0].pcb_pads[0].declarations[0].net.value,'GND');
 assert.equal(r.project_synchronization,'unknown');assert.equal(r.schematic_network_membership,'unknown');assert.equal(r.design_use,'not-authorized');
});
test('matching designators never substitute for a different or missing Unique ID',()=>{
 const r=compare(sch(),pcb({uid:'other'}),'page','pcb');assert.equal(r.counts.identity_and_number_candidates,0);assert.equal(r.rows.length,2);
 const missing=compare(sch({uid:null}),pcb(),'page','pcb');assert.equal(missing.unidentified_schematic_components.length,1);
});
test('duplicate identities, divergent Device or designator and opaque number changes block candidates',()=>{
 for(const board of [pcb({device:'other'}),pcb({designator:'U2'}),pcb({number:'1'}),pcb({extra:row('COMPONENT','dup',{attrs:{'Unique ID':'u'}})})]){
  assert.equal(compare(sch(),board,'page','pcb').counts.identity_and_number_candidates,0);
 }
});
test('exposed extra pad and unknown pin number are not discarded',()=>{
 const r=compare(sch(),pcb({padExtra:row('PAD','ep',{num:'5'})}),'page','pcb');
 assert.equal(r.rows[0].pin_rows.find(p=>p.number==='5').state,'pcb-only');assert.equal(r.counts.identity_and_number_candidates,0);
 assert.equal(compare(sch({number:null}),pcb(),'page','pcb').rows[0].unidentified_schematic_pins.length,1);
});
test('instance overrides and unknown symbol types remain unresolved, sheet symbol type20 is withheld',()=>{
 const r=compare(sch({extra:attr('o','c-pin','Pin Number','2')}),pcb(),'page','pcb');
 assert.ok(r.rows[0].issues.includes('unresolved-effective-pin-attributes'));
 assert.equal(compare(sch({symbolType:null}),pcb(),'page','pcb').withheld_schematic_symbols.length,0);
 assert.equal(compare(sch({symbolType:20}),pcb(),'page','pcb').withheld_schematic_symbols.length,1);
});
test('wrong document selections reject instead of selecting first available',()=>{
 assert.throws(()=>compare(sch(),pcb(),'wrong','pcb'),/page/);assert.throws(()=>compare(sch(),pcb(),'page','wrong'),/PCB/);
});
test('compiled CLI reads D sources and refuses overwrite or invalid UTF8 without output',()=>{
 const dir=mkdtempSync(join(tmpdir(),'sch-pcb-'));try{
  const s=join(dir,'s.esch2'),p=join(dir,'p.epcb2'),o=join(dir,'out.json'),bad=join(dir,'bad.json');writeFileSync(s,sch());writeFileSync(p,pcb());
  const cli=fileURLToPath(new URL('../build/native-sch-pcb-correspondence-cli.js',import.meta.url));
  const args=[cli,'--schematic',s,'--pcb',p,'--page-uuid','page','--pcb-uuid','pcb','--output',o];
  assert.equal(spawnSync(process.execPath,args).status,0);assert.equal(JSON.parse(readFileSync(o)).counts.identity_and_number_candidates,1);
  assert.notEqual(spawnSync(process.execPath,args).status,0);writeFileSync(s,Buffer.from([255]));
  const retry=[...args];retry[retry.length-1]=bad;assert.notEqual(spawnSync(process.execPath,retry).status,0);assert.equal(existsSync(bad),false);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
