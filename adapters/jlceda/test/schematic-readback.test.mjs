import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {generateSchematicSource} from '../build/schematic-source.js';
import {generateSchematicProject} from '../build/schematic-project.js';
import {readNativeSchematicPins,compareNativeSchematicToPlan} from '../build/schematic-readback.js';
const plan=JSON.parse(await readFile(new URL('../../../examples/jlceda/schematic-source-v1.json',import.meta.url),'utf8'));
const edit=(source,fn)=>source.trimEnd().split('\n').map(line=>{const i=line.indexOf('||'),outer=JSON.parse(line.slice(0,i)),data=JSON.parse(line.slice(i+2,-1));fn(outer,data);return JSON.stringify(outer)+'||'+JSON.stringify(data)+'|\n';}).join('');
test('independently reconstructs native instance pins and geometric nets, including project page',()=>{
 const source=generateSchematicSource(plan).source,pins=readNativeSchematicPins(source);
 assert.equal(pins.length,4);assert.deepEqual(pins.map(p=>[p.designator,p.number,p.net]),[['X1','1','RETURN'],['X1','2','MIDDLE'],['X2','1','MIDDLE'],['X2','2','RETURN']]);
 for(const candidate of [source,generateSchematicProject(plan).files['sch/Schematic1/P1.esch2']])assert.deepEqual(compareNativeSchematicToPlan(candidate,plan),{state:'matching-candidate',pins:4,host_verification:'not-run',electrical_verification:'not-run'});
});
test('rejects electrically changed attributes even with valid source structure',()=>{
 const source=generateSchematicSource(plan).source;
 for(const [key,value]of [['NET','wrong'],['Pin Number','99'],['Pin Name','wrong'],['Pin Type','Power'],['Designator','U99']]){
  let done=false;const changed=edit(source,(_o,d)=>{if(!done&&d.key===key){d.value=value;done=true;}});
  assert.throws(()=>compareNativeSchematicToPlan(changed,plan));
 }
});
test('rejects disconnected pins, orphan lines, unknown poses and ambiguous source',()=>{
 const source=generateSchematicSource(plan).source;
 const edits=[(o,d)=>{if(o.type==='LINE'&&d.startX===120)d.startX=121;},(o,d)=>{if(o.type==='LINE')d.lineGroup='missing';},(o,d)=>{if(o.type==='COMPONENT')d.rotation=90;},(o,d)=>{if(o.type==='PIN')d.display=false;},(o,d)=>{if(o.type==='ATTR'&&d.key==='Pin Type')d.value='INPUT';},(o,d)=>{if(o.type==='LINE')d.endY+=1;},(o)=>{if(o.type==='WIRE')o.ticket=0;}];
 for(const fn of edits)assert.throws(()=>compareNativeSchematicToPlan(edit(source,fn),plan));
 assert.throws(()=>readNativeSchematicPins(source.replace('"ticket":1','"ticket":1,"ticket":1')),/Duplicate JSON/);
 assert.throws(()=>readNativeSchematicPins(source.replaceAll('\n','\r\n')),/LF/);
});
