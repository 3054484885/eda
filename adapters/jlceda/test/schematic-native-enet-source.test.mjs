import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,writeFile,mkdtemp,mkdir,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {generateSchematicSource} from '../build/schematic-source.js';
import {inspectNativeSchematic} from '../build/native-schematic-inventory.js';
import {resolveNativeEnetSchematicSource,resolveSchematicSourceInput} from '../build/schematic-enet-source.js';
import {composeSchematicModules} from '../build/schematic-composition.js';

const base=JSON.parse(await readFile(new URL('../../../examples/jlceda/schematic-enet-source-v1.json',import.meta.url),'utf8'));
const assembly=JSON.parse(await readFile(new URL('../../../examples/jlceda/schematic-composition-v1.json',import.meta.url),'utf8'));
const sha=source=>createHash('sha256').update(source).digest('hex');
function fresh(){
  const enet=structuredClone(base),source=generateSchematicSource(enet.drawing).source;
  const inventory=inspectNativeSchematic(source);
  return {schema_version:1,kind:'jlceda-native-enet-schematic-plan',native_source_text:source,native_source_sha256:sha(source),enet,
    components:enet.drawing.components.map(target=>{
      const native=inventory.components.find(c=>c.attributes.some(a=>a.key==='Designator'&&a.value===target.designator));
      return {page_uuid:native.page_uuid,native_component:native.id,target_component:target.id};
    })};
}
function change(p,fn){
  p.native_source_text=p.native_source_text.trimEnd().split('\n').map(line=>{
    const at=line.indexOf('||'),o=JSON.parse(line.slice(0,at)),d=JSON.parse(line.slice(at+2,-1));
    const result=fn(o,d);
    return result===false?'':JSON.stringify(o)+'||'+JSON.stringify(d)+'|\n';
  }).join('');p.native_source_sha256=sha(p.native_source_text);return p;
}

test('native symbol evidence is consumed before existing ENET geometry generation with honest cross-source limits',()=>{
  const p=fresh(),before=JSON.stringify(p),r=resolveSchematicSourceInput(p),e=r.evidence.native_schematic;
  assert.deepEqual(r.plan,base.drawing);assert.equal(JSON.stringify(p),before);
  assert.equal(e.source_sha256,p.native_source_sha256);assert.equal(e.components.length,2);
  assert.equal(e.components[0].source.pins.length,2);assert.match(e.components[0].source.locator.quote,/COMPONENT/);
  assert.equal(e.network_membership,'unknown');assert.equal(e.cross_source_project_identity,'not-authenticated');
  assert.equal(e.cross_source_topology,'not-verified');assert.equal(e.engineering_verification,'not-run');
  assert.equal(r.evidence.pin_electrical_types,'native-symbol-label-matched-not-electrically-verified');
  e.components[0].source.attributes[0].value='mutated';r.plan.components[0].value='mutated';
  assert.equal(JSON.stringify(p),before);
});

test('same original native component can support separate module instances without rewriting its identity',()=>{
  const p=structuredClone(assembly);for(const module of p.modules)module.source=fresh();
  const result=composeSchematicModules(p);
  assert.equal(result.plan.components.length,4);assert.equal(result.bindings[1].components[0].designator,'X3');
  for(const binding of result.bindings){const e=binding.source_evidence.native_schematic;assert.equal(e.components[0].source.attributes.find(a=>a.key==='Designator').value,'X1');assert.equal(e.network_membership,'unknown');}
});

test('BOM, CRLF, head ticket omission, ticket disorder and complete EOF tail preserve exact source identity',()=>{
  const p=fresh();
  p.native_source_text='\ufeff'+p.native_source_text.trimEnd().split('\n').map(line=>{
    const at=line.indexOf('||'),o=JSON.parse(line.slice(0,at));
    if(o.type==='DOCHEAD')delete o.ticket;else o.ticket=1000-o.ticket;
    return JSON.stringify(o)+line.slice(at);
  }).join('\r\n').slice(0,-1);
  p.native_source_sha256=sha(p.native_source_text);
  assert.equal(resolveNativeEnetSchematicSource(p).evidence.native_schematic.source_sha256,p.native_source_sha256);
});

