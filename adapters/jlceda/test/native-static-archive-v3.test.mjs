import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,readFileSync,existsSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {inspectNativeStaticArchiveV3 as inspect} from '../build/native-static-archive-v3.js';
import {inspectNativeStaticArchiveV2 as old} from '../build/native-static-archive-v2.js';

const row=(type,id,payload,empty=false)=>JSON.stringify({type,ticket:1,...(id===undefined?{}:{id})})+'||'+(empty?'':JSON.stringify(payload))+'|';
const head=()=>row('DOCHEAD',undefined,{uuid:'d',docType:'PCB',client:'c'});
const fixture=()=> '\uFEFF'+[head(),row('META','META',{title:'电源'}),row('NET','["NET",""]',null,true),
  row('RULE_SELECTOR','["RULE_SELECTOR",["NET",""]]',null,true),row('LINE','deleted',null,true),row('LINE','live',{x:1})].join('\r\n')+'\r\n';

test('v3 retains all empty rows and original UTF8 locators; v2 still rejects',()=>{
  const source=fixture(),r=inspect(source),bytes=Buffer.from(source);
  assert.equal(r.schema_version,3);assert.equal(r.profile_id,'jlceda-native-static-archive-v3');
  assert.equal(r.summary.tombstone_count,3);assert.equal(r.summary.live_atom_count,2);
  assert.equal(r.documents[0].records.length,5);assert.equal(r.documents[0].head.payload_state,'object');
  for(const row of r.documents[0].records){assert.equal(bytes.subarray(row.locator.byte_start,row.locator.byte_end).toString(),row.locator.quote);if(row.payload_state==='empty'){assert.equal(row.payload,null);assert.equal(row.payload_quote,'');}}
  assert.throws(()=>old(source),/tombstone/);assert.equal(r.network_membership,'unknown');assert.equal(r.host_verification,'not-run');
});

test('empty rows cannot bypass normalized duplicate identity refusal',()=>{
  for(const [a,b] of [['abc','ABC'],['["NET","gnd"]','["NET","GND"]']])for(const empty of [true,false])
    assert.throws(()=>inspect([head(),row('NET',a,{},empty),row('NET',b,{},!empty)].join('\n')),/Repeated/);
});

test('head/meta empty, literal null and collaboration remain rejected',()=>{
  for(const source of [row('DOCHEAD',undefined,null,true),[head(),row('META','META',null,true)].join('\n'),
    [head(),row('LINE','l',null)].join('\n'),[head(),row('DELETE_DOC','x',null,true)].join('\n')])assert.throws(()=>inspect(source));
  const pending=head()+'\n'+JSON.stringify({type:'LINE',id:'l',ticket:1,pend:false})+'|||';assert.throws(()=>inspect(pending),/outer/);
});

test('compiled CLI output independently reconstructs and refuses overwrites/invalid UTF8',()=>{
  const dir=mkdtempSync(join(tmpdir(),'static-v3-')),input=join(dir,'input.txt'),output=join(dir,'output.json');
  const repo=resolve(import.meta.dirname,'../../..'),cli=resolve(import.meta.dirname,'../build/native-static-archive-v3-cli.js');
  try{
    writeFileSync(input,fixture());execFileSync(process.execPath,[cli,'--input',input,'--output',output]);
    const python=process.env.PYTHON??join(repo,'.venv','Scripts','python.exe');
    execFileSync(python,['-O',join(repo,'scripts','verify_jlceda_native_static_v3.py'),'--report',output],{cwd:repo});
    assert.notEqual(spawnSync(process.execPath,[cli,'--input',input,'--output',output]).status,0);
    writeFileSync(input,Buffer.from([0xff]));const invalid=join(dir,'invalid.json');
    assert.notEqual(spawnSync(process.execPath,[cli,'--input',input,'--output',invalid]).status,0);assert.equal(existsSync(invalid),false);
    const changed=JSON.parse(readFileSync(output,'utf8'));changed.documents[0].records[1].payload={};changed.documents[0].records[1].payload_state='object';writeFileSync(output,JSON.stringify(changed));
    assert.notEqual(spawnSync(python,['-O',join(repo,'scripts','verify_jlceda_native_static_v3.py'),'--report',output]).status,0);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
