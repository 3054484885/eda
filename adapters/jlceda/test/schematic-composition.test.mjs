import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdtemp,writeFile,readdir,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {composeSchematicModules,resolveSchematicProjectInput} from '../build/schematic-composition.js';
import {generateSchematicProject} from '../build/schematic-project.js';
import {compareNativeSchematicToPlan,readNativeSchematicPins} from '../build/schematic-readback.js';

const example=JSON.parse(await readFile(new URL('../../../examples/jlceda/schematic-composition-v1.json',import.meta.url),'utf8'));
const fresh=()=>structuredClone(example);
const page=result=>result.files['sch/Schematic1/P1.esch2'];

test('composition preserves local independent strokes and offsets after module translation',()=>{
  const p=fresh(),source=p.modules[1].source;
  source.symbols[0].additional_paths=[[[0,-8],[0,8]]];
  source.components[0].annotations={designator:[30,15],value:[30,-15]};
  const before=structuredClone(p),result=composeSchematicModules(p),c=result.plan.components[2];
  assert.deepEqual(result.plan.symbols[1].additional_paths,source.symbols[0].additional_paths);
  assert.deepEqual(c.annotations,source.components[0].annotations);
  const rows=page(generateSchematicProject(p)).trimEnd().split('\n').map(s=>{const [outer,data]=s.split('||');return {outer:JSON.parse(outer),data:JSON.parse(data.slice(0,-1))};});
  const attr=rows.find(r=>r.data.key==='Designator'&&r.data.value===c.designator);
  assert.deepEqual([attr.data.x,attr.data.y],[c.x+30,c.y+15]);
  assert.deepEqual(p,before);
});

test('two reusable modules produce one merged native network with eight independently read pins',()=>{
  const input=fresh(),before=JSON.stringify(input),result=composeSchematicModules(input);
  assert.equal(JSON.stringify(input),before,'must not mutate templates');
  assert.deepEqual(result,composeSchematicModules(input));
  assert.equal(result.state,'candidate');assert.equal(result.host_verification,'not-run');
  assert.equal(result.plan.components.length,4);assert.equal(result.plan.symbols.length,2);assert.equal(result.plan.nets.length,3);
  const bus=result.plan.nets.find(n=>n.name==='SHARED_MIDDLE');assert.equal(bus.pins.length,4);
  assert.equal(bus.paths.length,3);assert.equal(result.plan.symbols[1].pins[0].x,-20,'symbol coordinates remain local');
  assert.equal(result.plan.components[2].x,500,'only component pose translated');
  const project=generateSchematicProject(input),pins=readNativeSchematicPins(page(project));
  assert.equal(Object.keys(project.files).length,3);
  assert.deepEqual(compareNativeSchematicToPlan(page(project),result.plan),{state:'matching-candidate',pins:8,host_verification:'not-run',electrical_verification:'not-run'});
  assert.equal(pins.filter(p=>p.net==='SHARED_MIDDLE').length,4);
  assert.equal(pins.find(p=>p.designator==='X3'&&p.number==='2').x,520);
  assert.equal(result.bindings[1].nets.find(n=>n.source_name==='MIDDLE').target_name,'SHARED_MIDDLE');
});

test('same local names are isolated until explicitly joined, and original source input remains supported',()=>{
  const p=fresh();p.joins=[];const r=composeSchematicModules(p);
  assert.equal(r.plan.nets.length,4);assert.equal(new Set(r.plan.nets.map(n=>n.name)).size,4);
  const source=p.modules[0].source;assert.equal(resolveSchematicProjectInput(source).composition,null);
  assert.deepEqual(resolveSchematicProjectInput(source).plan,source);
});

test('tuple identities distinguish delimiter-containing module IDs',()=>{
  const p=fresh();p.modules[0].instance_id='left/a';p.modules[1].instance_id='left';p.joins=[];
  p.modules[1].source.components[0].id='a/first';
  for(const n of p.modules[1].source.nets)for(const pin of n.pins)if(pin.component==='first')pin.component='a/first';
  p.modules[1].designators[0].component='a/first';
  const r=composeSchematicModules(p);assert.equal(new Set(r.plan.components.map(c=>c.id)).size,4);
});

