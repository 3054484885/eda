import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectNativeLibraryBinding} from '../build/native-library-binding.js';
import {SCALAR_CONTEXT} from '../build/native-scalar-attributes.js';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const head=(docType,uuid)=>({outer:{type:'DOCHEAD'},payload:{docType,uuid,client:'test'}});
const row=(type,id,payload)=>({outer:{type,id,ticket:1},payload});
const attr=(id,parentId,key,value)=>row('ATTR',id,{parentId,key,value});
const fixture=()=>[head('DEVICE','dev'),row('META','META',{attributes:{Symbol:'sym',Footprint:'fp','Manufacturer Part':'DEVICE-PART'}}),
  head('FOOTPRINT','fp'),row('PAD','pad',{num:'1'}),head('SYMBOL','sym'),row('META','META',{docType:2}),
  row('PART','part',{}),row('PIN','pin',{partId:'part'}),attr('num','pin','Pin Number','1'),
  row('ATTR','default',{parentId:'',partId:'part',key:'Manufacturer Part',value:'SYMBOL-PART'}),
  head('SCH_PAGE','page'),row('COMPONENT','c',{partId:'part'}),attr('dev','c','Device','dev'),attr('sym','c','Symbol','sym'),
  attr('mpn','c','Manufacturer Part',null)];
const encode=rows=>rows.map(r=>JSON.stringify(r.outer)+'||'+JSON.stringify(r.payload)+'|\n').join('');
const inspect=(rows,context=SCALAR_CONTEXT)=>inspectNativeLibraryBinding(encode(rows),'page','c',context);
const mpn=r=>r.scalar_prediction.fields.find(f=>f.key==='Manufacturer Part');

