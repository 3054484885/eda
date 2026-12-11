import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdtemp,writeFile,access,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {resolveHypothesisSchematicSource} from '../build/hypothesis-schematic-source.js';
import {resolveSchematicProjectInput} from '../build/schematic-composition.js';
import {generateSchematicProject} from '../build/schematic-project.js';
const drawing=JSON.parse(await readFile(new URL('../../../examples/jlceda/schematic-source-v1.json',import.meta.url),'utf8'));
function input(){
 const p=structuredClone(drawing);
 const components=p.components.map(c=>({id:c.id,kind:'zigzag-body-hypothesis',bbox_pdf:[0,0,10,10],label_observations:[],identity:'unknown',value_observations:[],value:'unknown',polarity:'unknown',package:'unknown',duplicate_pin_numbers:[],issues:[],ports:['1','2'].map(id=>{
  const net=p.nets.find(n=>n.pins.some(q=>q.component===c.id&&q.pin===id)).name;
  return {id:JSON.stringify([c.id,id]),side:id==='1'?'left':'right',point_pdf:[1,2],pin_number_candidate:id,pin_number_evidence:[],logical_terminal:null,region_candidates:[net],net_hypothesis:net,connectivity_state:'single-region-hypothesis',physical_pin:'unknown'};
 })}));
 const island={id:'c'.repeat(64),observed_ports:4,unresolved_ports:0,pin_number_gaps:0,component_ids:components.map(c=>c.id),net_hypotheses:p.nets.map(n=>({id:n.name,port_ids:n.pins.map(p=>JSON.stringify([p.component,p.pin])),ambiguous_port_ids:[],state:'pixel-connectivity-hypothesis',electrical_verification:'not-run'})),conflicts:[{kind:'body-ocr-overlap',component_ids:[components[0].id]}],design_use:'not-authorized',completeness:'not-established'};
 return {schema_version:1,kind:'jlceda-hypothesis-schematic-plan',namespace:p.namespace,title:p.title,unit:p.unit,y_axis:p.y_axis,candidate_record_id:'a'.repeat(64),island_id:island.id,
 candidate:{schema_version:1,kind:'reference-circuit-hypotheses-v1',method:'automatic-ocr-pixel-circuit-hypotheses',assessment:'candidate-unreviewed',design_use:'not-authorized',engineering_verification:'not-run',source_record_id:'b'.repeat(64),graph_record_id:'d'.repeat(64),page:1,source_sha256:'e'.repeat(64),bbox_pdf:[0,0,100,100],coverage:{components:2,ports:4,islands:1,completeness:'not-established'},conflicts:[],implementation:{provider_sha256:'f'.repeat(64),schema_sha256:'0'.repeat(64)},assumptions:[],limits:[],components,islands:[island]},
 symbols:p.symbols,bindings:p.components.map(c=>({source_component:c.id,target_component:c.id,symbol:c.symbol,designator:c.designator,value:c.value,x:c.x,y:c.y,rotation:c.rotation,pins:['1','2'].map(id=>({source_port:JSON.stringify([c.id,id]),symbol_pin:id}))})),routes:p.nets.map(n=>({net:n.name,paths:n.paths}))};
}
test('automatic partition reaches existing native generator with exact method and retained conflicts',()=>{
 const p=input(),before=structuredClone(p),r=resolveHypothesisSchematicSource(p);
 assert.equal(r.evidence.method,'automatic-ocr-pixel-circuit-hypotheses');assert.equal(r.evidence.source_authentication,'not-performed');
 assert.equal(r.evidence.design_use,'not-authorized');assert.deepEqual(r.evidence.source_conflicts,p.candidate.islands[0].conflicts);
 assert.equal(r.evidence.port_bindings.length,4);assert.ok(generateSchematicProject(r.plan).files['sch/Schematic1/P1.esch2']);
 assert.deepEqual(resolveSchematicProjectInput(p).hypothesis_evidence,r.evidence);assert.deepEqual(p,before);
});
test('missing ambiguous ports or incomplete islands cannot silently disappear or become NC',()=>{
 for(const mutate of [p=>p.candidate.components[0].ports[0].net_hypothesis=null,p=>p.candidate.components[0].ports[0].region_candidates.push('other'),p=>p.candidate.islands[0].net_hypotheses[0].ambiguous_port_ids.push('x'),p=>p.candidate.islands[0].net_hypotheses.pop(),p=>p.bindings.pop(),p=>p.bindings[0].pins.pop(),p=>p.candidate.islands[0].component_ids.push('missing')]){const p=input();mutate(p);assert.throws(()=>resolveHypothesisSchematicSource(p));}
});
test('partition tampering geometry shorts and method upgrades are refused',()=>{
 for(const mutate of [p=>p.candidate.islands[0].net_hypotheses[0].port_ids[0]='unknown',p=>p.candidate.components[0].ports[0].net_hypothesis='OTHER',p=>p.candidate.components[0].ports.push(structuredClone(p.candidate.components[0].ports[0])),p=>p.candidate.method='explicit-visual-transcription',p=>p.candidate.assessment='validated',p=>p.routes[1].paths=p.routes[0].paths,p=>p.bindings[0].pins[1].symbol_pin='1']){const p=input();mutate(p);assert.throws(()=>resolveHypothesisSchematicSource(p));}
});
test('shared JSON contract rejects field drift and observed numbers cannot be relabelled',()=>{
 for(const mutate of [p=>p.candidate.components[0].ports[0].extra=true,p=>p.candidate.components[0].ports[0].pin_number_candidate=1,p=>p.candidate.page=true,p=>p.candidate.extra=true,p=>p.candidate.components[0].ports[0].pin_number_candidate='01']){const p=input();mutate(p);assert.throws(()=>resolveHypothesisSchematicSource(p));}
});
test('formal CLI creates hypothesis preview and refuses incomplete candidate before project writes',async()=>{
 const root=await mkdtemp(join(tmpdir(),'hypothesis-preview-'));
 try{
  const path=join(root,'input.json');await writeFile(path,JSON.stringify(input()));
  const r=spawnSync(process.execPath,['build/schematic-project-cli.js','--input',path,'--output-dir',join(root,'GeneratedSchematic')],{encoding:'utf8',windowsHide:true});
  assert.equal(r.status,0,r.stderr);const out=JSON.parse(r.stdout);assert.equal(out.native_pin_net_comparison.state,'matching-candidate');assert.equal(out.hypothesis_source.method,'automatic-ocr-pixel-circuit-hypotheses');assert.equal(out.host_verification,'not-run');
  const bad=input();bad.candidate.components[0].ports[0].net_hypothesis=null;await writeFile(path,JSON.stringify(bad));
  const badRoot=join(root,'bad');const {mkdir}=await import('node:fs/promises');await mkdir(badRoot);
  const fail=spawnSync(process.execPath,['build/schematic-project-cli.js','--input',path,'--output-dir',join(badRoot,'GeneratedSchematic')],{encoding:'utf8',windowsHide:true});
  assert.equal(fail.status,1);await assert.rejects(access(join(badRoot,'GeneratedSchematic')));
 }finally{await rm(root,{recursive:true,force:true});}
});
