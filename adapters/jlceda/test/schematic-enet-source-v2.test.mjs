import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,writeFile,readFile,rm,mkdir,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {resolveSchematicSourceInput} from '../build/schematic-enet-source.js';
import {generateSchematicProject} from '../build/schematic-project.js';
import {compareNativeSchematicToPlan} from '../build/schematic-readback.js';

const sha=s=>createHash('sha256').update(s,'utf8').digest('hex');
const row=(type,id,data)=>JSON.stringify({type,id,ticket:1})+'||'+JSON.stringify(data)+'|\n';
const head=(docType,uuid)=>JSON.stringify({type:'DOCHEAD'})+'||'+JSON.stringify({docType,uuid,client:'test'})+'|\n';
const attr=(id,parentId,key,value)=>row('ATTR',id,{parentId,key,value});
function native(){
  return head('SYMBOL','s')+row('META','m',{docType:2})+row('PART','p',{})+
    ['VIN','GND'].map((name,i)=>row('PIN','pin'+i,{partId:'p'})+attr('n'+i,'pin'+i,'Pin Number',String(i+1))+attr('name'+i,'pin'+i,'Pin Name',name)+attr('t'+i,'pin'+i,'Pin Type','Power')).join('')+
    head('SCH_PAGE','page')+row('COMPONENT','c',{partId:'p'})+attr('s','c','Symbol','s')+attr('d','c','Designator','U1')+attr('u','c','Unique ID','core')+attr('name','c','Name',null);
}
function fresh(){
  const source={version:'2.0.0',components:{core:{props:{'Unique ID':'core',Designator:'U1',Name:'PART',Symbol:'s'},pinInfoMap:{'1':{number:'1',name:'VIN',net:'V'},'2':{number:'2',name:'GND',net:'G'}}},peer:{props:{Designator:'J1'},pinInfoMap:{'1':{number:'1',name:'V',net:'V'},'2':{number:'2',name:'G',net:'G'}}}},designRule:{},differentialPair:{},netClass:{},equalLengthNetGroup:{}};
  const pin=(number,name,x,y,type)=>({number,name,x,y,rotation:0,length:5,electrical_type:type});
  const drawing={schema_version:1,kind:'jlceda-schematic-source-plan',namespace:'v2-test',title:'Explicit source and boundary',unit:'0.01inch',y_axis:'up',
    symbols:[{id:'source',title:'PART',body:[[-5,-15],[5,15]],pins:[pin('1','VIN',-10,10,'Power'),pin('2','GND',-10,-10,'Power')]},{id:'port',title:'Boundary',body:[[-5,0],[0,0]],pins:[pin('1','PORT',0,0,'Terminator')]}],
    components:[{id:'core',symbol:'source',designator:'U1',value:'PART',x:0,y:0,rotation:0},...['V','G'].map((n,i)=>({id:n,symbol:'port',designator:'PORT'+i,value:n,x:-50,y:i===0?10:-10,rotation:0}))],
    nets:['V','G'].map((name,i)=>({name,pins:[{component:'core',pin:String(i+1)},{component:name,pin:'1'}],paths:[[[-50,i===0?10:-10],[-10,i===0?10:-10]]]}))};
  const source_text=JSON.stringify(source),native_source_text=native();
  return {schema_version:2,kind:'jlceda-native-enet-schematic-plan',native_source_text,native_source_sha256:sha(native_source_text),
    enet:{schema_version:2,kind:'jlceda-enet-schematic-plan',source_text,source_sha256:sha(source_text),drawing,components:[{source_component:'core',target_component:'core',designator_property:'Designator',value_property:'Name'}]},
    components:[{page_uuid:'page',native_component:'c',target_component:'core'}],boundary_ports:['V','G'].map((net,i)=>({net,target_component:net,target_pin:'1',external_peers:[{component_id:'peer',pin_id:String(i+1)}]}))};
}
function changeEnet(p,change){const e=JSON.parse(p.enet.source_text);change(e);p.enet.source_text=JSON.stringify(e);p.enet.source_sha256=sha(p.enet.source_text);}
function changeNative(p,change){p.native_source_text=change(p.native_source_text);p.native_source_sha256=sha(p.native_source_text);}

