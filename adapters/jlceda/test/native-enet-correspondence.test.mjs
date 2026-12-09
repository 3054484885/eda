import test from 'node:test';
import assert from 'node:assert/strict';
import {compareNativeEnet} from '../build/native-enet-correspondence.js';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const row=(type,id,d)=>JSON.stringify({type,id,ticket:1})+'||'+JSON.stringify(d)+'|\n';
const head=(docType,uuid)=>JSON.stringify({type:'DOCHEAD'})+'||'+JSON.stringify({docType,uuid,client:'test'})+'|\n';
const attr=(id,parentId,key,value)=>row('ATTR',id,{parentId,key,value});
function native({duplicate=false,nc=true,number='1',designator='U1'}={}){
  return head('SYMBOL','s')+row('META','m',{docType:2})+row('PART','p',{})+row('PIN','pin',{partId:'p'})+
    attr('num','pin','Pin Number',number)+attr('name','pin','Pin Name','VIN')+
    head('SCH_PAGE','page')+row('COMPONENT','c',{partId:'p'})+attr('s','c','Symbol','s')+attr('d','c','Designator',designator)+
    (nc?attr('nc','c-pin','NO_CONNECT','yes'):'')+(duplicate?row('COMPONENT','other',{partId:'p'})+attr('os','other','Symbol','s')+attr('od','other','Designator',designator):'');
}
function enet({net='VIN',name='VIN',number='1',designator='U1'}={}){return JSON.stringify({version:'2.0.0',components:{unique:{props:{Designator:designator},pinInfoMap:{[number]:{number,name,net}}}},designRule:{},differentialPair:{},netClass:{},equalLengthNetGroup:{}});}
test('unique designators retain exact pins and flag NC/net disagreement without authenticating synchronization',()=>{
  const r=compareNativeEnet(native(),enet());
  assert.equal(r.summary.unique_component_candidates,1);assert.equal(r.summary.nc_net_conflicts,1);
  assert.equal(r.rows[0].pins[0].name_comparison,'equal');assert.match(r.rows[0].pins[0].native_pins[0].locator.quote,/PIN/);
  assert.match(r.rows[0].pins[0].enet_pins[0].source_pointer,/pinInfoMap/);
  assert.equal(r.project_synchronization,'unknown');assert.equal(r.design_use,'not-authorized');
});
test('duplicate designators do not form pin correspondences',()=>{
  const r=compareNativeEnet(native({duplicate:true}),enet());assert.equal(r.summary.ambiguous_designators,1);
  assert.equal(r.rows[0].pins.length,0);assert.equal(r.rows[0].native_components.length,2);
});

test('duplicate ENET designators and duplicate pin numbers retain ambiguity',()=>{
  const e=JSON.parse(enet());e.components.other=structuredClone(e.components.unique);
  const r=compareNativeEnet(native(),JSON.stringify(e));assert.equal(r.rows[0].state,'ambiguous-designator');assert.equal(r.rows[0].pins.length,0);
  const extra=row('PIN','second',{partId:'p'})+attr('second-num','second','Pin Number','1');
  const n=native().replace(head('SCH_PAGE','page'),extra+head('SCH_PAGE','page'));
  const p=compareNativeEnet(n,enet()).rows[0].pins[0];assert.equal(p.state,'ambiguous-number');assert.equal(p.native_pins.length,2);assert.equal(p.name_comparison,'unknown');assert.equal(p.nc_net_conflict,false);
});

test('frames, unknown types and unresolved symbols cannot form pin comparisons',()=>{
  for(const source of [native().replace('"docType":2','"docType":3'),native().replace('"docType":2','"docType":null'),native({nc:false}).replace('"value":"s"','"value":"missing"')]){
    const r=compareNativeEnet(source,enet());assert.equal(r.rows[0].state,'unique-designator-candidate');assert.equal(r.rows[0].pin_comparison_state,'withheld-native-symbol');assert.deepEqual(r.rows[0].pins,[]);
  }
});
test('empty ENET net is not intentional NC; absent native NC remains absent',()=>{
  const p=compareNativeEnet(native({nc:false}),enet({net:''})).rows[0].pins[0];
  assert.equal(p.enet_pins[0].intentional_nc,'unknown');assert.equal(p.nc_net_conflict,false);assert.deepEqual(p.instance_nc,[]);
});
test('exact pin numbers and names are not normalized or substituted',()=>{
  const r=compareNativeEnet(native(),enet({number:'01'}));assert.deepEqual(r.rows[0].pins.map(p=>p.state),['native-only','enet-only']);
  assert.equal(compareNativeEnet(native(),enet({name:'vin'})).rows[0].pins[0].name_comparison,'different');
  assert.equal(compareNativeEnet(native(),enet({name:''})).rows[0].pins[0].name_comparison,'unknown');
});
test('missing designators and native numbers remain evidence rather than invented matches',()=>{
  const r=compareNativeEnet(native({designator:''}),enet());assert.equal(r.summary.unique_component_candidates,0);
  assert.ok(r.rows.some(r=>r.state==='missing-designator'));
  const n=compareNativeEnet(native({number:null}),enet());assert.equal(n.rows[0].native_unidentified_pins.length,1);
});
test('rejects malformed or unsupported source instead of returning empty successful comparison',()=>{
  assert.throws(()=>compareNativeEnet(native(),'{}'),/not normalized/);
  assert.throws(()=>compareNativeEnet('bad',enet()),/Malformed/);
});

test('compiled CLI compares actual files, refuses overwrite and rejects non-D/invalid UTF8 inputs',async()=>{
  assert.match(tmpdir(),/^D:[\\/]/i);const dir=await mkdtemp(join(tmpdir(),'r82-'));
  try{
    const n=join(dir,'source.epru'),e=join(dir,'source.enet'),out=join(dir,'report.json');
    await writeFile(n,native());await writeFile(e,enet());
    const cli=fileURLToPath(new URL('../build/native-enet-correspondence-cli.js',import.meta.url));
    const run=(nativePath,output)=>spawnSync(process.execPath,[cli,'--native',nativePath,'--enet',e,'--output',output],{encoding:'utf8'});
    const good=run(n,out);assert.equal(good.status,0,good.stderr);const bytes=await readFile(out);
    assert.equal(JSON.parse(bytes).summary.unique_component_candidates,1);
    assert.equal(run(n,out).status,1);assert.deepEqual(await readFile(out),bytes);
    assert.equal(run('C:\\bad',join(dir,'bad.json')).status,1);
    await writeFile(n,Buffer.from([0xff]));assert.equal(run(n,join(dir,'invalid.json')).status,1);
    await assert.rejects(readFile(join(dir,'invalid.json')),/ENOENT/);
  }finally{await rm(dir,{recursive:true,force:true});}
});
