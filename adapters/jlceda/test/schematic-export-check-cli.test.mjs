import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {generateSchematicSource} from '../build/schematic-source.js';

test('export check CLI reports mismatch, rejects ambiguous plan and preserves existing outputs',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'eda-export-check-'));
 try{
  const plan=JSON.parse(await readFile(new URL('../../../examples/jlceda/schematic-source-v1.json',import.meta.url),'utf8'));
  const atoms=generateSchematicSource(plan).atoms,components={};
  for(const c of plan.components){
   const parent=atoms.find(a=>a.type==='ATTR'&&a.data.key==='Designator'&&a.data.value===c.designator).data.parentId;
   const props=Object.fromEntries(atoms.filter(a=>a.type==='ATTR'&&a.data.parentId===parent).map(a=>[a.data.key,a.data.value]));
   components[props['Unique ID']]={props,pinInfoMap:Object.fromEntries(plan.symbols.find(s=>s.id===c.symbol).pins.map(p=>[p.number,{number:p.number,name:p.name,net:plan.nets.find(n=>n.pins.some(ep=>ep.component===c.id&&ep.pin===p.number)).name,props:{'Pin Number':p.number}}]))};
  }
  const enet={version:'2.0.0',components,designRule:{},differentialPair:{},netClass:{},equalLengthNetGroup:{}};
  const p=join(dir,'plan.json'),e=join(dir,'source.enet'),o=join(dir,'report.json');
  await writeFile(p,JSON.stringify(plan));await writeFile(e,JSON.stringify(enet));
  const run=(output=o,extra=[])=>spawnSync(process.execPath,[resolve('build/schematic-export-check-cli.js'),'--plan',p,'--enet',e,'--output',output,...extra],{encoding:'utf8'});
  assert.equal(run().status,0);const original=await readFile(o,'utf8');
  assert.equal(JSON.parse(original).comparison.state,'matching-candidate');
  assert.equal(run().status,1);assert.equal(await readFile(o,'utf8'),original);
  Object.values(components)[0].pinInfoMap['1'].net='wrong';await writeFile(e,JSON.stringify(enet));
  const changed=join(dir,'changed.json');assert.equal(run(changed).status,1);
  assert.ok(JSON.parse(await readFile(changed,'utf8')).comparison.differences.some(d=>d.field==='net-name'));
  await writeFile(p,JSON.stringify(plan).replace('"schema_version":1','"schema_version":1,"schema_version":1'));
  const invalid=join(dir,'invalid.json');assert.equal(run(invalid).status,1);await assert.rejects(readFile(invalid));
  assert.equal(run('C:/eda-forbidden-check.json').status,1);
 }finally{await rm(dir,{recursive:true,force:true});}
});
