import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectNativeLibraryBinding} from '../build/native-library-binding.js';
import {mkdtempSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const head=(docType,uuid)=>({outer:{type:'DOCHEAD'},payload:{docType,uuid,client:'test'}});
const row=(type,id,payload)=>({outer:{type,id,ticket:1},payload});
const attr=(id,parentId,key,value)=>row('ATTR',id,{parentId,key,value});
const fixture=()=>[
  head('DEVICE','dev'),row('META','META',{attributes:{Symbol:'sym',Footprint:'fp','Manufacturer Part':'EXACT-PART'}}),
  head('FOOTPRINT','fp'),row('META','META',{title:'package'}),row('PAD','pad1',{num:'01',centerX:0,centerY:0}),row('PAD','pad2',{num:'2'}),
  head('SYMBOL','sym'),row('META','META',{docType:2}),row('PART','part',{}),row('PIN','pin1',{partId:'part'}),attr('n1','pin1','Pin Number','01'),
  row('PIN','pin2',{partId:'part'}),attr('n2','pin2','Pin Number','2'),
  head('SCH_PAGE','page'),row('COMPONENT','c',{partId:'part'}),attr('dev','c','Device','dev'),attr('sym','c','Symbol','sym'),attr('mpn','c','Manufacturer Part',null)];
const encode=rows=>rows.map(r=>JSON.stringify(r.outer)+'||'+JSON.stringify(r.payload)+'|\n').join('');
const inspect=rows=>inspectNativeLibraryBinding(encode(rows),'page','c');

test('preserves instance null separately from device defaults and reports exact number candidates',()=>{
  const r=inspect(fixture());
  assert.equal(r.component.attributes.find(a=>a.key==='Manufacturer Part').value,null);
  assert.equal(r.device_declarations['Manufacturer Part'],'EXACT-PART');
  assert.equal(r.number_comparison.state,'matching-number-candidate');
  assert.deepEqual(r.number_comparison.pairs.map(p=>[p.number,p.pin_id,p.pad_id]),[['01','pin1','pad1'],['2','pin2','pad2']]);
  assert.equal(r.physical_pin_correspondence,'not-proven');assert.equal(r.inheritance,'not-resolved');assert.equal(r.design_use,'not-authorized');
  const source=encode(fixture());for(const pair of r.number_comparison.pairs){
    for(const loc of [pair.pin_locator,pair.pin_number_locator,pair.pad_locator])assert.equal(Buffer.from(source).subarray(loc.byte_start,loc.byte_end).toString(),loc.quote);
    assert.ok(pair.pin_number_locator.quote.includes('Pin Number'));
  }
});
test('missing DEVICE reference does not fall back to package title or another device',()=>{
  const r=inspect(fixture().filter(r=>r.outer.id!=='dev'||r.outer.type!=='ATTR'));
  assert.equal(r.device,null);assert.equal(r.footprint,null);assert.ok(r.number_comparison.shortages.includes('missing-device-reference'));
});
test('wrong document type is retained as missing qualification, never used as footprint',()=>{
  const rows=fixture();rows.find(r=>r.payload.uuid==='fp').payload.docType='DEVICE';
  const r=inspect(rows);assert.equal(r.footprint,null);assert.ok(r.number_comparison.shortages.includes('wrong-footprint-document-type'));
});
test('non electrical and missing symbol classification cannot receive matching state',()=>{
  for(const kind of [1,null,undefined,'2']){
    const rows=fixture(),meta=rows.find(r=>r.outer.type==='META'&&r.payload.docType===2);meta.payload.docType=kind;
    const r=inspect(rows);assert.equal(r.number_comparison.state,'incomplete');assert.ok(r.number_comparison.shortages.includes('unsupported-symbol-document-kind'));
  }
});
test('exact identity distinguishes 01 from 1 and does not fabricate pair',()=>{
  const rows=fixture();rows.find(r=>r.outer.id==='pad1').payload.num='1';const r=inspect(rows);
  assert.deepEqual(r.number_comparison.pin_only,['01']);assert.deepEqual(r.number_comparison.pad_only,['1']);assert.equal(r.number_comparison.pairs.length,1);
});
test('duplicate pin numbers and unnumbered mechanical pads remain incomplete',()=>{
  const duplicated=fixture();duplicated.find(r=>r.outer.id==='n2').payload.value='01';
  const r=inspect(duplicated);assert.ok(r.number_comparison.shortages.includes('duplicate-pin-number'));assert.equal(r.number_comparison.pairs.length,0);
  const mechanical=fixture();mechanical.splice(6,0,row('PAD','mechanical',{num:''}));
  const m=inspect(mechanical);assert.equal(m.footprint.pads.length,3);assert.ok(m.number_comparison.shortages.includes('unknown-pad-number'));
});
test('duplicate, missing, null, numeric and empty pad numbers are never unique matches',()=>{
  for(const value of ['2',null,1,'',undefined]){
    const rows=fixture(),pad=rows.find(r=>r.outer.id==='pad1');pad.payload.num=value;if(value===undefined)delete pad.payload.num;
    const r=inspect(rows);assert.equal(r.number_comparison.state,'incomplete');assert.ok(r.number_comparison.shortages.length);assert.ok(!r.number_comparison.pairs.some(p=>p.pad_id==='pad1'));
  }
});
test('instance symbol conflict and explicit footprint null prevent matching state',()=>{
  for(const change of [rows=>rows.find(r=>r.outer.type==='META'&&r.payload.attributes).payload.attributes.Symbol='other',rows=>rows.push(attr('fp','c','Footprint',null))]){
    const rows=fixture();change(rows);assert.equal(inspect(rows).number_comparison.state,'incomplete');
  }
});
test('pin overrides are retained without becoming effective pin numbers',()=>{
  const rows=fixture();rows.push(attr('override','c-pin1','Pin Number','99'));const r=inspect(rows);
  assert.ok(r.number_comparison.shortages.includes('unresolved-effective-pin-attributes'));
  assert.equal(r.component.pins[0].number.value,'01');assert.equal(r.component.instance_pin_attributes[0].value,'99');
});
test('unknown page attributes and absent selection cannot claim complete coverage',()=>{
  const rows=fixture();rows.push(attr('unknown','other-pin','NO_CONNECT','yes'));
  assert.ok(inspect(rows).number_comparison.shortages.includes('unresolved-page-instance-attributes'));
  assert.throws(()=>inspectNativeLibraryBinding(encode(rows),'missing','c'),/not found/);
});
test('duplicate device META fails before emitting an observation',()=>{
  const rows=fixture();rows.splice(2,0,row('META','second-meta',{attributes:{}}));assert.throws(()=>inspect(rows),/Duplicate library META/);
});
test('compiled CLI returns exact observation and rejects invalid source, identities and C paths',{skip:process.platform!=='win32'},()=>{
  assert.match(tmpdir(),/^D:[\\/]/i);const dir=mkdtempSync(join(tmpdir(),'native-library-'));
  const cli=fileURLToPath(new URL('../build/native-library-binding-cli.js',import.meta.url));
  try{
    const input=join(dir,'source.epru'),source=encode(fixture());writeFileSync(input,source);
    const args=['--input',input,'--page-uuid','page','--component-id','c'];
    const run=a=>spawnSync(process.execPath,[cli,...a],{encoding:'utf8'});
    const good=run(args);assert.equal(good.status,0,good.stderr);assert.deepEqual(JSON.parse(good.stdout),inspect(fixture()));assert.equal(readFileSync(input,'utf8'),source);
    for(const a of [args.concat(['--component-id','c']),['--input','C:/source.epru','--page-uuid','page','--component-id','c'],args.slice(0,-1).concat(['missing'])]){
      const bad=run(a);assert.equal(bad.status,1);assert.equal(bad.stdout,'');
    }
    for(const bytes of [Buffer.from([0xff]),Buffer.alloc(4*1024*1024+1)]){writeFileSync(input,bytes);const bad=run(args);assert.equal(bad.status,1);assert.equal(bad.stdout,'');}
  }finally{assert.ok(resolve(dir).startsWith(resolve(tmpdir())+'\\'));rmSync(dir,{recursive:true,force:true});}
});
