import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {generateSchematicSource} from '../build/schematic-source.js';

const example=JSON.parse(await readFile(new URL('../../../examples/jlceda/schematic-source-v1.json',import.meta.url),'utf8'));
const fixture=()=>structuredClone(example);
const parse=s=>s.trimEnd().split('\n').map(line=>{const i=line.indexOf('||');return {outer:JSON.parse(line.slice(0,i)),data:JSON.parse(line.slice(i+2,-1))};});

test('independent graphic strokes stay unfilled and annotation offsets do not move pins or change identities',()=>{
  const p=fixture(),baseline=parse(generateSchematicSource(p).source);
  p.symbols[0].additional_paths=[[[-10,5],[10,5]],[[-10,-5],[10,-5]]];
  p.components[0].annotations={designator:[35,15],value:[35,-15]};
  const before=structuredClone(p),rows=parse(generateSchematicSource(p).source);
  const polys=rows.filter(r=>r.outer.type==='POLY');
  assert.equal(polys.length,3);assert.equal(new Set(polys.map(r=>r.outer.id)).size,3);
  for(const row of polys){assert.equal(row.data.fillColor,'');assert.equal(row.data.fillStyle,'NONE');}
  assert.deepEqual(polys[1].data.points,[{x:-10,y:5},{x:10,y:5}]);
  assert.equal(polys[0].outer.id,baseline.find(r=>r.outer.type==='POLY').outer.id);
  const stable=row=>({type:row.outer.type,id:row.outer.id,data:row.data});
  for(const type of ['PIN','COMPONENT','WIRE','LINE'])assert.deepEqual(rows.filter(r=>r.outer.type===type).map(stable),baseline.filter(r=>r.outer.type===type).map(stable));
  const parent=rows.find(r=>r.outer.type==='COMPONENT').outer.id;
  for(const [key,expected]of [['Designator',[135,115]],['Value',[135,85]]]){
    const attr=rows.find(r=>r.data.parentId===parent&&r.data.key===key);
    assert.deepEqual([attr.data.x,attr.data.y],expected);
  }
  assert.deepEqual(p,before);
});

test('native annotation alignment is explicit source data and defaults stay left-middle',()=>{
  const p=fixture();p.components[0].annotations={designator:[62,43],value:[62,17],align:{designator:'RIGHT_MIDDLE',value:'RIGHT_MIDDLE'}};
  const rows=parse(generateSchematicSource(p).source),parent=rows.find(r=>r.outer.type==='COMPONENT').outer.id;
  for(const [key,expected]of [['Designator',[162,143]],['Value',[162,117]]]){
    const a=rows.find(r=>r.data.parentId===parent&&r.data.key===key);
    assert.deepEqual([a.data.x,a.data.y,a.data.align],[...expected,'RIGHT_MIDDLE']);
  }
  const ordinary=generateSchematicSource(fixture()).atoms.filter(a=>a.doc_type==='SCH_PAGE'&&a.type==='ATTR'&&['Designator','Value'].includes(a.data.key));
  assert.ok(ordinary.every(a=>a.data.align==='LEFT_MIDDLE'));
  for(const align of ['CENTER','RIGHT_TOP',null,1]){const q=fixture();q.components[0].annotations={designator:[0,0],value:[0,0],align:{designator:align,value:'RIGHT_MIDDLE'}};assert.throws(()=>generateSchematicSource(q),/alignment/);}
});

test('rejects malformed graphics, excessive strokes and annotation overflow rather than ignoring fields',()=>{
  const edits=[p=>p.symbols[0].additional_paths=null,p=>p.symbols[0].additional_paths=[],
    p=>p.symbols[0].additional_paths=[[[0,0]]],p=>p.symbols[0].additional_paths=[[[0,0],[0,0]]],
    p=>p.symbols[0].additional_paths=[[[0,0],[0.1,5]]],
    p=>p.symbols[0].additional_paths=Array.from({length:33},()=>[[0,0],[1,1]]),
    p=>p.components[0].annotations=null,p=>p.components[0].annotations={designator:[0,0]},
    p=>p.components[0].annotations={designator:[0,0],value:[1,2],extra:true},
    p=>p.components[0].annotations={designator:[0,0],value:[1000000,0]}];
  for(const edit of edits){const p=fixture();edit(p);assert.throws(()=>generateSchematicSource(p));}
  const p=fixture();p.symbols[0].additional_paths=Array.from({length:32},()=>Array.from({length:128},(_,i)=>[i,0]));
  for(let i=1;i<3;i++){const s=structuredClone(p.symbols[0]);s.id='extra'+i;p.symbols.push(s);}
  assert.throws(()=>generateSchematicSource(p),/graphic point budget/);
});

test('serializes installed pin electrical vocabulary and legacy casing without changing input',()=>{
  const expected=['IN','OUT','BI','Passive','Open Collector','Open Emitter','Power','Ground','HIZ','Terminator','Undefined'];
  for(const canonical of expected)for(const input of [canonical,canonical.toUpperCase(),canonical.toLowerCase()]){
    const p=fixture();for(const pin of p.symbols[0].pins)pin.electrical_type=input;
    const before=structuredClone(p),r=generateSchematicSource(p);
    assert.deepEqual(parse(r.source).filter(row=>row.data.key==='Pin Type').map(row=>row.data.value),[canonical,canonical]);
    assert.deepEqual(p,before);assert.equal(r.electrical_verification,'not-run');
  }
});

