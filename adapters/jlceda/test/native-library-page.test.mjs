import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectNativeLibraryBinding,inspectNativeLibraryPage} from '../build/native-library-binding.js';
import {SCALAR_CONTEXT} from '../build/native-scalar-attributes.js';
import {mkdtempSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const head=(docType,uuid)=>({outer:{type:'DOCHEAD'},payload:{docType,uuid,client:'test'}});
const row=(type,id,payload)=>({outer:{type,id,ticket:1},payload});
const attr=(id,parentId,key,value)=>row('ATTR',id,{parentId,key,value});
const encode=rows=>rows.map(r=>JSON.stringify(r.outer)+'||'+JSON.stringify(r.payload)+'|\n').join('');
const component=(id,device='dev')=>[row('COMPONENT',id,{partId:'part'}),attr(id+'d',id,'Device',device),
  attr(id+'s',id,'Symbol','sym'),attr(id+'m',id,'Manufacturer Part',null)];
const fixture=()=>[head('DEVICE','dev'),row('META','META',{attributes:{Symbol:'sym',Footprint:'fp','Manufacturer Part':'DEVICE-PART'}}),
  head('FOOTPRINT','fp'),row('PAD','pad',{num:'01'}),
  head('SYMBOL','sym'),row('META','META',{docType:2}),row('PART','part',{}),row('PIN','pin',{partId:'part'}),attr('num','pin','Pin Number','01'),
  head('SCH_PAGE','page'),...component('c1'),...component('c2','missing'),
  head('SCH_PAGE','other'),...component('c1')];

test('page batch exactly preserves all individual observations, identities, order and assumptions',()=>{
  const source=encode(fixture());
  for(const context of [undefined,SCALAR_CONTEXT]){
    const result=inspectNativeLibraryPage(source,'page',context);
    assert.deepEqual(result.bindings,['c1','c2'].map(id=>inspectNativeLibraryBinding(source,'page',id,context)));
    assert.deepEqual(result.counts,{components:2,matching_number_candidates:1,incomplete_number_comparisons:1,unresolved_page_attributes:0});
    assert.equal(result.bindings[1].device,null);assert.ok(result.bindings[1].number_comparison.shortages.includes('missing-device-document'));
    assert.equal(result.design_use,'not-authorized');assert.equal(result.module_boundary,'not-inferred');
    assert.equal(result.host_verification,'not-run');assert.equal(result.network_membership,'unknown');
    assert.equal(result.bindings.filter(b=>b.selection.page_uuid==='other').length,0);
  }
});

test('empty known page is a literal empty observation; missing or wrong type page is rejected',()=>{
  const rows=fixture();rows.push(head('SCH_PAGE','empty'));
  const r=inspectNativeLibraryPage(encode(rows),'empty');
  assert.deepEqual(r.bindings,[]);assert.equal(r.counts.components,0);assert.equal(r.design_use,'not-authorized');
  for(const id of ['missing','sym',''])assert.throws(()=>inspectNativeLibraryPage(encode(rows),id),/page/);
  assert.throws(()=>inspectNativeLibraryPage(encode(rows),'empty','verified'),/context assumption/);
});

test('unresolved attributes are retained on their page and prevent matching there only',()=>{
  const rows=fixture();rows.splice(rows.findIndex(r=>r.payload.uuid==='other'),0,attr('orphan','unknown-pin','NO_CONNECT','yes'));
  const source=encode(rows),r=inspectNativeLibraryPage(source,'page');
  assert.equal(r.unresolved_instance_attributes.length,1);assert.equal(r.counts.unresolved_page_attributes,1);
  assert.ok(r.bindings.every(b=>b.number_comparison.shortages.includes('unresolved-page-instance-attributes')));
  assert.equal(inspectNativeLibraryPage(source,'other').counts.unresolved_page_attributes,0);
});

test('malformed library META rejects the operation rather than dropping its component',()=>{
  const rows=fixture();rows.splice(2,0,row('META','duplicate',{attributes:{}}));
  assert.throws(()=>inspectNativeLibraryPage(encode(rows),'page'),/Duplicate library META/);
});

test('per-page component budget is enforced before producing partial bindings',()=>{
  const rows=fixture();rows.push(head('SCH_PAGE','large'));
  for(let i=0;i<513;i++)rows.push(...component('x'+i));
  assert.throws(()=>inspectNativeLibraryPage(encode(rows),'large'),/component budget/);
});

test('all included source locators still point to exact original bytes',()=>{
  const source=encode(fixture()),bytes=Buffer.from(source),result=inspectNativeLibraryPage(source,'page',SCALAR_CONTEXT);
  let count=0;
  function walk(value){
    if(!value||typeof value!=='object')return;
    if(Object.hasOwn(value,'byte_start')&&Object.hasOwn(value,'byte_end')&&Object.hasOwn(value,'quote')){
      assert.equal(bytes.subarray(value.byte_start,value.byte_end).toString('utf8'),value.quote);count++;
    }
    for(const child of Object.values(value))walk(child);
  }
  walk(result);assert.ok(count>10);
});

test('compiled CLI requires explicit mutually exclusive page selection and preserves input',{skip:process.platform!=='win32'},()=>{
  assert.match(tmpdir(),/^D:[\\/]/i);const dir=mkdtempSync(join(tmpdir(),'native-library-page-'));
  try{
    const input=join(dir,'source.epru'),source=encode(fixture());writeFileSync(input,source);
    const cli=fileURLToPath(new URL('../build/native-library-binding-cli.js',import.meta.url));
    const prefix=[cli,'--input',input,'--page-uuid','page'];
    const run=args=>spawnSync(process.execPath,[...prefix,...args],{encoding:'utf8'});
    const r=run(['--all-components','true','--scalar-context',SCALAR_CONTEXT]);
    assert.equal(r.status,0,r.stderr);assert.equal(JSON.parse(r.stdout).bindings.length,2);
    for(const args of [[],['--all-components','false'],['--all-components','true','--component-id','c1'],
      ['--all-components','true','--all-components','true'],['--all-components','true','--scalar-context','verified']]){
      const bad=run(args);assert.equal(bad.status,1);assert.equal(bad.stdout,'');
    }
    const legacy=run(['--component-id','c1']);assert.equal(legacy.status,0,legacy.stderr);
    assert.equal(JSON.parse(legacy.stdout).kind,'jlceda-native-library-binding');assert.equal(readFileSync(input,'utf8'),source);
  }finally{assert.ok(resolve(dir).startsWith(resolve(tmpdir())+'\\'));rmSync(dir,{recursive:true,force:true});}
});
