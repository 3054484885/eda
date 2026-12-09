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
  assert.equal(r.components[0].instance_pin_attributes.length,0);
  assert.equal(r.components[0].instance_pins.length,0);
  assert.equal(r.unresolved_instance_attributes[0].attribute.association,'unknown');
  assert.equal(r.unresolved_instance_attributes[0].resolution,'unresolved');
});

const symbol=(uuid,pins)=>[head('SYMBOL',uuid),atom('PART','P.1',1,{}),...pins.flatMap((pin,i)=>[
  atom('PIN',pin,2,{partId:'P.1'}),attr('num'+i,pin,'Pin Number',String(i+1)),attr('name'+i,pin,'Pin Name','default'+i)])];
const component=(id,sym)=>[atom('COMPONENT',id,3,{partId:'P.1'}),attr('sym-'+id,id,'Symbol',sym)];

test('does not attach ambiguous concatenations to either overlapping component',()=>{
  const r=inspectNativeSchematicV2(encode([...symbol('s1',['pin-1']),...symbol('s2',['1']),head('SCH_PAGE','page'),
    ...component('c','s1'),...component('c-pin','s2'),attr('nc','c-pin-1','NO_CONNECT','yes')]));
  assert.ok(r.components.every(c=>c.instance_pins.length===0&&c.instance_pin_attributes.length===0));
  const unresolved=r.unresolved_instance_attributes[0];
  assert.equal(unresolved.resolution,'ambiguous');
  assert.equal(unresolved.attribute.association,'unknown');
  assert.deepEqual(unresolved.candidate_instance_pins.map(c=>[c.component_id,c.pin_id]),[['c','pin-1'],['c-pin','1']]);
});

test('matches complete hyphenated identities, groups attributes and separates default scope',()=>{
  const r=inspectNativeSchematicV2(encode([...symbol('s',['p-in']),head('SCH_PAGE','page'),...component('c-1','s'),
    attr('nc','c-1-p-in','NO_CONNECT','1'),attr('override','c-1-p-in','Pin Name','instance-name')]));
  const pin=r.components[0].instance_pins[0];
  assert.equal(r.components[0].instance_pins.length,1);
  assert.equal(pin.instance_attributes.length,2);
  assert.equal(pin.name.value,'default0');
  assert.equal(pin.field_scope,'symbol-pin-default');
  assert.deepEqual(pin.overlapping_attribute_keys,['Pin Name']);
  assert.equal(pin.instance_attributes[1].value,'instance-name');
  assert.equal(pin.attributes.some(a=>a.key==='NO_CONNECT'),false);
  assert.equal(pin.no_connect,'yes');
});

test('does not infer NC from negative, missing or unrecognized instance values',()=>{
  for(const value of ['no','0','YES',true,1,null,undefined]){
    const nc=attr('nc','c-pin','NO_CONNECT',value);
    if(value===undefined)delete nc.payload.value;
    const r=inspectNativeSchematicV2(encode([...symbol('s',['pin']),head('SCH_PAGE','page'),...component('c','s'),nc]));
    assert.equal(r.components[0].instance_pins[0].no_connect,'unknown');
    assert.equal(r.components[0].instance_pins[0].instance_attributes[0].value_state,value===undefined?'missing':'present');
  }
});

test('symbol NC defaults do not become instance NC observations',()=>{
  const r=inspectNativeSchematicV2(encode([...symbol('s',['pin']),attr('default-nc','pin','NO_CONNECT','yes'),
    head('SCH_PAGE','page'),...component('c','s'),attr('name','c-pin','Pin Name','x')]));
  assert.equal(r.components[0].instance_pins[0].no_connect,'absent');
});

test('does not associate unresolved symbols or a pin in another PART',()=>{
  for(const sym of ['missing','s']){
    const rows=[...symbol('s',['pin']),atom('PART','P.2',3,{}),head('SCH_PAGE','page'),
      atom('COMPONENT','c',3,{partId:'P.2'}),attr('sym','c','Symbol',sym),attr('nc','c-pin','NO_CONNECT','yes')];
    const r=inspectNativeSchematicV2(encode(rows));
    assert.equal(r.components[0].instance_pins.length,0);
    assert.equal(r.unresolved_instance_attributes[0].resolution,'unresolved');
  }
});

test('exact direct owner wins and page-local candidates cannot collide across pages',()=>{
  const r=inspectNativeSchematicV2(encode([...symbol('s',['pin']),head('SCH_PAGE','p1'),...component('c','s'),
    atom('WIRE','c-pin',4,{}),attr('direct','c-pin','NO_CONNECT','yes'),
    head('SCH_PAGE','p2'),...component('c','s'),attr('nc','c-pin','NO_CONNECT','yes')]));
  assert.equal(r.components[0].instance_pins.length,0);
  assert.equal(r.components[1].instance_pins.length,1);
  assert.equal(r.unresolved_instance_attributes.length,0);
});

test('rejects repeated keys even for unresolved parents',()=>{
  assert.throws(()=>inspectNativeSchematicV2(encode([head('SCH_PAGE','p'),
    attr('a','unknown-pin','NO_CONNECT','yes'),attr('b','unknown-pin','NO_CONNECT','1')])),/Duplicate native attribute key/);
});

test('bounds the component times symbol-pin expansion before returning an inventory',()=>{
  const rows=[...symbol('s',Array.from({length:450},(_,i)=>'pin'+i)),head('SCH_PAGE','p'),
    ...Array.from({length:450},(_,i)=>component('c'+i,'s')).flat()];
  assert.throws(()=>inspectNativeSchematicV2(encode(rows)),/instance pin candidate budget exceeded/);
});
