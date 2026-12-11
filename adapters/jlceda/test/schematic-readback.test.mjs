import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {generateSchematicSource} from '../build/schematic-source.js';
import {generateSchematicProject} from '../build/schematic-project.js';
import {readNativeSchematicPins,compareNativeSchematicToPlan,compareExportedSchematicToPlan} from '../build/schematic-readback.js';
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

function exported(p=plan){
 const atoms=generateSchematicSource(p).atoms,components={};
 for(const c of p.components){
  const designator=atoms.find(a=>a.doc_type==='SCH_PAGE'&&a.type==='ATTR'&&a.data.key==='Designator'&&a.data.value===c.designator);
  const props=Object.fromEntries(atoms.filter(a=>a.doc_type==='SCH_PAGE'&&a.type==='ATTR'&&a.data.parentId===designator.data.parentId).map(a=>[a.data.key,a.data.value]));
  const pinInfoMap=Object.fromEntries(p.symbols.find(s=>s.id===c.symbol).pins.map(pin=>[pin.number,{number:pin.number,name:pin.name,
   net:p.nets.find(n=>n.pins.some(ep=>ep.component===c.id&&ep.pin===pin.number)).name,props:{'Pin Number':pin.number}}]));
  components[props['Unique ID']]={props,pinInfoMap};
 }
 return {version:'2.0.0',components,designRule:{},differentialPair:{},netClass:{},equalLengthNetGroup:{}};
}
test('reconciles exported declarations by generated identity with order and plan variation',()=>{
 const varied=structuredClone(plan);varied.namespace+='-varied';varied.title='changed circuit';
 for(const c of varied.components){c.designator='J'+c.designator.slice(1);c.value+=' revised';c.x+=100;c.y+=50;}
 for(const n of varied.nets){n.name+=' revised';for(const path of n.paths)for(const point of path){point[0]+=100;point[1]+=50;}}
 for(const p of [plan,varied]){
  const data=exported(p);data.components=Object.fromEntries(Object.entries(data.components).reverse());
  for(const c of Object.values(data.components))c.pinInfoMap=Object.fromEntries(Object.entries(c.pinInfoMap).reverse());
  const report=compareExportedSchematicToPlan(JSON.stringify(data),p);
  assert.equal(report.state,'matching-candidate');assert.deepEqual(report.differences,[]);
  assert.equal(report.expected_pins,4);assert.equal(report.actual_pins,4);
  assert.equal(report.identity_basis,'generated-unique-id');assert.match(report.plan_sha256,/^[a-f0-9]{64}$/);
  assert.equal(report.persistence_verification,'not-run');assert.equal(report.electrical_verification,'not-run');
 }
});
test('keeps exact export mismatches including swapped designators and changed pin networks',()=>{
 const changes=[
  d=>{const [a,b]=Object.values(d.components);[a.props.Designator,b.props.Designator]=[b.props.Designator,a.props.Designator];},
  d=>{Object.values(d.components)[0].props.Value='wrong';},
  d=>{Object.values(d.components)[0].props.Symbol='wrong';},
  d=>{Object.values(d.components)[0].pinInfoMap['1'].name='wrong';},
  d=>{Object.values(d.components)[0].pinInfoMap['1'].net='wrong';},
  d=>{Object.values(d.components)[0].pinInfoMap['1'].net='';},
  d=>{delete Object.values(d.components)[0].pinInfoMap['1'];},
  d=>{const c=Object.values(d.components)[0];c.pinInfoMap['99']={...c.pinInfoMap['1'],number:'99',props:{'Pin Number':'99'}};delete c.pinInfoMap['1'];},
  d=>{const c=Object.values(d.components)[0];c.pinInfoMap['99']={...c.pinInfoMap['1'],number:'99',props:{'Pin Number':'99'}};},
  d=>{delete d.components[Object.keys(d.components)[0]];},
  d=>{const c=structuredClone(Object.values(d.components)[0]);c.props['Unique ID']='extra';d.components.extra=c;},
  d=>{delete Object.values(d.components)[0].props['Unique ID'];},
 ];
 for(const change of changes){const d=exported();change(d);const r=compareExportedSchematicToPlan(JSON.stringify(d),plan);assert.equal(r.state,'different');assert.ok(r.differences.length);}
 const d=exported();const [id]=Object.keys(d.components);d.components[id].pinInfoMap['1'].net='wrong';
 assert.deepEqual(compareExportedSchematicToPlan(JSON.stringify(d),plan).differences,[{component_id:id,pin_number:'1',field:'net-name',expected:'RETURN',actual:'wrong'}]);
});
test('invalid, unavailable and unknown exports never count as matching',()=>{
 const valid=JSON.stringify(exported());
 const inputs=['','{}','{"version":"unknown"}',valid.replace('"version":"2.0.0"','"version":"2.0.0","version":"2.0.0"'),valid.replace('"number":"1"','"number":"99"')];
 for(const input of inputs){const r=compareExportedSchematicToPlan(input,plan);assert.equal(r.state,'not-comparable');assert.ok(r.error);assert.equal(r.actual_pins,null);}
 const d=exported();Object.values(d.components)[0].props['Unique ID']='other';
 assert.equal(compareExportedSchematicToPlan(JSON.stringify(d),plan).state,'not-comparable');
 assert.throws(()=>compareExportedSchematicToPlan(valid,{...plan,components:[]}),/Array size/);
});
