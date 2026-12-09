import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectNativeSchematicV2} from '../build/native-schematic-inventory-v2.js';

const atom=(type,id,ticket,payload)=>({outer:{type,id,ticket},payload});
const head=(type,uuid)=>({outer:{type:'DOCHEAD'},payload:{docType:type,uuid,client:'client-1'}});
const attr=(id,parent,key,value)=>atom('ATTR',id,4,{parentId:parent,key,value});
const encode=rows=>rows.map(r=>JSON.stringify(r.outer)+'||'+JSON.stringify(r.payload)+'|\n').join('');

test('associates compound instance-pin attributes and preserves NC as an observation',()=>{
  const rows=[head('SYMBOL','sym'),atom('META','meta',1,{docType:2}),atom('PART','P.1',2,{}),atom('PIN','pin-1',3,{partId:'P.1'}),
    attr('pn','pin-1','Pin Number','1'),attr('pt','pin-1','Pin Type','Power'),
    head('SCH_PAGE','page'),atom('COMPONENT','c1',5,{partId:'P.1'}),attr('s','c1','Symbol','sym'),attr('nc','c1-pin-1','NO_CONNECT','yes')];
  const r=inspectNativeSchematicV2(encode(rows)),c=r.components[0];
  assert.equal(r.profile_id,'jlceda-native-static-inventory-v2');
  assert.equal(c.instance_pin_attributes.length,1);
  assert.equal(c.instance_pins.length,1);
  assert.deepEqual([c.instance_pins[0].instance_parent_id,c.instance_pins[0].no_connect,c.instance_pins[0].instance_attribute_state],['c1-pin-1','yes','observed']);
  assert.equal(r.network_membership,'unknown');
  assert.equal(r.engineering_verification,'not-run');
});

test('does not invent instance-pin resolution for an unknown compound parent',()=>{
  const rows=[head('SYMBOL','sym'),atom('META','meta',1,{docType:2}),atom('PART','P.1',2,{}),atom('PIN','pin-1',3,{partId:'P.1'}),
    head('SCH_PAGE','page'),atom('COMPONENT','c1',5,{partId:'P.1'}),attr('s','c1','Symbol','sym'),attr('bad','c1-missing','NO_CONNECT','yes')];
  const r=inspectNativeSchematicV2(encode(rows));
  assert.equal(r.components[0].instance_pin_attributes.length,1);
  assert.equal(r.components[0].instance_pins.length,0);
  assert.equal(r.components[0].instance_pin_attributes[0].association,'instance-pin');
});
