import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {mkdtemp,mkdir,writeFile,access,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {resolveReferenceSchematicSource} from '../build/reference-schematic-source.js';
import {generateSchematicProject} from '../build/schematic-project.js';
const drawing=JSON.parse(await readFile(new URL('../../../examples/jlceda/schematic-source-v1.json',import.meta.url),'utf8'));
function input(single=false){
 const p=structuredClone(drawing);
 if(single)p.nets=[{name:'ALL',pins:p.components.flatMap(c=>['1','2'].map(pin=>({component:c.id,pin}))),paths:[[[80,100],[220,100]]]}];
 return {schema_version:1,kind:'jlceda-reference-schematic-plan',namespace:p.namespace,title:p.title,unit:p.unit,y_axis:p.y_axis,candidate_record_id:'a'.repeat(64),
  candidate:{schema_version:1,kind:'reference-circuit-candidate',assessment:'candidate-unreviewed',method:'explicit-visual-transcription',region:{source_record_id:'b'.repeat(64),page:1,bbox:[0,0,100,100]},components:p.components.map(c=>({id:c.id,label:'reference '+c.id,pins:['1','2'].map(id=>({id,net:p.nets.find(n=>n.pins.some(q=>q.component===c.id&&q.pin===id)).name,evidence_bbox:[1,1,5,5]}))}))},
  symbols:p.symbols,bindings:p.components.map(c=>({reference_component:c.id,target_component:c.id,symbol:c.symbol,designator:c.designator,value:c.value,x:c.x,y:c.y,rotation:c.rotation,pins:['1','2'].map(id=>({reference_pin:id,symbol_pin:id}))})),routes:p.nets.map(n=>({net:n.name,paths:n.paths}))};
}
test('two distinct reference partitions derive complete native plans without duplicated net authority',()=>{
 for(const single of [false,true]){const p=input(single),before=structuredClone(p),r=resolveReferenceSchematicSource(p);assert.equal(r.plan.nets.length,single?1:2);assert.equal(r.plan.components.length,2);assert.equal(r.evidence.source_authentication,'not-performed');assert.equal(r.evidence.physical_mapping,'unverified');assert.equal(r.evidence.components[0].display_origin,'caller-declared');assert.deepEqual(p,before);assert.ok(generateSchematicProject(r.plan).files['sch/Schematic1/P1.esch2']);r.evidence.region.bbox[0]=50;assert.deepEqual(p,before);}
});
test('unknown networks never become NC and routes cannot supply membership',()=>{
 for(const mutate of [p=>p.candidate.components[0].pins[0].net=null,p=>p.nets=[],p=>p.routes[0].pins=[],p=>p.routes.push(structuredClone(p.routes[0])),p=>p.routes.pop(),p=>p.routes[0].net='MISSING']){const p=input();mutate(p);assert.throws(()=>resolveReferenceSchematicSource(p));}
});
test('component and pin mappings require exact complete bijections',()=>{
 const mutations=[p=>p.bindings.pop(),p=>p.bindings[0].reference_component='unknown',p=>p.bindings[1].reference_component=p.bindings[0].reference_component,p=>p.bindings[1].target_component=p.bindings[0].target_component,p=>p.bindings[0].pins.pop(),p=>p.bindings[0].pins[1].reference_pin='1',p=>p.bindings[0].pins[1].symbol_pin='1',p=>p.bindings[0].pins[0].symbol_pin='01',p=>p.bindings[0].pins[0].reference_pin='01',p=>p.symbols[0].pins.push({...p.symbols[0].pins[0],number:'TAB',y:40}),p=>p.candidate.components.push(structuredClone(p.candidate.components[0])),p=>p.candidate.components[0].pins.push(structuredClone(p.candidate.components[0].pins[0]))];
 for(const mutate of mutations){const p=input();mutate(p);assert.throws(()=>resolveReferenceSchematicSource(p));}
});
test('exact 01, 1 and TAB names remain distinct rather than normalized',()=>{
 const p=input();p.symbols[0].pins[0].number='01';for(const b of p.bindings){b.pins[0].symbol_pin='01';b.pins[0].reference_pin='TAB';}for(const c of p.candidate.components)c.pins[0].id='TAB';
 const r=resolveReferenceSchematicSource(p);assert.ok(r.plan.nets.flatMap(n=>n.pins).some(p=>p.pin==='01'));assert.ok(r.evidence.components.every(c=>c.pins[0].reference_pin==='TAB'));
 p.bindings[0].pins[0].symbol_pin='1';assert.throws(()=>resolveReferenceSchematicSource(p));
});
test('mapping swaps and geometric shorts are observable failures; display names do not alter topology',()=>{
 const p=input();[p.bindings[0].pins[0].symbol_pin,p.bindings[0].pins[1].symbol_pin]=[p.bindings[0].pins[1].symbol_pin,p.bindings[0].pins[0].symbol_pin];assert.throws(()=>resolveReferenceSchematicSource(p),/geometry/);
 const q=input();q.routes[1].paths=[[[80,100],[220,100]]];assert.throws(()=>resolveReferenceSchematicSource(q),/geometry|intersection/);
 const a=input(),b=input();b.bindings[0].designator='R40';assert.deepEqual(resolveReferenceSchematicSource(a).plan.nets,resolveReferenceSchematicSource(b).plan.nets);
 const c=input();c.candidate.components[0].pins[0].net='MIDDLE';assert.throws(()=>resolveReferenceSchematicSource(c),/geometry|Array/);
});
test('candidate provenance is exact bounded declared data and nested extras are rejected',()=>{
 for(const mutate of [p=>p.candidate_record_id='a'.repeat(64)+'\n',p=>p.candidate.region.source_record_id='x',p=>p.candidate.region.page=0,p=>p.candidate.region.page=1.5,p=>p.candidate.region.page=257,p=>p.candidate.region.bbox=[0,0,0,2],p=>p.candidate.components[0].pins[0].evidence_bbox=[-1,1,5,5],p=>p.candidate.components[0].pins[0].evidence_bbox=[1,1,101,5],p=>p.candidate.components[0].pins[0].evidence_bbox=[1,1,Infinity,5],p=>p.candidate.method='AI-verified',p=>p.candidate.assessment='validated',p=>p.candidate.extra=true,p=>p.bindings[0].pins[0].extra=true,p=>p.candidate.components[0].label='\ud800']){const p=input();mutate(p);assert.throws(()=>resolveReferenceSchematicSource(p));}
});
test('formal project CLI consumes both topology partitions and rejects unknown nets before mkdir',async()=>{
 const root=await mkdtemp(join(tmpdir(),'reference-schematic-'));
 try {
  for(const single of [false,true]){
   const folder=join(root,String(single));await mkdir(folder);const source=join(folder,'input.json');await writeFile(source,JSON.stringify(input(single)));
   const r=spawnSync(process.execPath,['build/schematic-project-cli.js','--input',source,'--output-dir',join(folder,'GeneratedSchematic')],{encoding:'utf8',windowsHide:true});
   assert.equal(r.status,0,r.stderr);const report=JSON.parse(r.stdout);assert.equal(report.native_pin_net_comparison.state,'matching-candidate');assert.equal(report.reference_source.nets.length,single?1:2);assert.equal(report.reference_source.source_authentication,'not-performed');
  }
  const folder=join(root,'unknown');await mkdir(folder);const p=input();p.candidate.components[0].pins[0].net=null;const source=join(folder,'input.json');await writeFile(source,JSON.stringify(p));
  const r=spawnSync(process.execPath,['build/schematic-project-cli.js','--input',source,'--output-dir',join(folder,'GeneratedSchematic')],{encoding:'utf8',windowsHide:true});assert.equal(r.status,1);await assert.rejects(access(join(folder,'GeneratedSchematic')));
 }finally{await rm(root,{recursive:true,force:true});}
});
