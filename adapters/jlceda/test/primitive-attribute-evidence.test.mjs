import assert from 'node:assert/strict';
import test from 'node:test';
import {observePrimitiveAttributeEvidence} from '../build/primitive-attribute-evidence.js';

const uuid = 'e6a2528e624140759706b28dea1a71e6';
const file = {path:'sch/Schematic1/P1.esch2',sha256:'a'.repeat(64)};
function atom(type,id,line,data,deleted=false) {
  return {type,id,line,data,deleted,ticket:line,shell:{type,id,ticket:line}};
}
function fixture(attrs = {}, rows = []) {
  const owner = atom('COMPONENT','e101',10,{partId:'IO',attrs});
  const document = {doc_type:'SCH_PAGE',uuid,header:{},shell:{},start_line:1,atoms:[owner,...rows]};
  return observePrimitiveAttributeEvidence(document,owner,file);
}
function location(id,line,field) {
  return {path:file.path,sha256:file.sha256,document_uuid:uuid,document_type:'SCH_PAGE',atom_id:id,line,...(field?{field}:{})};
}

test('binds the raw claim and parent link to the same ATTR without borrowing from another primitive', () => {
  const fields = fixture({Symbol:'symbol-inline'}, [
    atom('ATTR','e202',21,{parentId:'other-owner',key:'Unique ID',value:'another-logical-component'}),
    atom('ATTR','e203',22,{parentId:'e101',key:'Unique ID',value:'logical-u1'}),
    atom('ATTR','e204',23,{parentId:'e101',key:'Footprint',value:'old-footprint'},true),
    atom('ATTR','e205',24,{parentId:'e101',key:'Designator',value:'U1'}),
  ]);
  assert.deepEqual(fields.source, location('e101',10));
  assert.equal(fields.part_id,'IO');
  assert.equal(fields.fields['Unique ID'].state,'explicit');
  assert.deepEqual(fields.fields['Unique ID'].claims,[{
    value:'logical-u1',source:location('e203',22,'/value'),
    parent_link:{value:'e101',source:location('e203',22,'/parentId')},
  }]);
  assert.equal(fields.fields.Designator.state,'explicit');
  assert.deepEqual(fields.fields.Symbol.claims,[{value:'symbol-inline',source:location('e101',10,'/attrs/Symbol'),parent_link:null}]);
  assert.equal(fields.fields.Footprint.state,'missing');
  assert.deepEqual(fields.fields.Footprint.claims,[]);
});

test('retains multiple declarations as ambiguous even when their values agree', () => {
  const {fields} = fixture({Device:'same-device'}, [
    atom('ATTR','e210',25,{parentId:'e101',key:'Device',value:'same-device'}),
    atom('ATTR','e211',26,{parentId:'e101',key:'Device',value:'same-device'}),
  ]);
  assert.equal(fields.Device.state,'ambiguous');
  assert.equal(fields.Device.claims.length,3);
  assert.deepEqual(new Set(fields.Device.claims.map(c=>c.source.atom_id)),new Set(['e101','e210','e211']));
  assert.ok(fields.Device.claims.every(c=>c.value==='same-device'));
});

test('keeps empty and non-string declarations as invalid claims instead of treating them as missing', () => {
  const {fields} = fixture({Symbol:'',Footprint:17});
  assert.equal(fields.Symbol.state,'invalid');
  assert.deepEqual(fields.Symbol.claims.map(c=>c.value),['']);
  assert.equal(fields.Footprint.state,'invalid');
  assert.deepEqual(fields.Footprint.claims.map(c=>c.value),[17]);
  assert.equal(fields.Device.state,'missing');
  assert.deepEqual(fields.Device.claims,[]);
});

test('rejects a detached owner and an active duplicate owner with the same atom ID', () => {
  const owner = atom('COMPONENT','e101',10,{partId:'IO'});
  const duplicate = atom('COMPONENT','e101',11,{partId:'Power'});
  const page = {doc_type:'SCH_PAGE',uuid,header:{},shell:{},start_line:1,atoms:[owner]};
  assert.throws(()=>observePrimitiveAttributeEvidence(page,duplicate,file),/one active COMPONENT/);
  assert.throws(()=>observePrimitiveAttributeEvidence({...page,atoms:[owner,duplicate]},owner,file),/one active COMPONENT/);
});