test('opt in preserves legacy observation and never upgrades inheritance or design authorization',()=>{
  const source=encode(fixture()),legacy=inspectNativeLibraryBinding(source,'page','c'),r=inspect(fixture());
  assert.equal(Object.hasOwn(legacy,'scalar_prediction'),false);
  const {scalar_prediction,...other}=r;assert.deepEqual(other,legacy);
  assert.equal(scalar_prediction.context_verification,'not-established');assert.equal(scalar_prediction.design_use,'not-authorized');
  assert.equal(r.inheritance,'not-resolved');assert.equal(r.design_use,'not-authorized');
  for(const context of [null,'live','flat',{},true])assert.throws(()=>inspect(fixture(),context),/context assumption/);
});
test('null falls through to device; explicit empty and exact identity string shadow defaults',()=>{
  for(const value of [null,'','01',' Device override ']){
    const rows=fixture();rows.find(r=>r.outer.id==='mpn').payload.value=value;const f=mpn(inspect(rows));
    assert.equal(f.state,'predicted-candidate');assert.equal(f.predicted_value,value===null?'DEVICE-PART':value);
    assert.equal(f.selected_layer,value===null?'device':'instance');assert.equal(f.layers.instance.value,value);
  }
});
test('absent ATTR, absent device key and null device key retain distinct evidence and fallback',()=>{
  const rows=fixture().filter(r=>r.outer.id!=='mpn');let f=mpn(inspect(rows));
  assert.equal(f.layers.instance.state,'absent');assert.equal(f.selected_layer,'device');
  const d=rows.find(r=>r.payload.attributes).payload.attributes;
  d['Manufacturer Part']=null;f=mpn(inspect(rows));assert.equal(f.layers.device.state,'null');assert.equal(f.predicted_value,'SYMBOL-PART');
  delete d['Manufacturer Part'];f=mpn(inspect(rows));assert.equal(f.layers.device.state,'absent');assert.equal(f.selected_layer,'symbol');
  d['Manufacturer Part']='';f=mpn(inspect(rows));assert.equal(f.predicted_value,'');assert.equal(f.selected_layer,'device');
});
test('absence on all layers is unknown rather than empty successful extraction',()=>{
  const rows=fixture().filter(r=>r.outer.id!=='default'),d=rows.find(r=>r.payload.attributes).payload.attributes;
  delete d['Manufacturer Part'];const f=mpn(inspect(rows));
  assert.equal(f.state,'incomplete');assert.equal(f.predicted_value,null);assert.ok(f.shortages.includes('no-declared-scalar-value'));
});
test('missing value and structured or numeric data cannot become strings or hidden defaults',()=>{
  for(const value of [undefined,0,false,{},[],['x']]){
    const rows=fixture(),a=rows.find(r=>r.outer.id==='mpn');a.payload.value=value;if(value===undefined)delete a.payload.value;
    const f=mpn(inspect(rows));assert.equal(f.state,'incomplete');assert.equal(f.predicted_value,null);
    assert.ok(f.shortages.some(s=>s.startsWith('instance-')));
  }
  const rows=fixture();rows.find(r=>r.payload.attributes).payload.attributes['Manufacturer Part']={uuid:'not-a-scalar'};
  assert.equal(mpn(inspect(rows)).state,'incomplete');
});
test('missing device cache source cannot be replaced by symbol fallback, even with explicit override',()=>{
  const rows=fixture();rows.find(r=>r.outer.type==='ATTR'&&r.payload.key==='Device').payload.value='unavailable';
  rows.find(r=>r.outer.id==='mpn').payload.value='override';const f=mpn(inspect(rows));
  assert.equal(f.state,'incomplete');assert.ok(f.shortages.includes('device-cache-from-source-unavailable'));
});
test('symbol mismatch, non electrical symbol, other PART defaults and malformed defaults remain unqualified',()=>{
  for(const mutate of [r=>{r.find(x=>x.payload.attributes).payload.attributes.Symbol='other';},
    r=>{r.find(x=>x.payload.docType===2).payload.docType=1;},
    r=>{delete r.find(x=>x.outer.id==='default').payload.value;}]){
    const rows=fixture();mutate(rows);assert.equal(mpn(inspect(rows)).state,'incomplete');
  }
  const rows=fixture();rows.splice(9,0,row('PART','other',{}));rows.find(r=>r.outer.id==='default').payload.partId='other';
  rows.find(r=>r.payload.attributes).payload.attributes['Manufacturer Part']=null;
  assert.equal(mpn(inspect(rows)).state,'incomplete');
});
test('only four literal scalar keys are predicted, and each present layer has a byte-exact source locator',()=>{
  const rows=fixture();rows.push(attr('name','c','Name','formula'),attr('bom','c','Add into BOM','yes'));
  const r=inspect(rows),bytes=Buffer.from(encode(rows));
  assert.deepEqual(r.scalar_prediction.fields.map(f=>f.key),['Manufacturer Part','Manufacturer','Supplier Part','Supplier']);
  for(const f of r.scalar_prediction.fields)for(const l of Object.values(f.layers)){
    if(l.locator)assert.equal(bytes.subarray(l.locator.byte_start,l.locator.byte_end).toString(),l.locator.quote);
  }
  assert.ok(r.scalar_prediction.unsupported.includes('BOM and PCB eligibility'));
});
test('compiled CLI exposes only explicitly requested prediction and rejects unsupported context',{skip:process.platform!=='win32'},()=>{
  assert.match(tmpdir(),/^D:[\\/]/i);const dir=mkdtempSync(join(tmpdir(),'native-scalar-'));
  try{
    const input=join(dir,'source.epru');writeFileSync(input,encode(fixture()));
    const cli=fileURLToPath(new URL('../build/native-library-binding-cli.js',import.meta.url));
    const args=[cli,'--input',input,'--page-uuid','page','--component-id','c','--scalar-context',SCALAR_CONTEXT];
    const good=spawnSync(process.execPath,args,{encoding:'utf8'});assert.equal(good.status,0,good.stderr);
    assert.equal(mpn(JSON.parse(good.stdout)).predicted_value,'DEVICE-PART');
    args[args.length-1]='runtime-verified';const bad=spawnSync(process.execPath,args,{encoding:'utf8'});
    assert.equal(bad.status,1);assert.equal(bad.stdout,'');assert.match(bad.stderr,/context assumption/);
  }finally{assert.ok(resolve(dir).startsWith(resolve(tmpdir())+'\\'));rmSync(dir,{recursive:true,force:true});}
});
