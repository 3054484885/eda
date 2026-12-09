import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,mkdir,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {generateSchematicSource} from '../build/schematic-source.js';
import {inspectNativeSchematic} from '../build/native-schematic-inventory.js';

const repo=fileURLToPath(new URL('../../../',import.meta.url));
const python=join(repo,'.venv','Scripts','python.exe');
const cli=fileURLToPath(new URL('../build/evidence-schematic-cli.js',import.meta.url));
const base=JSON.parse(await readFile(new URL('../../../examples/jlceda/schematic-enet-source-v1.json',import.meta.url),'utf8'));
const assembly=JSON.parse(await readFile(new URL('../../../examples/jlceda/schematic-composition-v1.json',import.meta.url),'utf8'));
const prepare=String.raw`
import json,sys
from pathlib import Path
sys.path.insert(0,str(Path.cwd()/'scripts'))
import kb
from enet_module_store import import_candidate
from verify_jlceda_enet import normalize_source
folder=Path(sys.argv[1]);license=sys.argv[2]
enet=json.loads((folder/'enet.json').read_text('utf-8'))
(folder/'report.json').write_text(json.dumps(normalize_source(enet['source_text'])),encoding='utf-8')
ids=import_candidate(folder/'store',folder/'report.json',[x['source_component'] for x in enet['components']],'synthetic://r74/enet',license)
native=kb.add(folder/'store',folder/'native.esch2','synthetic://r74/native',kind='pipeline-run',license=license)
print(json.dumps(dict(native_record_id=native,candidate_record_id=ids['candidate_record_id'])))
`;
async function fixture(license='LicenseRef-Synthetic-Development'){
  assert.match(tmpdir(),/^D:[\\/]/i);
  const dir=await mkdtemp(join(tmpdir(),'r74-evidence-cli-'));
  try{
    const source=generateSchematicSource(base.drawing).source,native=inspectNativeSchematic(source);
    await writeFile(join(dir,'native.esch2'),source);await writeFile(join(dir,'enet.json'),JSON.stringify(base));
    const p=spawnSync(python,['-c',prepare,dir,license],{cwd:repo,encoding:'utf8',timeout:45_000});
    assert.equal(p.status,0,p.stderr);const refs=JSON.parse(p.stdout);
    const ref={schema_version:1,kind:'jlceda-evidence-native-enet-source',...refs,drawing:structuredClone(base.drawing),enet_components:structuredClone(base.components),native_components:base.drawing.components.map(target=>{
      const c=native.components.find(c=>c.attributes.some(a=>a.key==='Designator'&&a.value===target.designator));
      return {page_uuid:c.page_uuid,native_component:c.id,target_component:target.id};
    })};
    return {dir,ref,request:{schema_version:1,kind:'jlceda-evidence-schematic-request',license_policy:'require-declared',plan:ref}};
  }catch(e){await rm(dir,{recursive:true,force:true});throw e;}
}
async function run(f,request=f.request,leaf='one'){
  const parent=join(f.dir,leaf);await mkdir(parent);const input=join(parent,'input.json');await writeFile(input,JSON.stringify(request));
  const result=spawnSync(process.execPath,[cli,'--python',python,'--root',join(f.dir,'store'),'--input',input,'--output-dir',join(parent,'GeneratedSchematic')],{cwd:repo,encoding:'utf8',timeout:90_000});
  return {...result,parent,input};
}

test('store-backed native/ENET generation archives exact three-file output with honest source and host states',async()=>{
  const f=await fixture();try{
    const result=await run(f);assert.equal(result.status,0,result.stderr);
    const out=JSON.parse(result.stdout);assert.equal(out.kind,'jlceda-evidence-schematic-result');assert.equal(out.generation.native_pin_net_comparison.pins,4);
    assert.equal(out.source_freshness,'store-lock-held-through-archive');assert.equal(out.provenance.cross_source_project_identity,'not-authenticated');
    assert.equal(out.host_verification,'not-run');assert.equal(out.engineering_verification,'not-run');
    assert.equal(out.evidence.artifact_record_ids.length,3);
    assert.equal((await readdir(join(f.dir,'store','records'))).length,9);
    const replay=spawnSync(python,['-c',String.raw`import sys,json;from pathlib import Path;sys.path.insert(0,str(Path.cwd()/'scripts'));from schematic_evidence_store import replay_consumption;print(json.dumps(replay_consumption(Path(sys.argv[1]),sys.argv[2])))`,join(f.dir,'store'),out.evidence.consumption_record_id],{cwd:repo,encoding:'utf8',timeout:45_000});
    assert.equal(replay.status,0,replay.stderr);
    // Existing output reservation still refuses retry; archived objects are not overwritten.
    const retry=spawnSync(process.execPath,[cli,'--python',python,'--root',join(f.dir,'store'),'--input',result.input,'--output-dir',join(result.parent,'GeneratedSchematic')],{cwd:repo,encoding:'utf8',timeout:90_000});
    assert.equal(retry.status,1);assert.equal(retry.stdout,'');assert.equal((await readdir(join(f.dir,'store','records'))).length,9);
  }finally{await rm(f.dir,{recursive:true,force:true});}
});

test('composition consumes two evidence references through the existing module composer',async()=>{
  const f=await fixture();try{
    const composition=structuredClone(assembly);for(const m of composition.modules)m.source=structuredClone(f.ref);
    const result=await run(f,{...f.request,plan:composition});assert.equal(result.status,0,result.stderr);
    const out=JSON.parse(result.stdout);assert.equal(out.generation.native_pin_net_comparison.pins,8);assert.equal(out.generation.module_composition.bindings.length,2);
    assert.equal(out.provenance.sources.length,2);assert.equal(out.provenance.dependency_record_ids.length,4);
  }finally{await rm(f.dir,{recursive:true,force:true});}
});

test('unknown license requires explicit policy and remains an unknown declaration after allowed consumption',async()=>{
  const f=await fixture('unknown');try{
    const rejected=await run(f);assert.equal(rejected.status,1);assert.equal(rejected.stdout,'');assert.deepEqual((await readdir(rejected.parent)).sort(),['input.json']);
    const allowed=await run(f,{...f.request,license_policy:'allow-unknown'},'allowed');assert.equal(allowed.status,0,allowed.stderr);
    const out=JSON.parse(allowed.stdout);assert(out.provenance.dependencies.every(d=>d.license==='unknown'));
    assert.equal(out.provenance.license_assessment,'declarations-only-not-legal-approval');
  }finally{await rm(f.dir,{recursive:true,force:true});}
});

test('candidate selection mismatch and native pin mismatch refuse before output reservation and archive',async()=>{
  const f=await fixture();try{
    for(const [name,edit]of [['selection',p=>p.plan.enet_components.pop()],['pin',p=>p.plan.drawing.symbols[0].pins[0].number='01']]){
      const p=structuredClone(f.request);edit(p);const result=await run(f,p,name);
      assert.equal(result.status,1,result.stderr);assert.equal(result.stdout,'');assert.deepEqual((await readdir(result.parent)).sort(),['input.json']);
      assert.equal((await readdir(join(f.dir,'store','records'))).length,4);
    }
  }finally{await rm(f.dir,{recursive:true,force:true});}
});