test('v2 source and complete boundary peers enter existing project generator and disk-source comparison',()=>{
  const p=fresh(),{plan,evidence}=resolveSchematicSourceInput(p),out=generateSchematicProject(plan);
  assert.equal(evidence.profile_id,'easyeda-enet-2.0.0-observed-v2');assert.equal(evidence.boundary_ports.length,2);
  assert.equal(evidence.components[0].source.pins[0].props,null);assert.equal(evidence.native_schematic.components[0].source.attributes.find(a=>a.key==='Name').value,null);
  assert.equal(evidence.native_schematic.cross_source_project_identity,'not-authenticated');
  const result=compareNativeSchematicToPlan(out.files['sch/Schematic1/P1.esch2'],plan);assert.equal(result.state,'matching-candidate');
});

test('absent ENET labels stay unreported while source drawing labels are bound to native evidence',()=>{
  const p=fresh();changeEnet(p,e=>e.components.core.pinInfoMap['1'].name='');
  const r=resolveSchematicSourceInput(p);assert.equal(r.evidence.pin_name_evidence[0].enet_state,'unreported');assert.equal(r.evidence.components[0].source.pins[0].name,'');assert.equal(r.plan.symbols[0].pins[0].name,'VIN');
});

const failures=[
  ['missing boundary',p=>p.boundary_ports.pop()],
  ['omitted peer',p=>p.boundary_ports[0].external_peers=[]],
  ['invented peer',p=>p.boundary_ports[0].external_peers.push({component_id:'other',pin_id:'1'})],
  ['duplicate peer',p=>p.boundary_ports[0].external_peers.push({...p.boundary_ports[0].external_peers[0]})],
  ['reused port',p=>p.boundary_ports[1].target_component='V'],
  ['native wrong unique identity',p=>changeNative(p,n=>n.replace('"value":"core"','"value":"other"'))],
  ['wrong symbol identity',p=>changeEnet(p,e=>e.components.core.props.Symbol='wrong')],
  ['wrong native label',p=>changeNative(p,n=>n.replace('"value":"VIN"','"value":"VOUT"'))],
  ['native NC declaration',p=>changeNative(p,n=>n+attr('nc','c-pin0','NO_CONNECT','yes'))],
  ['native pin override',p=>changeNative(p,n=>n+attr('over','c-pin0','Pin Name','VIN'))],
  ['unresolved native instance attribute',p=>changeNative(p,n=>n+attr('unknown','missing-parent','NO_CONNECT','yes'))],
  ['empty ENET net',p=>changeEnet(p,e=>e.components.core.pinInfoMap['1'].net='')],
  ['mixed ENET version',p=>p.enet.schema_version=1],
  ['source byte hash',p=>p.native_source_sha256='0'.repeat(64)]
];
for(const [name,change] of failures)test('v2 rejects '+name+' before emission',()=>{const p=fresh();change(p);assert.throws(()=>resolveSchematicSourceInput(p));});

test('compiled v2 project CLI emits three files for large actual-shape input and rejects overflow, overwrite and missing peers',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'source-v2-'));
  try{
    const cli=fileURLToPath(new URL('../build/schematic-project-cli.js',import.meta.url)),input=join(dir,'plan.json');
    const p=fresh();changeEnet(p,e=>e.designRule.padding='x'.repeat(1024*1024));await writeFile(input,JSON.stringify(p));
    const out=join(dir,'GeneratedSchematic'),run=(output)=>spawnSync(process.execPath,[cli,'--input',input,'--output-dir',output],{encoding:'utf8',maxBuffer:8*1024*1024});
    const good=run(out);assert.equal(good.status,0,good.stderr);assert.equal(JSON.parse(good.stdout).host_verification,'not-run');
    const original=await readFile(join(out,'GeneratedSchematic.eprj3'));assert.equal(run(out).status,1);assert.deepEqual(await readFile(join(out,'GeneratedSchematic.eprj3')),original);
    const bad=join(dir,'bad');await mkdir(bad);p.boundary_ports=[];await writeFile(input,JSON.stringify(p));assert.equal(run(join(bad,'GeneratedSchematic')).status,1);assert.deepEqual(await readdir(bad),[]);
    await writeFile(input,' '.repeat(16*1024*1024+1));const oversized=run(join(bad,'GeneratedSchematic'));assert.equal(oversized.status,1);assert.match(oversized.stderr,/16 MiB/);assert.deepEqual(await readdir(bad),[]);
  }finally{await rm(dir,{recursive:true,force:true});}
});
