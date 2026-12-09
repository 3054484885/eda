import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdtemp,rm,readdir,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {generateSchematicProject} from '../build/schematic-project.js';
import {inspectSchematicProjectDirectory,writeProjectFiles} from '../build/schematic-project-files.js';
const plan=JSON.parse(await readFile(new URL('../../../examples/jlceda/schematic-source-v1.json',import.meta.url),'utf8'));
const rows=s=>s.trimEnd().split('\n').map(l=>{const i=l.indexOf('||');return {outer:JSON.parse(l.slice(0,i)),data:JSON.parse(l.slice(i+2,-1))};});
test('folder manifest and native parent/page identities agree without invented owner or PCB',()=>{
 const a=generateSchematicProject(plan);assert.deepEqual(a,generateSchematicProject(plan));assert.equal(a.host_verification,'not-run');assert.equal(Object.keys(a.files).length,3);
 const manifest=JSON.parse(a.files['GeneratedSchematic.eprj3']),config=rows(a.files['sch/Schematic1/Schematic1.ecfg']),page=rows(a.files['sch/Schematic1/P1.esch2']);
 assert.equal(manifest.owner_uuid,'');assert.equal(manifest.default_sheet,'');assert.equal(manifest.pcb_count,0);assert.deepEqual(manifest.profile.pcbs,{});
 assert.equal(manifest.profile.schematics[a.identities.schematic].board,a.identities.board);
 assert.equal(manifest.profile.sheets[a.identities.sheet].schematic_uuid,a.identities.schematic);
 assert.equal(config[0].data.uuid,a.identities.schematic);assert.equal(config[1].data.board,a.identities.board);assert.equal(config[1].data.title,'Schematic1');
 assert.equal(page.find(r=>r.outer.type==='DOCHEAD'&&r.data.docType==='SCH_PAGE').data.uuid,a.identities.sheet);
 assert.equal(page.find(r=>r.outer.type==='META'&&r.data.schematic).data.schematic,a.identities.schematic);
 assert.equal(page.find(r=>r.outer.type==='META'&&r.data.schematic).data.title,'P1');
});
test('invalid source plan cannot be packaged as a project',()=>{const p=structuredClone(plan);p.nets.pop();assert.throws(()=>generateSchematicProject(p),/Every pin/);});
test('dependency write failure leaves no manifest entry point',async()=>{const writes=[];await assert.rejects(()=>writeProjectFiles(generateSchematicProject(plan).files,async(p)=>{if(p.endsWith('.esch2'))throw new Error('disk failure');writes.push(p);}),/disk failure/);assert.deepEqual(writes,['sch/Schematic1/Schematic1.ecfg']);});
test('project CLI exclusively creates new D directory, refuses overwrite, traversal name and duplicate keys',async()=>{
 assert.match(tmpdir(),/^D:[\\/]/i);const dir=await mkdtemp(join(tmpdir(),'r56-project-'));
 try{const input=join(dir,'plan.json'),output=join(dir,'GeneratedSchematic'),cli=fileURLToPath(new URL('../build/schematic-project-cli.js',import.meta.url));await writeFile(input,JSON.stringify(plan));const run=(i,o)=>spawnSync(process.execPath,[cli,'--input',i,'--output-dir',o],{encoding:'utf8'});
 let r=run(input,output);assert.equal(r.status,0,r.stderr);const before=await readFile(join(output,'GeneratedSchematic.eprj3'));assert.equal(JSON.parse(r.stdout).format_validation,'not-run');assert.deepEqual(JSON.parse(r.stdout).native_pin_net_comparison,{state:'matching-candidate',pins:4,host_verification:'not-run',electrical_verification:'not-run'});assert.equal((await inspectSchematicProjectDirectory(output)).state,'consistent-candidate');r=run(input,output);assert.equal(r.status,1);assert.deepEqual(await readFile(join(output,'GeneratedSchematic.eprj3')),before);
 const page=join(output,'sch/Schematic1/P1.esch2'),original=await readFile(page,'utf8');await writeFile(page,original.replace('"schematic":"','"schematic":"forged'));await assert.rejects(()=>inspectSchematicProjectDirectory(output),/parent\/title/);await writeFile(page,original);await writeFile(join(output,'extra.eprj3'),'{}');await assert.rejects(()=>inspectSchematicProjectDirectory(output),/Unexpected or missing/);await rm(join(output,'extra.eprj3'));await rm(page);await assert.rejects(()=>inspectSchematicProjectDirectory(output),/Unexpected or missing/);
 r=run(input,join(dir,'other'));assert.equal(r.status,1);r=run(input,'C:/GeneratedSchematic');assert.equal(r.status,1);
 await writeFile(input,JSON.stringify(plan).replace('"schema_version":1','"schema_version":1,"schema_version":1'));const sub=join(dir,'reject');await import('node:fs/promises').then(m=>m.mkdir(sub));r=run(input,join(sub,'GeneratedSchematic'));assert.equal(r.status,1);assert.match(r.stderr,/Duplicate JSON key/);assert.deepEqual(await readdir(sub),[]);
 }finally{await rm(dir,{recursive:true,force:true});}
});
