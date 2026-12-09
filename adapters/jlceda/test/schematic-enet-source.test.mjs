import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,writeFile,mkdtemp,readdir,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {resolveEnetSchematicSource} from '../build/schematic-enet-source.js';
import {composeSchematicModules,resolveSchematicProjectInput} from '../build/schematic-composition.js';
import {generateSchematicProject} from '../build/schematic-project.js';
import {readNativeSchematicPins} from '../build/schematic-readback.js';

const drawing=JSON.parse(await readFile(new URL('../../../examples/jlceda/schematic-source-v1.json',import.meta.url),'utf8'));
const composition=JSON.parse(await readFile(new URL('../../../examples/jlceda/schematic-composition-v1.json',import.meta.url),'utf8'));
const digest=text=>createHash('sha256').update(text,'utf8').digest('hex');
const pin=(number,name,net)=>({number,name,net,props:{'Pin Number':number}});
function raw(){return {version:'2.0.0',components:{
  'src/a~':{props:{Designator:'X1',Value:'development fixture A',MPN:'UNVERIFIED-A',Package:'UNKNOWN'},pinInfoMap:{'1':pin('1','A','RETURN'),'2':pin('2','B','MIDDLE')}},
  'src/b':{props:{Designator:'X2',Value:'development fixture B',MPN:'UNVERIFIED-B'},pinInfoMap:{'1':pin('1','A','MIDDLE'),'2':pin('2','B','RETURN')}}
},designRule:{},differentialPair:{},netClass:{},equalLengthNetGroup:{}};}
function withSource(p,source){p.source_text=typeof source==='string'?source:JSON.stringify(source);p.source_sha256=digest(p.source_text);return p;}
function fresh(){return withSource({schema_version:1,kind:'jlceda-enet-schematic-plan',drawing:structuredClone(drawing),components:[
  {source_component:'src/a~',target_component:'first',designator_property:'Designator',value_property:'Value'},
  {source_component:'src/b',target_component:'second',designator_property:'Designator',value_property:'Value'}
]},raw());}

test('export-bound drawing reaches native generation preserving exact original props and pin-net identity',()=>{
  const p=fresh(),before=JSON.stringify(p),r=resolveEnetSchematicSource(p);
  assert.equal(JSON.stringify(p),before);assert.deepEqual(r.plan,drawing);assert.equal(r.evidence.source_sha256,digest(p.source_text));
  assert.equal(r.evidence.components[0].source.source_pointer,'/components/src~1a~0');
  assert.equal(r.evidence.components[0].source.props.MPN,'UNVERIFIED-A');assert.equal(r.evidence.components[0].source.props.Package,'UNKNOWN');
  assert.equal(r.evidence.pin_electrical_types,'caller-declared-not-source-verified');
  assert.equal(r.evidence.source_authentication,'not-performed');assert.equal(r.evidence.engineering_verification,'not-run');
  const pins=readNativeSchematicPins(generateSchematicProject(p).files['sch/Schematic1/P1.esch2']);
  assert.deepEqual(pins.map(p=>[p.designator,p.number,p.name,p.net]).sort(),[
    ['X1','1','A','RETURN'],['X1','2','B','MIDDLE'],['X2','1','A','MIDDLE'],['X2','2','B','RETURN']]);
  r.evidence.components[0].source.props.MPN='mutated';r.plan.symbols[0].pins[0].name='mutated';
  assert.equal(JSON.stringify(p),before,'returned values must not alias caller input');
});

test('same source can be instantiated twice with explicit joins and original-to-final identities',()=>{
  const p=structuredClone(composition);p.modules[0].source=fresh();p.modules[1].source=fresh();
  const r=composeSchematicModules(p);assert.equal(r.plan.components.length,4);assert.equal(r.plan.nets.length,3);
  for(const b of r.bindings){assert.equal(b.source_evidence.source_sha256,fresh().source_sha256);assert.equal(b.source_evidence.components.length,2);}
  assert.equal(r.bindings[1].components[0].designator,'X3');
  assert.equal(r.bindings[1].source_evidence.components[0].source.props.Designator,'X1','source identity is not rewritten');
  assert.equal(readNativeSchematicPins(generateSchematicProject(p).files['sch/Schematic1/P1.esch2']).length,8);
});

test('explicit closed subset permits unrelated omitted components but refuses external peers',()=>{
  const p=fresh(),s=raw();s.components.unrelated={props:{},pinInfoMap:{'1':pin('1','Q','OTHER')}};
  withSource(p,s);assert.equal(resolveEnetSchematicSource(p).evidence.components.length,2);
  s.components.unrelated.pinInfoMap['1'].net='RETURN';withSource(p,s);
  assert.throws(()=>resolveEnetSchematicSource(p),/Boundary net/);
});

