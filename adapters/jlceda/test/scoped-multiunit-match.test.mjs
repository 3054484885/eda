import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import {verifyScopedMultiunitSample} from '../build/scoped-multiunit-match.cjs';

function fixture() {
  const groups = [{unique_id:'multi-key',designator:'U1',device:'device',symbol:'symbol',units:[
    {primitive_id:'u-a',part_id:'A',pins:[{source_pin_id:'left',number:'01',name:'VCC'},{source_pin_id:'right',number:'1',name:''}]},
    {primitive_id:'u-b',part_id:'B',pins:[{source_pin_id:'left',number:'A1',name:'IO'}]},
  ]}];
  const components = [
    {primitiveId:'u-b',uniqueId:'multi-key',subPartName:'B',designator:'U1',component:{uuid:'device'}},
    {primitiveId:'single',uniqueId:'ordinary',designator:'R1',component:{uuid:'resistor'}},
    {primitiveId:'u-a',uniqueId:'multi-key',subPartName:'A',designator:'U1',component:{uuid:'device'}},
  ];
  const pins = [
    {primitive_id:'u-a',pins:[{primitiveId:'u-a-right',pinNumber:'1',pinName:''},{primitiveId:'u-a-left',pinNumber:'01',pinName:'VCC'}]},
    {primitive_id:'u-b',pins:[{primitiveId:'u-b-left',pinNumber:'A1',pinName:'IO'}]},
  ];
  const entry = {props:{'Unique ID':'multi-key',Designator:'U1',Device:'device',Symbol:'symbol'},pinInfoMap:{
    '01':{number:'01',name:'VCC',net:'VCC'},
    '1':{number:'1',name:'',net:''},
    A1:{number:'A1',name:'IO',net:'OUT',props:{'Pin Number':'A1'}},
  }};
  return [groups,components,pins,{'multi-key':entry, otherPage:{props:{Designator:'U2'}}}];
}

test('verifies disjoint physical pin strings without changing raw observations or requiring project-wide equality',()=>{
  const input=fixture(), original=structuredClone(input);
  assert.equal(verifyScopedMultiunitSample(...input),undefined);
  assert.deepEqual(input,original);
  // The owned renderer evaluates the serialized function, without Node imports or module-scope bindings.
  const invoke=vm.runInNewContext(`(input)=>(${verifyScopedMultiunitSample.toString()})(...JSON.parse(input))`);
  assert.equal(invoke(JSON.stringify(input)),undefined);
});

const cases = [
  ['an unexpected duplicate group', ([,cs])=>cs.push({...cs[1],primitiveId:'another-ordinary'}), /duplicate IDs differ/],
  ['one expected member absent', ([,cs])=>cs.pop(), /group sizes differ/],
  ['primitive reused by a different logical ID', ([,cs])=>cs[1].primitiveId='u-a', /duplicate host primitive/],
  ['wrong host uniqueId', ([,cs])=>cs[0].uniqueId='ordinary', /group sizes differ/],
  ['wrong host designator', ([,cs])=>cs[0].designator='U2', /host unit identity/],
  ['wrong host device', ([,cs])=>cs[0].component.uuid='other', /host unit identity/],
  ['wrong host subpart', ([,cs])=>cs[0].subPartName='b', /host unit identity/],
  ['duplicate source group', ([gs])=>gs.push(structuredClone(gs[0])), /duplicate source group/],
  ['duplicate source subpart', ([gs])=>gs[0].units[1].part_id='A', /duplicate source primitive or part/],
  ['a physical pin claimed by two subparts', ([gs])=>gs[0].units[1].pins[0].number='1', /must be disjoint/],
  ['duplicate host pin observation row', ([,,ps])=>ps.push(structuredClone(ps[1])), /duplicate host pin observation/],
  ['an extra host pin observation for an ordinary component', ([,,ps])=>ps.push({...ps[1],primitive_id:'single'}), /unexpected host pin observation/],
  ['missing pin observation', ([,,ps])=>ps.pop(), /unit pin counts differ/],
  ['a wrong pin owner prefix with the right suffix and number', ([,,ps])=>ps[1].pins[0].primitiveId='u-a-left', /host pin primitive ID/],
  ['a wrong pin suffix with the right prefix and number', ([,,ps])=>ps[1].pins[0].primitiveId='u-b-other', /host pin primitive ID/],
  ['an implied name in place of a reported empty name', ([,,ps])=>delete ps[0].pins[0].pinName, /host pin primitive ID/],
  ['numeric coercion or lost leading zero', ([,,ps])=>ps[0].pins[1].pinNumber=1, /host pin primitive ID/],
  ['duplicate observed pin primitive', ([,,ps])=>ps[0].pins[0].primitiveId='u-a-left', /duplicate host pin primitive/],
  ['missing ENET key despite an identical entry elsewhere', ([,,,en])=>{en.replacement=en['multi-key'];delete en['multi-key'];}, /ENET component for source group/],
  ['conflicting embedded ENET UID', ([,,,en])=>en['multi-key'].props['Unique ID']='other', /ENET component identity/],
  ['conflicting ENET symbol', ([,,,en])=>en['multi-key'].props.Symbol='other', /ENET component identity/],
  ['same ENET pin count with a different key', ([,,,en])=>{const p=en['multi-key'].pinInfoMap;p.A2=p.A1;delete p.A1;}, /ENET pin for source number/],
  ['wrong ENET pin number for the right key', ([,,,en])=>en['multi-key'].pinInfoMap.A1.number='a1', /ENET pin number, name or net/],
  ['wrong ENET pin name for the right key', ([,,,en])=>en['multi-key'].pinInfoMap['01'].name='VCC as exported', /ENET pin number, name or net/],
  ['numeric ENET pin number', ([,,,en])=>en['multi-key'].pinInfoMap['01'].number=1, /ENET pin number, name or net/],
  ['absent ENET net in place of explicit unconnected', ([,,,en])=>delete en['multi-key'].pinInfoMap['1'].net, /ENET pin number, name or net/],
  ['contradicting ENET pin property', ([,,,en])=>en['multi-key'].pinInfoMap.A1.props['Pin Number']='A2', /Pin Number property mismatch/],
];
for (const [name,change,error] of cases) test(`rejects ${name}`,()=>{
  const input=fixture();
  change(input);
  assert.throws(()=>verifyScopedMultiunitSample(...input),error);
});