for(const [name,edit,pattern] of [
  ['duplicate instance',p=>p.modules[1].instance_id='left',/Duplicate module/],
  ['missing designator',p=>p.modules[0].designators.pop(),/Every module component/],
  ['duplicate designator binding',p=>p.modules[0].designators[1].component='first',/Duplicate\/unknown/],
  ['unknown designator component',p=>p.modules[0].designators[0].component='missing',/Duplicate\/unknown/],
  ['global designator collision',p=>p.modules[1].designators[0].designator='X1',/Duplicate designator/],
  ['unknown join member',p=>p.joins[0].members[0].net='missing',/Unknown module net/],
  ['same instance joined twice',p=>p.joins[0].members[1].instance='left',/distinct instance/],
  ['local net joined twice',p=>p.joins.push({...structuredClone(p.joins[0]),name:'OTHER'}),/joined more than once/],
  ['duplicate join name',p=>p.joins.push(structuredClone(p.joins[0])),/Duplicate join name/],
  ['missing connecting path',p=>p.joins[0].paths=[],/array budget/],
  ['disconnected path',p=>p.joins[0].paths[0][0][1]=101,/Disconnected paths/],
  ['cross-network short',p=>p.joins[0].paths=[[[150,100],[550,100]]],/membership disagree|intersection/],
  ['overlapping instances',p=>p.modules[1].translation=[0,0],/Duplicate instance pin/],
  ['translation outside bounds',p=>p.modules[1].translation=[1000001,0],/Bounded integer/],
  ['translated coordinate overflow',p=>p.modules[1].translation=[1000000,0],/bounded safe integers/],
  ['malformed template',p=>p.modules[0].source.nets.pop(),/Every pin/],
  ['unsupported rotation field',p=>p.modules[0].rotation=90,/exact fields/],
  ['implicit global net name collision',p=>p.joins[0].name='["right","RETURN"]',/Duplicate net name/],
  ['zero modules',p=>p.modules=[],/array budget/],
])test(`composition refuses ${name}`,()=>{const p=fresh();edit(p);assert.throws(()=>composeSchematicModules(p),pattern);});

test('native comparison detects a changed cross-module connector after generation',()=>{
  const result=composeSchematicModules(fresh()),source=page(generateSchematicProject(result.plan));
  const changed=source.replace('"startX":150,"startY":200,"endX":550','"startX":151,"startY":200,"endX":550');
  assert.notEqual(changed,source);assert.throws(()=>compareNativeSchematicToPlan(changed,result.plan),/Disconnected|disconnected|mismatch/);
});

test('aggregate symbol budget cannot be bypassed by separate valid module templates',()=>{
  const p=fresh();p.joins=[];p.modules=[];
  // Source validator allows 64 symbols per module; the final assembly must still cap their sum.
  const base=example.modules[0];
  for(let i=0;i<16;i++){
    const m=structuredClone(base);m.instance_id=`m${i}`;m.translation=[0,i*300];
    // 16*2 components fits; symbols budget is tested with otherwise valid, unused-symbol-free modules.
    p.modules.push(m);
  }
  const source=p.modules[0].source;
  for(let i=0;i<33;i++){
    const symbol=structuredClone(source.symbols[0]);symbol.id=`s${i}`;source.symbols.push(symbol);
    const component=structuredClone(source.components[0]);component.id=`c${i}`;component.symbol=symbol.id;component.designator=`Z${i}`;component.x=1000+i*100;
    source.components.push(component);p.modules[0].designators.push({component:component.id,designator:component.designator});
    source.nets.push({name:`n${i}`,pins:[{component:component.id,pin:'1'},{component:component.id,pin:'2'}],paths:[[[component.x-20,100],[component.x+20,100]]]});
  }
  // Aggregate symbols: 34 + 15 = 49 fits. Duplicate copies exceed 64 while each source remains valid.
  p.modules[1].source=structuredClone(source);p.modules[1].designators=structuredClone(p.modules[0].designators).map(d=>({...d,designator:`B${d.designator}`}));
  assert.throws(()=>composeSchematicModules(p),/Array size unsupported/);
});

test('composition CLI writes native project and rejects invalid input before reserving output',async()=>{
  assert.match(tmpdir(),/^D:[\\/]/i);const dir=await mkdtemp(join(tmpdir(),'r71-composition-'));
  try{
    const input=join(dir,'composition.json'),output=join(dir,'GeneratedSchematic'),cli=fileURLToPath(new URL('../build/schematic-project-cli.js',import.meta.url));
    await writeFile(input,JSON.stringify(fresh()));
    const run=(out)=>spawnSync(process.execPath,[cli,'--input',input,'--output-dir',out],{encoding:'utf8'});
    const good=run(output);assert.equal(good.status,0,good.stderr);const report=JSON.parse(good.stdout);
    assert.equal(report.module_composition.bindings.length,2);assert.equal(report.native_pin_net_comparison.pins,8);
    assert.equal(report.host_verification,'not-run');assert.equal(report.format_validation,'not-run');
    const manifest=await readFile(join(output,'GeneratedSchematic.eprj3'));assert.equal(run(output).status,1);
    assert.deepEqual(await readFile(join(output,'GeneratedSchematic.eprj3')),manifest);
    const reject=join(dir,'reject');await mkdir(reject);const invalid=fresh();invalid.joins[0].paths=[];await writeFile(input,JSON.stringify(invalid));
    assert.equal(run(join(reject,'GeneratedSchematic')).status,1);assert.deepEqual(await readdir(reject),[]);
  }finally{await rm(dir,{recursive:true,force:true});}
});
