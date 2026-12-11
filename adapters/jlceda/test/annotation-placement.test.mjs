import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createAnnotationTask,applyAnnotationResult,runAnnotationKernel} from '../build/annotation-placement.js';
const fixture=JSON.parse(await readFile(new URL('../../../examples/jlceda/schematic-source-v1.json',import.meta.url),'utf8'));
const overlap=(a,b)=>a[0]<=b[2]&&b[0]<=a[2]&&a[1]<=b[3]&&b[1]<=a[3];
// Test oracle supplies serialized kernel result; real C++ integration is tested separately.
function oracle(t){const occupied=[...t.request.obstacles];return {schema_version:1,kind:'annotation-placement-result',state:'placed',placements:t.request.labels.map(l=>{const c=l.candidates.find(c=>!occupied.some(b=>overlap(c.box,b)));if(c)occupied.push(c.box);return {id:l.id,candidate_id:c?.id??null};})};}
test('generic annotation geometry preserves all electrical content and source input',()=>{
 const before=structuredClone(fixture),task=createAnnotationTask(fixture),r=oracle(task),a=applyAnnotationResult(task,r);
 assert.deepEqual(fixture,before);assert.deepEqual(a.plan.nets,fixture.nets);assert.deepEqual(a.plan.symbols,fixture.symbols);
 assert.equal(a.report.geometry,'estimated-font-bounds');assert.equal(a.report.native_graphics_verification,'not-run');
 for(let i=0;i<fixture.components.length;i++){const {annotations,...c}=a.plan.components[i];assert.deepEqual(c,fixture.components[i]);assert.ok(annotations);}
});
test('Unicode width, long strings and translated sources generate bounded non-overlapping choices',()=>{
 const p=structuredClone(fixture);p.components[0].value='电容 µF ⚡ '+ 'long '.repeat(40);
 const t=createAnnotationTask(p),r=oracle(t);assert.ok(t.request.labels[0].candidates[0].box[2]-t.request.labels[0].candidates[0].box[0]>2000);applyAnnotationResult(t,r);
});
test('tampered identity, candidate, state, null and extra field are rejected',()=>{
 const t=createAnnotationTask(fixture),base=oracle(t);
 for(const mutate of [r=>r.placements.reverse(),r=>r.placements[0].candidate_id='forged',r=>r.state='partial',r=>r.placements[0].candidate_id=null,r=>r.extra=true,r=>r.placements[0].extra=true]){const r=structuredClone(base);mutate(r);assert.throws(()=>applyAnnotationResult(t,r));}
});
test('unresolved placement fails before emission; controls and padded overflow are explicit failures',()=>{
 const t=createAnnotationTask(fixture);t.request.obstacles=[[-1000000,-1000000,1000000,1000000]];
 const r=oracle(t);r.state='partial';assert.throws(()=>applyAnnotationResult(t,r),/unresolved/);
 const p=structuredClone(fixture);p.components[0].value='line\nline';assert.throws(()=>createAnnotationTask(p),/unsupported/);
 const q=structuredClone(fixture);q.symbols[0].body[0]=[1000000,0];assert.throws(()=>createAnnotationTask(q),/bounds/);
});
test('kernel path rejects C drive before spawn',async()=>{await assert.rejects(()=>runAnnotationKernel('C:/wrong.exe',createAnnotationTask(fixture).request),/D: path/);});
test('visible long pin numbers reserve text space beyond the symbol body',()=>{
 const p=structuredClone(fixture),old=p.symbols[0].pins[0].number,number='1'.repeat(40);p.symbols[0].pins[0].number=number;
 for(const n of p.nets)for(const pin of n.pins)if(pin.pin===old)pin.pin=number;
 const t=createAnnotationTask(p);assert.ok(t.request.obstacles.some(b=>b[0]===76&&b[2]>=568));
 applyAnnotationResult(t,oracle(t));
 p.symbols[0].pins[0].number='bad\nnumber';for(const n of p.nets)for(const pin of n.pins)if(pin.pin===number)pin.pin='bad\nnumber';
 assert.throws(()=>createAnnotationTask(p),/unsupported/);
});
test('component property pairs stay together with unchanged text and fixed line spacing',()=>{
 const t=createAnnotationTask(fixture),a=applyAnnotationResult(t,oracle(t));
 assert.equal(t.request.labels.length,fixture.components.length);
 for(const c of a.plan.components){assert.equal(c.annotations.designator[1]-c.annotations.value[1],26);}
 // Auto layout replaces all explicit input offsets; they are neither preferences nor locks.
 const p=structuredClone(fixture);p.components[0].annotations={designator:[900,900],value:[-900,-900]};
 const task=createAnnotationTask(p),b=applyAnnotationResult(task,oracle(task));assert.equal(b.plan.components[0].annotations.designator[1]-b.plan.components[0].annotations.value[1],26);assert.deepEqual(p.components[0].annotations,{designator:[900,900],value:[-900,-900]});
});

test('left-side property group uses native right alignment at a common owner-facing anchor',()=>{
 const p=structuredClone(fixture);p.components[0].value='a much longer diagnostic value';
 const task=createAnnotationTask(p),offset=task.bindings[0].offsets[1];
 assert.deepEqual(offset.align,{designator:'RIGHT_MIDDLE',value:'RIGHT_MIDDLE'});
 assert.equal(offset.designator[0],offset.value[0]);
 const box=task.request.labels[0].candidates[1].box,owner=task.request.obstacles[0];
 assert.equal(owner[0]-box[2],16);
 // The shared anchor removes per-string width-based offsets. The reserved box remains estimated.
 assert.equal(offset.designator[0]+p.components[0].x,box[2]);
 assert.equal(offset.designator[1]-offset.value[1],26);
});

test('near lateral properties precede remote candidates without changing electrical geometry',()=>{
 const p=structuredClone(fixture);p.components[0].value='unqualified diagnostic value; identity unknown';
 const task=createAnnotationTask(p),owner=task.request.obstacles[0],first=task.request.labels[0].candidates[0];
 assert.equal(first.box[0]-owner[2],12);
 assert.ok(first.box[1]<p.components[0].y&&first.box[3]>p.components[0].y);
 // All four sides at the near gap precede the first far lateral attempt.
 const binding=task.bindings[0];
 const far=binding.offsets.findIndex(o=>o.designator[0]===owner[2]+40-p.components[0].x);
 assert.ok(far>6);
 const result=applyAnnotationResult(task,oracle(task));
 assert.deepEqual(result.plan.nets,p.nets);assert.deepEqual(result.plan.symbols,p.symbols);
 assert.equal(result.plan.components[0].value,p.components[0].value);
 assert.ok(task.request.labels.every(l=>l.candidates.length<=64));
});