test('rejects unknown or ambiguous electrical types instead of emitting Undefined',()=>{
  for(const value of ['INPUT','OUTPUT','BIDIRECTIONAL','NONSENSE','NC','POWER_INPUT','OPEN_COLLECTOR',' IN','IN ','Open  Collector','',null,0]){
    const p=fixture();p.symbols[0].pins[0].electrical_type=value;
    assert.throws(()=>generateSchematicSource(p),/electrical|text/);
  }
  const p=fixture();delete p.symbols[0].pins[0].electrical_type;
  assert.throws(()=>generateSchematicSource(p),/exact fields/);
});

test('emits explicit source with symbol/part/pin and net/line references, deterministic identity',()=>{
  const r=generateSchematicSource(fixture()),rows=parse(r.source);assert.deepEqual(r.summary,{symbols:1,components:2,pins:4,nets:2,segments:4});assert.equal(r.source,generateSchematicSource(fixture()).source);assert.equal(r.state,'candidate');assert.equal(r.host_verification,'not-run');assert.equal(r.electrical_verification,'not-run');assert.ok(!r.source.includes('\r'));
  const heads=rows.filter(r=>r.outer.type==='DOCHEAD');assert.deepEqual(heads.map(r=>r.data.docType),['SYMBOL','SCH_PAGE']);
  const part=rows.find(r=>r.outer.type==='PART'),symbol=heads[0].data.uuid;
  for(const c of rows.filter(r=>r.outer.type==='COMPONENT')){assert.equal(c.data.partId,part.outer.id);assert.equal(JSON.parse(c.data.attrs.SymbolName).uuid,symbol);assert.ok(rows.some(r=>r.outer.type==='ATTR'&&r.data.parentId===c.outer.id&&r.data.key==='Symbol'&&r.data.value===symbol));}
  for(const pin of rows.filter(r=>r.outer.type==='PIN'))for(const key of ['Pin Number','Pin Name','Pin Type'])assert.ok(rows.some(r=>r.outer.type==='ATTR'&&r.data.parentId===pin.outer.id&&r.data.key===key));
  for(const line of rows.filter(r=>r.outer.type==='LINE'))assert.ok(rows.some(r=>r.outer.type==='WIRE'&&r.outer.id===line.data.lineGroup));
  assert.deepEqual(rows.filter(r=>r.outer.type==='LINE').map(r=>[r.data.startX,r.data.startY,r.data.endX,r.data.endY]),[[120,100,180,100],[80,100,80,50],[80,50,220,50],[220,50,220,100]]);
});

test('rejects identity, schema, coordinate, symbol and pin ambiguity',()=>{
  const edits=[p=>p.extra=true,p=>p.components[1].id=p.components[0].id,p=>p.components[1].designator=p.components[0].designator,p=>p.components[0].symbol='missing',p=>p.symbols[0].pins[1].number='1',p=>p.components[0].x=NaN,p=>p.components[0].x=0.5,p=>p.components[0].rotation=90,p=>p.unit='mm',p=>p.y_axis='down',p=>delete p.symbols[0].pins[0].electrical_type,p=>p.symbols[0].pins[0].length=-1,p=>p.title='\ud800'];
  for(const edit of edits){const p=fixture();edit(p);assert.throws(()=>generateSchematicSource(p));}
});

test('rejects wrong declared topology, unassigned/duplicate pins and disconnected or crossing geometry',()=>{
  const edits=[p=>p.nets[0].pins[0].pin='99',p=>p.nets[1].pins[0]=p.nets[0].pins[0],p=>p.nets.pop(),p=>p.nets[0].paths[0][0]=[121,100],p=>p.nets[0].paths[0][1]=[180,101],p=>p.nets[0].paths.push([[500,500],[510,500]]),p=>p.nets[1].paths[0]=[[80,100],[80,150],[150,150],[150,0],[220,0],[220,100]]];
  for(const edit of edits){const p=fixture();edit(p);assert.throws(()=>generateSchematicSource(p));}
});

test('data strings including delimiters and Unicode remain JSON data',()=>{
  const p=fixture();p.title='中文😀 || |\n"';p.components[0].value='`$(secret)` || |\n';const r=generateSchematicSource(p);assert.equal(parse(r.source).find(r=>r.outer.type==='META'&&r.data.schematic).data.title,p.title);assert.equal(parse(r.source).find(r=>r.data.key==='Value').data.value,p.components[0].value);
});

test('CLI writes candidate source only to new D output and rejects C path, overwrite and malformed input',async()=>{
  assert.match(tmpdir(),/^D:[\\/]/i);const dir=await mkdtemp(join(tmpdir(),'r55-source-'));
  try{const input=join(dir,'plan.json'),output=join(dir,'source.esch2'),cli=fileURLToPath(new URL('../build/schematic-source-cli.js',import.meta.url));await writeFile(input,JSON.stringify(fixture()));const run=(...args)=>spawnSync(process.execPath,[cli,...args],{encoding:'utf8'});let r=run('--input',input,'--output',output);assert.equal(r.status,0,r.stderr);const before=await readFile(output);assert.equal(JSON.parse(r.stdout).format_validation,'not-run');r=run('--input',input,'--output',output);assert.equal(r.status,1);assert.deepEqual(await readFile(output),before);r=run('--input',input,'--output','C:/prohibited.esch2');assert.equal(r.status,1);await writeFile(input,JSON.stringify(fixture()).replace('"schema_version":1','"schema_version":1,"schema_version":1'));r=run('--input',input,'--output',join(dir,'duplicate.esch2'));assert.equal(r.status,1);assert.match(r.stderr,/Duplicate JSON key/);await writeFile(input,'{"schema_version":');r=run('--input',input,'--output',join(dir,'invalid.esch2'));assert.equal(r.status,1);}finally{await rm(dir,{recursive:true,force:true});}
});
