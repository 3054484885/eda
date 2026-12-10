import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,readFileSync,existsSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {inspectNativePcbPadNets as inspect} from '../build/native-pcb-pad-nets.js';
const row=(type,id,payload)=>JSON.stringify({type,id,ticket:1})+'||'+(payload===undefined?'':JSON.stringify(payload))+'|';
const head=(uuid='pcb',docType='PCB')=>JSON.stringify({type:'DOCHEAD'})+'||'+JSON.stringify({uuid,docType,client:'client'})+'|';
const net=(component='c',number='01',pad='p,1',payload={padNet:'GND'})=>row('PAD_NET',JSON.stringify(['PAD_NET',component,number,pad]),payload);
test('exact keyed declaration retains opaque numbers, source and deleted record',()=>{
 const source=[head(),row('COMPONENT','c',{attrs:{DeviceName:null}}),row('ATTR','a',{parentId:'c',key:'Designator',value:'U1'}),net(),row('LINE','gone',undefined)].join('\r\n');
 const r=inspect(source,'pcb');assert.equal(r.counts.active_pad_net_declarations,1);
 assert.equal(r.components[0].pad_nets[0].pad_number,'01');assert.equal(r.components[0].pad_nets[0].pad_id,'p,1');
 assert.equal(r.components[0].attributes[0].payload.value,'U1');assert.equal(r.components[0].device.state,'null');
 assert.equal(r.tombstones.length,1);assert.equal(r.copper_connectivity,'not-verified');assert.equal(r.pad_coverage,'not-proven');
 for(const d of r.pad_net_declarations)assert.equal(Buffer.from(source).subarray(d.locator.byte_start,d.locator.byte_end).toString(),d.locator.quote);
});
test('missing/null/empty/invalid net and orphan component remain explicit issues',()=>{
 for(const payload of [{},{padNet:null},{padNet:''},{padNet:0}]){
  const r=inspect([head(),net('absent','1','',payload)].join('\n'),'pcb');
  assert.equal(r.orphan_declarations.length,1);assert.equal(r.counts.unresolved_declarations,1);
  assert.ok(r.pad_net_declarations[0].issues.includes('missing-live-component'));
 }
});
test('tombstone is preserved without counting as active mapping or NC',()=>{
 const r=inspect([head(),row('COMPONENT','c',{}),net('c','1','p',undefined).replace(/\|\|.*$/, '|||')].join('\n'),'pcb');
 assert.equal(r.counts.active_pad_net_declarations,0);assert.equal(r.counts.deleted_pad_net_declarations,1);
 assert.deepEqual(r.pad_net_declarations[0].net,{state:'deleted',value:null});
});
test('malformed or mismatched document and keyed identities fail closed',()=>{
 for(const id of ['plain','["PAD_NET","c",1,"p"]','["PAD_NET","c","1"]','["PAD_NET","","1","p"]'])
  assert.throws(()=>inspect([head(),row('PAD_NET',id,{padNet:'GND'})].join('\n'),'pcb'));
 assert.throws(()=>inspect(head('pcb','FOOTPRINT'),'pcb'),/PCB document/);
 assert.throws(()=>inspect(head(),'missing'),/PCB document/);
});
test('distinct raw keys with identical decoded tuple stay ambiguous',()=>{
 const source=[head(),row('COMPONENT','c',{}),net('c','1','p'),row('PAD_NET','[ "PAD_NET", "c", "1", "p" ]',{padNet:'VCC'})].join('\n');
 const r=inspect(source,'pcb');assert.equal(r.counts.unresolved_declarations,2);
 assert.ok(r.pad_net_declarations.every(d=>d.issues.includes('ambiguous-decoded-pad-key')));
});
test('CLI independently reconstructs, protects output and rejects invalid source',()=>{
 const dir=mkdtempSync(join(tmpdir(),'pcb-pad-net-')),input=join(dir,'input.epcb2'),output=join(dir,'output.json');
 const repo=resolve(import.meta.dirname,'../../..'),cli=resolve(import.meta.dirname,'../build/native-pcb-pad-nets-cli.js');
 const python=process.env.PYTHON??join(repo,'.venv','Scripts','python.exe');
 const verify=join(repo,'scripts','verify_jlceda_native_pcb_pad_nets.py');
 try{
  writeFileSync(input,[head(),row('COMPONENT','c',{}),net()].join('\n'));
  execFileSync(process.execPath,[cli,'--input',input,'--pcb-uuid','pcb','--output',output]);
  execFileSync(python,['-O',verify,'--source',input,'--report',output]);
  const before=readFileSync(output);
  assert.notEqual(spawnSync(process.execPath,[cli,'--input',input,'--pcb-uuid','pcb','--output',output]).status,0);
  assert.deepEqual(readFileSync(output),before);
  const report=JSON.parse(before);report.pad_net_declarations[0].net.value='VCC';writeFileSync(output,JSON.stringify(report));
  assert.notEqual(spawnSync(python,['-O',verify,'--source',input,'--report',output]).status,0);
  writeFileSync(input,Buffer.from([0xff]));const bad=join(dir,'invalid.json');
  assert.notEqual(spawnSync(process.execPath,[cli,'--input',input,'--pcb-uuid','pcb','--output',bad]).status,0);
  assert.equal(existsSync(bad),false);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