test('BOM and CRLF are hashed as source bytes without trimming',()=>{
  const p=withSource(fresh(),'\ufeff'+JSON.stringify(raw(),null,2).replace(/\n/g,'\r\n')+'\r\n');
  assert.equal(resolveEnetSchematicSource(p).evidence.source_sha256,digest(p.source_text));
  p.source_text=p.source_text.trim();assert.throws(()=>resolveEnetSchematicSource(p),/hash mismatch/);
});

for(const [name,edit,pattern] of [
  ['wrong source bytes hash',p=>p.source_sha256='0'.repeat(64),/hash mismatch/],
  ['unsupported source version',p=>withSource(p,{...raw(),version:'1.0.0'}),/not normalized/],
  ['duplicate source JSON key',p=>withSource(p,p.source_text.replace('"version":"2.0.0"','"version":"2.0.0","version":"2.0.0"')),/not normalized/],
  ['unbounded input bytes',p=>withSource(p,' '.repeat(1024*1024+1)),/1 MiB/],
  ['missing source binding',p=>p.components.pop(),/Every drawing/],
  ['duplicate source binding',p=>p.components[1].source_component='src/a~',/duplicate source/],
  ['duplicate target binding',p=>p.components[1].target_component='first',/duplicate source/],
  ['unknown source component',p=>p.components[0].source_component='absent',/Unknown/],
  ['unknown target component',p=>p.components[0].target_component='absent',/Unknown/],
  ['extra invented binding state',p=>p.components[0].validated=true,/exact fields/],
  ['missing property selector',p=>p.components[0].value_property='Absent',/value property mismatch/],
  ['source value substitution',p=>p.drawing.components[0].value='another part',/value property mismatch/],
  ['source designator substitution',p=>p.drawing.components[0].designator='Z1',/designator property mismatch/],
  ['changed pin label',p=>p.drawing.symbols[0].pins[0].name='C',/number\/name mismatch/],
  ['trimmed net identity',p=>{const s=raw();s.components['src/a~'].pinInfoMap['1'].net=' RETURN ';withSource(p,s);},/net inventory mismatch/],
  ['rewired valid geometry',p=>{const s=raw();for(const c of Object.values(s.components))for(const pin of Object.values(c.pinInfoMap))pin.net=pin.net==='RETURN'?'MIDDLE':'RETURN';withSource(p,s);},/exact net membership/],
  ['dropped source pin',p=>{const s=raw();delete s.components['src/a~'].pinInfoMap['1'];withSource(p,s);},/pin inventory mismatch/],
  ['extra exposed pad',p=>{const s=raw();s.components['src/a~'].pinInfoMap['EP']=pin('EP','GND','RETURN');withSource(p,s);},/pin inventory mismatch/],
  ['unconnected pin reinterpreted as net',p=>{const s=raw();s.components['src/a~'].pinInfoMap['1'].net='';withSource(p,s);},/unknown is not NC/],
  ['01 aliased to 1',p=>{const s=raw();s.components['src/a~'].pinInfoMap['01']=pin('01','A','RETURN');delete s.components['src/a~'].pinInfoMap['1'];withSource(p,s);},/number\/name mismatch/],
])test(`source binding refuses ${name}`,()=>{const p=fresh();edit(p);assert.throws(()=>resolveEnetSchematicSource(p),pattern);});

test('CLI publishes evidence with native output and refuses source mismatch before directory reservation',async()=>{
  assert.match(tmpdir(),/^D:[\\/]/i);const dir=await mkdtemp(join(tmpdir(),'r72-enet-source-'));
  try{
    const input=join(dir,'input.json'),cli=fileURLToPath(new URL('../build/schematic-project-cli.js',import.meta.url));
    const run=out=>spawnSync(process.execPath,[cli,'--input',input,'--output-dir',out],{encoding:'utf8'});
    await writeFile(input,JSON.stringify(fresh()));const good=run(join(dir,'GeneratedSchematic'));
    assert.equal(good.status,0,good.stderr);const report=JSON.parse(good.stdout);
    assert.equal(report.enet_source.source_sha256,fresh().source_sha256);assert.equal(report.native_pin_net_comparison.pins,4);
    assert.equal(report.host_verification,'not-run');assert.equal(resolveSchematicProjectInput(fresh()).composition,null);
    const bad=fresh();bad.source_sha256='f'.repeat(64);await writeFile(input,JSON.stringify(bad));
    const parent=join(dir,'reject');await mkdir(parent);const rejected=run(join(parent,'GeneratedSchematic'));
    assert.equal(rejected.status,1);assert.match(rejected.stderr,/hash mismatch/);assert.deepEqual(await readdir(parent),[]);
  }finally{await rm(dir,{recursive:true,force:true});}
});
