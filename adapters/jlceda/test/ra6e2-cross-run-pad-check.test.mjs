import test from 'node:test';
import assert from 'node:assert/strict';
import {compareModulePads} from '../build/ra6e2-cross-run-pad-check.js';

function fixture() {
  const components = ['U1','H2'].map((designator,i)=>{
    const atom_id=`component-${i}`;
    return {designator,atom_id,net:i===0?'GND':''};
  });
  const projection={components:components.map(({designator,atom_id,net})=>({
    comparisons:[{property:'Designator',export_value:designator}],state:'identity-matched',
    source_candidates:[{source:{atom_id}}],unnumbered_source_pads:[],orphan_declarations:[],
    endpoints:[{state:'exact-multiple-pads',number:'1',agreed_declared_net:net,
      physical_pads:['p1','p2'].map(local_pad_id=>({local_pad_id,state:'exact-declaration',
        number:{value:'1'},declarations:[{net_name:net}]}))}]}))};
  const capture={components:components.map(({designator,atom_id,net})=>({designator,component_primitive_id:atom_id,
    pads:['p2','p1'].map(local=>({primitive_id:atom_id+local,pad_number:'1',net}))}))};
  return {projection,capture};
}

test('counts separate physical pads without conflating empty net with null',()=>{
  const {projection,capture}=fixture();
  assert.deepEqual(compareModulePads(projection,capture),{U1:2,H2:2});
  capture.components[1].pads[0].net=null;
  assert.throws(()=>compareModulePads(projection,capture),/net mismatch/);
});

test('refuses duplicate host pads with equal total coverage and unresolved source declarations',()=>{
  const {projection,capture}=fixture();
  capture.components[0].pads[1]=capture.components[0].pads[0];
  assert.throws(()=>compareModulePads(projection,capture),/pad identity/);
  const other=fixture();
  other.projection.components[0].endpoints[0].physical_pads[0].declarations[0].net_name='wrong';
  assert.throws(()=>compareModulePads(other.projection,other.capture),/source pad declaration/);
});
