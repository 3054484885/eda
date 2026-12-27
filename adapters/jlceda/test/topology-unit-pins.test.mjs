import test from 'node:test';
import assert from 'node:assert/strict';
import {checkTopologyUnitPins as check} from '../build/topology-unit-pins.js';

function fixture() {
  const projection={engineering_verified:false,export_source:{sha256:'a'.repeat(64)},components:[]};
  const net={raw_name:'GND',endpoints:[]};
  const observation={engineering_verified:false,nets:[net]};
  const units={engineering_verified:false,pin_to_pad_mapping:'unverified',missing:[],unmatched_nc:[],parts:[]};
  for(const [i,uid,n] of [[0,'u','1'],[1,'u','2'],[2,'v','1'],[3,'v','2']]) {
    const id='unit-'+i, selected=i<2, mapped=i!==2, part='section'+i, name='IN', blank=i===3;
    const source={atom_id:id}, source_part={atom_id:part}, pointer='/components/'+uid+'/pinInfoMap/'+n;
    const template={source:{atom_id:'p'},number:{value:n},name:{value:name}};
    const enet_pin={pointer,number:n,name,net:blank?'':'GND',sha256:projection.export_source.sha256};
    projection.components.push({primitive_id:id,source,source_part,selected,unique_id:{value:uid},
      designator:{value:uid},part_id:part,enet_component:{},pins:[{...structuredClone(template),enet_pin,
        state:mapped?'matched-pin':'unmapped-identity',intentional_nc:'not-verified'}]});
    units.parts.push({primitive_id:id,unique_id:uid,designator:uid,source:{...source},template_part:{...source_part},
      source_part_id:part,subpart_name:part,subpart_relation:'equal',unmatched_templates:[],identity_conflicts:[],
      pcb_source:{atom_id:'pcb-'+uid},pins:[{primitive_id:id+'-p',number:n,name,template,
        no_connected:blank,instance_nc:blank?[{value:'yes'}]:[],intentional_nc:'unknown',schematic:pointer,pcb:pointer,
        schematic_name:name,schematic_net:enet_pin.net,pcb_net:enet_pin.net,
        pads:(i===1?['a','b']:['a']).map(s=>({id:id+s,number:n,net:enet_pin.net}))}]});
    if(!blank) net.endpoints.push({component_id:uid,pin_id:n,source_pointer:pointer,
      membership:selected?'selected':'outside-selected-ids-export-only',
      source_mapping:mapped?{component_source:source,pin_source:template.source,selected}:null});
  }
  return [projection,observation,units];
}

test('join by exact unit, UID and pin preserves unresolved identity and multiple pads',()=>{
  const args=fixture();
  args[2].parts.reverse();
  const before=structuredClone(args), result=check(...args);
  assert.deepEqual(result.summary,{units:4,pins:4,blank:1,pads:5,endpoints:3,selected:2,
    external_mapped:0,export_only:1,pad_links:4,outside_topology:1});
  assert.deepEqual(result.links[1].pad_ids,['unit-1a','unit-1b']);
  assert.equal(result.links[2].membership,'outside-selected-ids-export-only');
  assert.equal(result.engineering_verified,false);
  assert.equal(result.intentional_nc,'unknown');
  assert.deepEqual(args,before);
});

for(const [label,mutate] of Object.entries({
  'missing outside unit':u=>u.parts.pop(),
  'duplicated unit':u=>u.parts.push(u.parts[0]),
  'missing selected pin':u=>u.parts[1].pins.pop(),
  'repeated logical pin number':u=>u.parts[1].pins[0].number='1',
  'wrong part':u=>u.parts[1].template_part.atom_id='section0',
  'wrong source atom':u=>u.parts[1].pins[0].template.source.atom_id='wrong',
  'wrong board pointer':u=>u.parts[2].pins[0].pcb='/other',
  'wrong board net':u=>u.parts[2].pins[0].pcb_net='GND ',
  'wrong pad net':u=>u.parts[1].pins[0].pads[1].net='VCC',
  'duplicate pad':u=>u.parts[1].pins[0].pads[1].id='unit-1a',
  'no pad':u=>u.parts[0].pins[0].pads=[],
  'unobserved NC':u=>u.parts[3].pins[0].instance_nc=[{value_missing:true}],
  'false NC':u=>u.parts[3].pins[0].intentional_nc='yes',
  'verified claim':u=>u.engineering_verified=true,
  'scope change':(u,n,p)=>p.export_source.sha256='b'.repeat(64),
  'missing selected endpoint':(u,n)=>n.endpoints.shift(),
  'duplicate endpoint':(u,n)=>n.endpoints.push(n.endpoints[1]),
  'wrong network':(u,n)=>n.raw_name='gnd',
  'promoted boundary':(u,n)=>n.endpoints[2].membership='external-mapped-page-pin',
  'altered locator':(u,n)=>n.endpoints[0].source_mapping.pin_source={atom_id:'q'},
})) test('reject '+label,()=>{
  const args=fixture();
  mutate(args[2],args[1].nets[0],args[0]);
  assert.throws(()=>check(...args),/Unit replay mismatch/);
});