for(const [name,edit,pattern] of [
  ['wrong native hash',p=>p.native_source_sha256='0'.repeat(64),/hash mismatch/],
  ['missing mapping',p=>p.components.pop(),/Every drawing/],
  ['duplicate native binding',p=>{p.components[1].native_component=p.components[0].native_component;},/duplicate|mismatch/],
  ['duplicate target',p=>p.components[1].target_component=p.components[0].target_component,/duplicate/],
  ['wrong page',p=>p.components[0].page_uuid='other',/Unknown/],
  ['caller adds approval',p=>p.components[0].validated=true,/exact fields/],
  ['frame as circuit component',p=>change(p,(o,d)=>{if(o.type==='META'&&d.docType===2)d.docType=20;}),/ordinary symbol/],
  ['null Value',p=>change(p,(_o,d)=>{if(d.key==='Value')d.value=null;}),/missing\/null/],
  ['missing Value',p=>change(p,(_o,d)=>d.key==='Value'?false:undefined),/missing\/null/],
  ['Name substituted for Value',p=>change(p,(_o,d)=>{if(d.key==='Value')d.key='Name';}),/missing\/null/],
  ['changed pin name',p=>change(p,(_o,d)=>{if(d.key==='Pin Name')d.value='wrong';}),/label mismatch/],
  ['changed pin electrical type',p=>change(p,(_o,d)=>{if(d.key==='Pin Type')d.value='Undefined';}),/label mismatch/],
  ['unknown pin name',p=>change(p,(_o,d)=>{if(d.key==='Pin Name')d.value=null;}),/missing\/null\/unknown/],
  ['leading zero pin alias',p=>change(p,(_o,d)=>{if(d.key==='Pin Number'&&d.value==='1')d.value='01';}),/label mismatch/],
  ['invalid ENET hash still rejected',p=>p.enet.source_sha256='0'.repeat(64),/hash mismatch/],
])test(`native/ENET binding refuses ${name}`,()=>{const p=fresh();edit(p);assert.throws(()=>resolveNativeEnetSchematicSource(p),pattern);});

test('native source and generated geometry are not conflated into a native network proof',()=>{
  const p=change(fresh(),(_o,d)=>{if(d.key==='NET')d.value='unverified native net';});
  const e=resolveNativeEnetSchematicSource(p).evidence;
  assert.equal(e.native_schematic.cross_source_topology,'not-verified');
  assert.deepEqual(e.nets.map(n=>n.name).sort(),['MIDDLE','RETURN']);
});

test('real CLI consumes bound inventory and rejects missing native Value before output reservation',async()=>{
  assert.match(tmpdir(),/^D:[\\/]/i);const dir=await mkdtemp(join(tmpdir(),'r73-native-enet-'));
  try{
    const input=join(dir,'input.json'),cli=fileURLToPath(new URL('../build/schematic-project-cli.js',import.meta.url));
    await writeFile(input,JSON.stringify(fresh()));
    const good=spawnSync(process.execPath,[cli,'--input',input,'--output-dir',join(dir,'GeneratedSchematic')],{encoding:'utf8'});
    assert.equal(good.status,0,good.stderr);const output=JSON.parse(good.stdout);
    assert.equal(output.native_pin_net_comparison.pins,4);assert.equal(output.enet_source.native_schematic.network_membership,'unknown');
    const reject=join(dir,'reject');await mkdir(reject);
    await writeFile(input,JSON.stringify(change(fresh(),(_o,d)=>d.key==='Value'?false:undefined)));
    const bad=spawnSync(process.execPath,[cli,'--input',input,'--output-dir',join(reject,'GeneratedSchematic')],{encoding:'utf8'});
    assert.equal(bad.status,1);assert.match(bad.stderr,/missing\/null/);assert.deepEqual(await readdir(reject),[]);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('read-only native CLI rejects malformed UTF8 and non-D paths without producing an observation',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'r73-native-cli-'));
  try{
    const input=join(dir,'invalid.txt'),cli=fileURLToPath(new URL('../build/native-schematic-cli.js',import.meta.url));
    await writeFile(input,Buffer.from([0xff]));
    for(const path of [input,'C:\\invalid.txt']){
      const result=spawnSync(process.execPath,[cli,'--input',path],{encoding:'utf8'});
      assert.equal(result.status,1);assert.equal(result.stdout,'');
    }
  }finally{await rm(dir,{recursive:true,force:true});}
});
