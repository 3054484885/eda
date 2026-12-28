import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {deriveScopedTopologyCandidate} from '../build/scoped-topology-candidate.js';
const sourceSha='a'.repeat(64), enetSha='b'.repeat(64), project='c'.repeat(16), topoSha='d'.repeat(64);
const canonical=value=>Array.isArray(value)?`[${value.map(canonical).join(',')}]`:value&&typeof value==='object'?`{${Object.keys(value).sort().map(k=>`${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`:JSON.stringify(value);
const pin=(number,net)=>({number:{value:number},name:{value:'P'+number},source:{path:'sch/P1.esch2',sha256:sourceSha,document_uuid:'symbol',document_type:'SYMBOL',atom_id:'s'+number,line:Number(number)||1},state:'matched-pin',enet_pin:{number,name:'P'+number,net},network_state:net?'reported-network':'unconnected-reported'});
const component=(logical,primitive,nums)=>({unique_id:{value:logical},designator:{value:logical==='u1'?'U1':'H2'},primitive_id:primitive,selected:true,identity_state:'matched-identity',pin_coverage:'exact',source:{atom_id:primitive},source_part:{atom_id:'part-'+primitive},enet_component:{pointer:'/components/'+logical},pins:nums.map(([n,net])=>pin(n,net))});
function base(){const x={projection:{kind:'jlceda-scoped-source-endpoint-projection',scope:'explicit-selection',engineering_verified:false,source:{sha256:sourceSha,path:'sch/P1.esch2'},export_source:{project_uuid:project,sha256:enetSha,bytes:100},coverage:{selected_unresolved_primitive_count:0},components:[component('u1','a1',[['1','SIG'],['3','GND']]),component('h2','b1',[['2','SIG']])],nets:[{raw_name:'SIG',state:'internal-interconnect',endpoints:[{component_id:'u1',pin_id:'1',membership:'selected'},{component_id:'h2',pin_id:'2',membership:'selected'}]},{raw_name:'GND',state:'external-endpoints',endpoints:[{component_id:'u1',pin_id:'3',membership:'selected'},{component_id:'external',pin_id:'9',membership:'external-mapped-page-pin',source_pointer:'/nets/1/pins/1',sha256:enetSha,source_mapping:{component_source:{path:'sch/P1.esch2',sha256:sourceSha,document_uuid:'page',document_type:'SCH_PAGE',atom_id:'external'},pin_source:{path:'sch/P1.esch2',sha256:sourceSha,document_uuid:'page',document_type:'SCH_PAGE',atom_id:'pin9'}}}]}]},binding:{project_uuid:project,source_revision:'rev-1',source_page_sha256:sourceSha,enet_sha256:enetSha,enet_scope:'one-emitted-enet-export',design_wide_coverage:'unverified'},primitive_ids:['a1','b1'],logical_ids:['u1','h2'],source_locators:[{primitive_id:'a1',revision:'rev-1',coverage:'exact',locator:{path:'sch/P1.esch2',sha256:sourceSha,document_uuid:'page',document_type:'SCH_PAGE',atom_id:'a1',line:1}},{primitive_id:'b1',revision:'rev-1',coverage:'exact',locator:{path:'sch/P1.esch2',sha256:sourceSha,document_uuid:'page',document_type:'SCH_PAGE',atom_id:'b1',line:2}}],footprint_mapping:[{primitive_id:'a1',revision:'rev-1',state:'matching-declaration-only',footprint_id:'fp-u1'},{primitive_id:'b1',revision:'rev-1',state:'derived',footprint_id:'fp-h2'}],coverage_state:'emitted-only',topology:{project_uuid:project,enet_sha256:enetSha,digest:'',internal_nets:[{raw_name:'SIG',endpoints:[{component_id:'u1',pin_id:'1'},{component_id:'h2',pin_id:'2'}]}],boundary_nets:[{raw_name:'GND',endpoints:[{component_id:'u1',pin_id:'3'},{component_id:'external',pin_id:'9'}]}]}};const t=x.topology;t.digest=createHash('sha256').update(canonical({project_uuid:t.project_uuid,enet_sha256:t.enet_sha256,internal_nets:t.internal_nets,boundary_nets:t.boundary_nets})).digest('hex');return x;}
test('derives emitted-only topology candidate and retains blocked scope',()=>{const out=deriveScopedTopologyCandidate(base());assert.equal(out.state,'candidate');assert.equal(out.engineering_verified,false);assert.equal(out.identity.design_wide_coverage,'unverified');assert.equal(out.assessment.scope,'emitted-only');assert.equal(out.assessment.topology,'consistent-with-emitted-enet');assert.equal(out.gate.state,'blocked');assert.equal(out.gate.source_locator,'passed');assert.equal(out.gate.footprint_mapping,'blocked');assert.equal(out.gate.coverage,'blocked');assert.equal(out.coverage.internal_net_count,1);assert.equal(out.coverage.boundary_net_count,1);});
test('rejects engineering verified projection',()=>{const x=base();x.projection.engineering_verified=true;assert.throws(()=>deriveScopedTopologyCandidate(x),/observation-only/);});
test('rejects revision mismatch',()=>{const x=base();x.binding.source_revision='';assert.throws(()=>deriveScopedTopologyCandidate(x),/revision/);});
test('rejects partial primitive selection',()=>{const x=base();x.primitive_ids=['a1'];assert.throws(()=>deriveScopedTopologyCandidate(x),/selected primitive set/);});
test('rejects topology identity mismatch',()=>{const x=base();x.topology.enet_sha256='e'.repeat(64);assert.throws(()=>deriveScopedTopologyCandidate(x),/topology identity/);});
test('rejects missing internal net',()=>{const x=base();x.topology.internal_nets=[];x.topology.digest=createHash('sha256').update(canonical({project_uuid:x.topology.project_uuid,enet_sha256:x.topology.enet_sha256,internal_nets:x.topology.internal_nets,boundary_nets:x.topology.boundary_nets})).digest('hex');assert.throws(()=>deriveScopedTopologyCandidate(x),/no internal interconnect observed/);});

test('retains missing and derived footprint mappings as blocked candidate',()=>{const x=base();x.footprint_mapping=[{primitive_id:'a1',revision:'rev-1',state:'missing'},{primitive_id:'b1',revision:'rev-1',state:'derived',footprint_id:'fp-h2'}];const out=deriveScopedTopologyCandidate(x);assert.equal(out.state,'candidate');assert.equal(out.engineering_verified,false);assert.equal(out.gate.state,'blocked');assert.equal(out.footprint_mapping[0].state,'missing');});
test('blocks incomplete source locator coverage',()=>{const x=base();x.source_locators=[{primitive_id:'a1',revision:'rev-1',coverage:'partial'}];const out=deriveScopedTopologyCandidate(x);assert.equal(out.gate.source_locator,'blocked');assert.equal(out.gate.state,'blocked');});

test('rejects duplicate source locator and footprint rows',()=>{for(const field of ['source_locators','footprint_mapping']){const x=base();x[field].push({...x[field][0]});assert.throws(()=>deriveScopedTopologyCandidate(x),/duplicate primitive rows/);}});
test('rejects extra locator and footprint primitive rows',()=>{for(const field of ['source_locators','footprint_mapping']){const x=base();x[field].push({...x[field][0],primitive_id:'not-selected'});assert.throws(()=>deriveScopedTopologyCandidate(x),/extra primitive row/);}});
test('blocks locator path, document, atom and line mismatches',()=>{for(const mutate of [r=>r.locator.path='sch/other.esch2',r=>r.locator.document_uuid='',r=>r.locator.atom_id='wrong',r=>r.locator.line=0]){const x=base();mutate(x.source_locators[0]);const out=deriveScopedTopologyCandidate(x);assert.equal(out.gate.source_locator,'blocked');}});
test('blocks source revision mismatch and footprint revision mismatch',()=>{const x=base();x.source_locators[0].revision='old-rev';x.footprint_mapping[0].revision='old-rev';const out=deriveScopedTopologyCandidate(x);assert.equal(out.gate.source_locator,'blocked');assert.equal(out.gate.footprint_mapping,'blocked');});
test('verified footprint mapping requires same-revision source locator',()=>{const x=base();for(const row of x.footprint_mapping){row.state='verified-source';row.revision='rev-1';row.source_locator={path:'sch/P1.esch2',sha256:sourceSha,document_uuid:'device-'+row.primitive_id,document_type:'DEVICE',atom_id:'META',line:1};}const out=deriveScopedTopologyCandidate(x);assert.equal(out.gate.footprint_mapping,'blocked');assert.equal(out.gate.state,'blocked');});

test('rejects duplicate selected projection primitive IDs despite matching list length',()=>{const x=base();x.projection.components[1]={...x.projection.components[1],primitive_id:'a1'};assert.throws(()=>deriveScopedTopologyCandidate(x),/selected primitive set/);});
test('rejects boundary endpoint missing from projected network membership',()=>{const x=base();x.projection.nets[1].endpoints=x.projection.nets[1].endpoints.slice(0,1);assert.throws(()=>deriveScopedTopologyCandidate(x),/absent, partial, ambiguous, or inconsistent/);});
test('rejects projected selected endpoint classified as external',()=>{const x=base();x.projection.nets[0].endpoints[0].membership='outside-selected-ids-export-only';assert.throws(()=>deriveScopedTopologyCandidate(x),/conflicts with selected scope/);});
test('caller coverage flags alone cannot assert design-wide scope',()=>{const x=base();x.coverage_state='design-wide-verified';x.binding.design_wide_coverage='verified';const out=deriveScopedTopologyCandidate(x);assert.equal(out.gate.coverage,'blocked');assert.equal(out.coverage.design_wide_coverage,'unverified');assert.equal(out.assessment.scope,'emitted-only');});
test('coverage evidence digest and whole-project inventory are required',()=>{const x=base();x.coverage_state='design-wide-verified';x.binding.design_wide_coverage='verified';x.coverage_evidence={kind:'complete-project-inventory',project_uuid:project,source_revision:'rev-1',root_sha256:'1'.repeat(64),inventory_sha256:'2'.repeat(64),page_count:1,pages:[{path:'sch/P1.esch2',sha256:sourceSha,document_uuid:'page',document_type:'SCH_PAGE'}],hierarchy_complete:true,netlist_scope:'all-project-documents',digest:'0'.repeat(64)};const out=deriveScopedTopologyCandidate(x);assert.equal(out.gate.coverage,'blocked');assert.equal(out.assessment.scope,'emitted-only');});
test('valid inventory coverage digest is necessary but selected scope remains review-gated',()=>{const x=base();x.coverage_state='design-wide-verified';x.binding.design_wide_coverage='verified';x.coverage_evidence={kind:'complete-project-inventory',project_uuid:project,source_revision:'rev-1',root_sha256:'1'.repeat(64),inventory_sha256:'2'.repeat(64),page_count:1,pages:[{path:'sch/P1.esch2',sha256:sourceSha,document_uuid:'page',document_type:'SCH_PAGE'}],hierarchy_complete:true,netlist_scope:'all-project-documents'};const payload={...x.coverage_evidence};x.coverage_evidence.digest=createHash('sha256').update(canonical(payload)).digest('hex');const out=deriveScopedTopologyCandidate(x);assert.equal(out.gate.coverage,'blocked');assert.equal(out.gate.state,'blocked');assert.equal(out.assessment.scope,'emitted-only');assert.equal(out.coverage.design_wide_coverage,'unverified');});
test('verified footprint must bind exact source META claim namespace, object and revision',()=>{
  const x=base();
  for (const c of x.projection.components) {
    const id=c.primitive_id;
    c.footprint={value:'fp-'+id};
    c.device_footprint={value:'fp-'+id,source:{path:'sch/P1.esch2',sha256:sourceSha,
      document_uuid:'device-'+id,document_type:'DEVICE',atom_id:'META',line:1,field:'/attributes/Footprint'}};
  }
  for (const row of x.footprint_mapping) {
    row.state='verified-source';
    row.revision='rev-1';
    row.footprint_id='fp-'+row.primitive_id;
    row.namespace_id='device-'+row.primitive_id;
    row.source_object_id=row.footprint_id;
    row.source_locator={path:'sch/P1.esch2',sha256:sourceSha,document_uuid:row.namespace_id,
      document_type:'DEVICE',atom_id:'META',line:1,field:'/attributes/Footprint'};
  }
  x.source_locators.reverse();
  assert.equal(deriveScopedTopologyCandidate(x).gate.footprint_mapping,'passed');
  for (const mutate of [
    input=>input.footprint_mapping[0].namespace_id='wrong-namespace',
    input=>delete input.footprint_mapping[0].source_locator,
    input=>input.source_locators[1].revision='old-rev',
  ]) {
    const input=structuredClone(x);
    mutate(input);
    assert.equal(deriveScopedTopologyCandidate(input).gate.footprint_mapping,'blocked');
  }
  const missing=structuredClone(x);
  missing.source_locators.pop();
  const out=deriveScopedTopologyCandidate(missing);
  assert.deepEqual(out.source_locators[0],{primitive_id:'a1',coverage:'unknown'});
  assert.equal(out.gate.source_locator,'blocked');
  assert.equal(out.gate.footprint_mapping,'blocked');
  x.footprint_mapping.shift();
  const withoutFootprint=deriveScopedTopologyCandidate(x);
  assert.deepEqual(withoutFootprint.footprint_mapping[0],{primitive_id:'a1',state:'missing'});
  assert.equal(withoutFootprint.gate.footprint_mapping,'blocked');
});

test('selection failures precede locator failures and keep the original rejection order',()=>{
  const x=base();
  const rejects=message=>assert.throws(()=>deriveScopedTopologyCandidate(x),
    {message:'Topology candidate rejected: '+message});
  const extra={primitive_id:'outside'};
  x.source_locators.push(extra,extra);
  x.footprint_mapping.push(x.footprint_mapping[0]);
  x.projection.components.push({...component('u1','a2',[]),pin_coverage:'partial'});
  x.logical_ids.push('outside');
  x.projection.coverage.selected_unresolved_primitive_count=1;
  rejects('selected primitive set differs from binding');
  x.primitive_ids.push('a2');
  rejects('selected primitive has unresolved identity or pin coverage');
  x.projection.coverage.selected_unresolved_primitive_count=0;
  rejects('logical component set differs from binding');
  x.logical_ids.pop();
  rejects('selected component is not exact');
  x.projection.components.pop();
  x.primitive_ids.pop();
  rejects('source_locators contains duplicate primitive rows');
  x.source_locators.pop();
  rejects('source_locators contains extra primitive row');
  x.source_locators.pop();
  rejects('footprint_mapping contains duplicate primitive rows');
});

test('groups multiple selected primitives under one logical component',()=>{
  const x=base();
  for (const [primitive,line] of [['a2',3],['a3',4],['a4',5]]) {
    x.projection.components.push(component('u1',primitive,[['1','SIG'],['3','GND']]));
    x.primitive_ids.push(primitive);
    x.source_locators.push({primitive_id:primitive,revision:'rev-1',coverage:'exact',locator:{path:'sch/P1.esch2',sha256:sourceSha,document_uuid:'page',document_type:'SCH_PAGE',atom_id:primitive,line}});
    x.footprint_mapping.push({primitive_id:primitive,revision:'rev-1',state:'matching-declaration-only',footprint_id:'fp-'+primitive});
  }
  x.logical_ids.reverse();
  x.primitive_ids.reverse();
  const out=deriveScopedTopologyCandidate(x);
  assert.equal(out.state,'candidate');
  assert.equal(out.coverage.selected_primitive_count,5);
  assert.equal(out.coverage.selected_logical_count,2);
  assert.deepEqual(out.components.map(c=>[c.logical_id,c.primitive_ids]),[
    ['h2',['b1']], ['u1',['a1','a2','a3','a4']],
  ]);
  assert.deepEqual(out.source_locators.map(row=>row.primitive_id),x.primitive_ids);
  assert.deepEqual(out.footprint_mapping.map(row=>row.primitive_id),x.primitive_ids);
  const u=out.components[1];
  assert.deepEqual(u.units.map(unit=>unit.primitive_id),u.primitive_ids);
  assert.deepEqual(u.pins.map(pin=>pin.primitive_id),u.primitive_ids.flatMap(id=>[id,id]));
  assert.equal(u.source.atom_id,'a1');
});

test('rejects a selected primitive whose logical identity is outside the binding',()=>{
  const x=base();
  x.projection.components.push(component('u3','a2',[['1','SIG']]));
  x.primitive_ids.push('a2');
  x.source_locators.push({primitive_id:'a2',revision:'rev-1',coverage:'exact',locator:{path:'sch/P1.esch2',sha256:sourceSha,document_uuid:'page',document_type:'SCH_PAGE',atom_id:'a2',line:3}});
  x.footprint_mapping.push({primitive_id:'a2',revision:'rev-1',state:'matching-declaration-only',footprint_id:'fp-a2'});
  assert.throws(()=>deriveScopedTopologyCandidate(x),/logical component set differs from binding/);
});

test('preserves all unit pin rows and per-unit provenance for 49 plus 20 pins',()=>{
  const x=base();
  const u1=x.projection.components[0];
  const makePins=(start,count)=>Array.from({length:count},(_,i)=>{
    const n=String(start+i), net=n==='1'?'SIG':n==='3'?'GND':'';
    return pin(n,net);
  });
  const unitDefs=[['a1',1,4],['a2',5,29],['a3',34,12],['a4',46,4]];
  x.projection.components=x.projection.components.filter(c=>c.primitive_id!=='a1'&&c.primitive_id!=='b1');
  for(const [primitive,start,count] of unitDefs){
    const c=component('u1',primitive,[]); c.pins=makePins(start,count); x.projection.components.push(c);
    if(primitive!=='a1'){
      x.primitive_ids.push(primitive);
      x.source_locators.push({primitive_id:primitive,revision:'rev-1',coverage:'exact',locator:{path:'sch/P1.esch2',sha256:sourceSha,document_uuid:'page',document_type:'SCH_PAGE',atom_id:primitive,line:start}});
      x.footprint_mapping.push({primitive_id:primitive,revision:'rev-1',state:'matching-declaration-only',footprint_id:'fp-'+primitive});
    }
  }
  const h2=component('h2','b1',[]); h2.pins=makePins(1,20); x.projection.components.push(h2);
  const out=deriveScopedTopologyCandidate(x);
  const u=out.components.find(c=>c.logical_id==='u1'), h=out.components.find(c=>c.logical_id==='h2');
  assert.equal(u.pins.length,49); assert.equal(h.pins.length,20); assert.equal(u.pins.length+h.pins.length,69);
  assert.deepEqual(u.units.map(unit=>unit.primitive_id),['a1','a2','a3','a4']);
  assert.deepEqual(new Set(u.pins.map(row=>row.primitive_id)),new Set(['a1','a2','a3','a4']));
  assert.equal(u.pins.filter(row=>row.source).length,49);
  assert.equal(out.coverage.selected_primitive_count,5); assert.equal(out.coverage.selected_logical_count,2);
});

test('duplicate pin numbers across units are preserved and block review gate',()=>{
  const x=base();
  const duplicate=component('u1','a2',[['1','SIG']]);
  x.projection.components.push(duplicate); x.primitive_ids.push('a2');
  x.source_locators.push({primitive_id:'a2',revision:'rev-1',coverage:'exact',locator:{path:'sch/P1.esch2',sha256:sourceSha,document_uuid:'page',document_type:'SCH_PAGE',atom_id:'a2',line:3}});
  x.footprint_mapping.push({primitive_id:'a2',revision:'rev-1',state:'matching-declaration-only',footprint_id:'fp-a2'});
  const out=deriveScopedTopologyCandidate(x), u=out.components.find(c=>c.logical_id==='u1');
  assert.equal(out.state,'candidate'); assert.equal(out.engineering_verified,false); assert.equal(out.gate.state,'blocked');
  assert.equal(out.conflicts[0].kind,'duplicate-logical-pin-number');
  assert.equal(u.pins.filter(row=>row.number==='1').length,2);
  assert.ok(u.pins.filter(row=>row.number==='1').every(row=>row.identity_conflict==='duplicate-logical-pin-number'));
});

test('rejects incomplete multiunit selection when an unselected unit shares selected logical identity',()=>{
  const x=base();
  const omitted=component('u1','a2',[['4','']]); omitted.selected=false;
  x.projection.components.push(omitted);
  assert.throws(()=>deriveScopedTopologyCandidate(x),/partial logical component unit selection/);
});
test('rejects empty names when topology and projection labels are both empty',()=>{
 for(const kind of ['internal_nets','boundary_nets']){
  const x=base();
  x.topology[kind][0].raw_name='';
  const state=kind==='internal_nets'?'internal-interconnect':'external-endpoints';
  x.projection.nets.find(n=>n.state===state).raw_name='';
  const t=x.topology;
  t.digest=createHash('sha256').update(canonical({project_uuid:t.project_uuid,enet_sha256:t.enet_sha256,internal_nets:t.internal_nets,boundary_nets:t.boundary_nets})).digest('hex');
  assert.throws(()=>deriveScopedTopologyCandidate(x),/net name is empty/);
 }
});

test('unknown membership remains unknown beside valid internal and boundary nets',()=>{
 const x=base();
 x.projection.components[0].pins.push(pin('4','MYSTERY'));
 x.projection.nets.push({raw_name:'MYSTERY',state:'unknown-membership',endpoints:[{component_id:'u1',pin_id:'4',membership:'selected'}]});
 const out=deriveScopedTopologyCandidate(x);
 assert.equal(out.nets.find(n=>n.raw_name==='SIG').classification,'internal-interconnect');
 assert.equal(out.nets.find(n=>n.raw_name==='GND').classification,'boundary-candidate');
 assert.equal(out.nets.find(n=>n.raw_name==='MYSTERY').classification,'unknown-membership');
 const row=out.components.find(c=>c.logical_id==='u1').pins.find(p=>p.number==='4');
 assert.equal(row.topology_state,'unknown');
 assert.equal(out.conflicts.some(entry=>entry.kind==='reported-net-omitted-from-topology'&&entry.net==='MYSTERY'),false);
 assert.equal(out.gate.state,'blocked');
});

test('format-valid but tampered boundary locator remains blocked',()=>{
 const x=base();
 x.projection.nets[1].endpoints[1].source_mapping.component_source.atom_id='wrong-component';
 x.projection.nets[1].endpoints[1].source_mapping.pin_source.atom_id='wrong-pin';
 const out=deriveScopedTopologyCandidate(x);
 assert.equal(out.state,'candidate');
 assert.equal(out.engineering_verified,false);
 assert.equal(out.gate.state,'blocked');
 assert.equal(out.gate.pin_locator,'blocked');
});

test('reported nonempty net omitted from projected topology remains a conflict',()=>{
 const x=base();
 x.projection.nets[0].endpoints=[{component_id:'h2',pin_id:'2',membership:'selected'}];
 x.topology.internal_nets[0].endpoints=[{component_id:'h2',pin_id:'2'}];
 const t=x.topology;
 t.digest=createHash('sha256').update(canonical({project_uuid:t.project_uuid,enet_sha256:t.enet_sha256,internal_nets:t.internal_nets,boundary_nets:t.boundary_nets})).digest('hex');
 const out=deriveScopedTopologyCandidate(x);
 const row=out.components.find(c=>c.logical_id==='u1').pins.find(p=>p.number==='1');
 assert.equal(row.topology_state,'conflict');
 assert.ok(out.conflicts.some(entry=>entry.kind==='reported-net-omitted-from-topology'&&entry.net==='SIG'));
 assert.equal(out.gate.state,'blocked');
});
test('pin reported net name must match its classified topology net',()=>{
 const x=base();
 x.projection.components[0].pins[0].enet_pin.net='OTHER_NET';
 const out=deriveScopedTopologyCandidate(x);
 const row=out.components.find(c=>c.logical_id==='u1').pins.find(p=>p.number==='1');
 assert.equal(row.topology_state,'conflict');
 assert.ok(out.conflicts.some(entry=>entry.kind==='pin-net-topology-conflict'&&entry.reported_net==='OTHER_NET'&&entry.topology_net==='SIG'));
 assert.equal(out.gate.state,'blocked');
});

test('classified topology rejects a projected net with an extra endpoint',()=>{
 const x=base();
 x.projection.components[0].pins.push(pin('4','SIG'));
 x.projection.nets[0].endpoints.push({component_id:'u1',pin_id:'4',membership:'selected'});
 const t=x.topology;
 t.digest=createHash('sha256').update(canonical({project_uuid:t.project_uuid,enet_sha256:t.enet_sha256,internal_nets:t.internal_nets,boundary_nets:t.boundary_nets})).digest('hex');
 assert.throws(()=>deriveScopedTopologyCandidate(x),/topology endpoint set is absent, partial, ambiguous, or inconsistent/);
});

test('classified topology rejects an endpoint with unknown selected membership',()=>{
 const x=base();
 x.projection.nets[0].endpoints.find(e=>e.component_id==='u1'&&e.pin_id==='1').membership='unknown-selected-pin';
 const t=x.topology;
 t.digest=createHash('sha256').update(canonical({project_uuid:t.project_uuid,enet_sha256:t.enet_sha256,internal_nets:t.internal_nets,boundary_nets:t.boundary_nets})).digest('hex');
 assert.throws(()=>deriveScopedTopologyCandidate(x),/topology endpoint membership conflicts with selected scope/);
});

test('topology endpoints reject control characters before set comparison',()=>{
 const x=base();
 x.topology.boundary_nets[0].endpoints[1].component_id='bad\u0000id';
 const t=x.topology;
 t.digest=createHash('sha256').update(canonical({project_uuid:t.project_uuid,enet_sha256:t.enet_sha256,internal_nets:t.internal_nets,boundary_nets:t.boundary_nets})).digest('hex');
 assert.throws(()=>deriveScopedTopologyCandidate(x),/topology contains an invalid endpoint/);
});
test('internal topology net cannot include a non-selected endpoint',()=>{
 const x=base();
 const external={component_id:'external',pin_id:'10',membership:'outside-selected-ids-export-only'};
 x.projection.nets[0].endpoints.push(external);
 x.topology.internal_nets[0].endpoints.push({component_id:'external',pin_id:'10'});
 const t=x.topology;
 t.digest=createHash('sha256').update(canonical({project_uuid:t.project_uuid,enet_sha256:t.enet_sha256,internal_nets:t.internal_nets,boundary_nets:t.boundary_nets})).digest('hex');
 assert.throws(()=>deriveScopedTopologyCandidate(x),/internal topology contains non-selected endpoint/);
});

test('source NC claim with unconnected export remains unverified',()=>{
 const x=base();
 const nc=pin('4','');
 nc.network_state='source-nc-claim-and-unconnected-export';
 x.projection.components[0].pins.push(nc);
 const out=deriveScopedTopologyCandidate(x);
 const row=out.components.find(c=>c.logical_id==='u1').pins.find(p=>p.number==='4');
 assert.equal(row.topology_state,'nc-claim-unverified');
 assert.equal(row.intentional_nc,'unknown');
 assert.equal(out.gate.state,'blocked');
});

test('boundary topology without an external endpoint is rejected',()=>{
 const x=base();
 x.topology.boundary_nets[0].endpoints=x.topology.boundary_nets[0].endpoints.filter(e=>e.component_id==='u1');
 const t=x.topology;
 t.digest=createHash('sha256').update(canonical({project_uuid:t.project_uuid,enet_sha256:t.enet_sha256,internal_nets:t.internal_nets,boundary_nets:t.boundary_nets})).digest('hex');
 assert.throws(()=>deriveScopedTopologyCandidate(x),/boundary topology lacks external endpoint/);
});

test('omitted whole reported net conflicts while another internal net remains classified',()=>{
 const x=base();
 x.projection.components[0].pins.push(pin('4','AUX'));
 x.projection.components[1].pins.push(pin('5','AUX'));
 x.projection.nets=x.projection.nets.filter(n=>n.raw_name!=='SIG');
 x.projection.nets.push({raw_name:'AUX',state:'internal-interconnect',endpoints:[{component_id:'u1',pin_id:'4',membership:'selected'},{component_id:'h2',pin_id:'5',membership:'selected'}]});
 x.topology.internal_nets=[{raw_name:'AUX',endpoints:[{component_id:'u1',pin_id:'4'},{component_id:'h2',pin_id:'5'}]}];
 const t=x.topology;
 t.digest=createHash('sha256').update(canonical({project_uuid:t.project_uuid,enet_sha256:t.enet_sha256,internal_nets:t.internal_nets,boundary_nets:t.boundary_nets})).digest('hex');
 const out=deriveScopedTopologyCandidate(x);
 const row=out.components.find(c=>c.logical_id==='u1').pins.find(p=>p.number==='1');
 assert.equal(out.nets.find(n=>n.raw_name==='AUX').classification,'internal-interconnect');
 assert.equal(row.topology_state,'conflict');
 assert.ok(out.conflicts.some(entry=>entry.kind==='reported-net-omitted-from-topology'&&entry.net==='SIG'));
 assert.equal(out.gate.state,'blocked');
});

test('duplicate topology nets cannot reuse one projected net',()=>{
 const input=base();
 input.topology.internal_nets.push(structuredClone(input.topology.internal_nets[0]));
 const t=input.topology;
 t.digest=createHash('sha256').update(canonical({project_uuid:t.project_uuid,enet_sha256:t.enet_sha256,internal_nets:t.internal_nets,boundary_nets:t.boundary_nets})).digest('hex');
 assert.throws(()=>deriveScopedTopologyCandidate(input),/topology contains duplicate net endpoint set/);
});
test('unknown projection net does not inherit classification from a shared endpoint',()=>{
 const input=base();
 input.projection.nets.push({
  raw_name:'MYSTERY',
  state:'unknown-membership',
  endpoints:[{component_id:'u1',pin_id:'1',membership:'unknown-selected-pin'}],
 });
 const result=deriveScopedTopologyCandidate(input);
 const knownNet=result.nets.find(net=>net.raw_name==='SIG');
 const unknownNet=result.nets.find(net=>net.raw_name==='MYSTERY');
 assert.equal(knownNet.classification,'internal-interconnect');
 assert.equal(unknownNet.classification,'unknown-membership');
 assert.equal(unknownNet.endpoints[0].membership,'unknown-selected-pin');
 assert.equal(result.assessment.topology,'conflict');
 assert.equal(result.gate.state,'blocked');
});

test('orphan unknown projection net keeps topology assessment unresolved',()=>{
 const input=base();
 input.projection.nets.push({
  raw_name:'ORPHAN',
  state:'unknown-membership',
  endpoints:[{component_id:'u1',pin_id:'999',membership:'unknown-selected-pin'}],
 });
 const result=deriveScopedTopologyCandidate(input);
 assert.equal(result.nets.find(net=>net.raw_name==='ORPHAN').classification,'unknown-membership');
 assert.equal(result.conflicts.length,0);
 assert.equal(result.assessment.topology,'unresolved');
 assert.equal(result.gate.state,'blocked');
});

test('unverified NC intent keeps topology assessment unresolved',()=>{
 const input=base();
 const candidate=pin('4','');
 candidate.network_state='source-nc-claim-and-unconnected-export';
 input.projection.components[0].pins.push(candidate);
 const result=deriveScopedTopologyCandidate(input);
 assert.equal(result.assessment.topology,'unresolved');
 assert.equal(result.components.find(component=>component.logical_id==='u1').pins.find(row=>row.number==='4').intentional_nc,'unknown');
});

test('single-endpoint projection with a conflicting reported net name stays blocked',()=>{
 const input=base();
 input.projection.components[0].pins.push(pin('4','REPORTED_NET'));
 input.projection.nets.push({
  raw_name:'PROJECTED_NET',
  state:'single-endpoint',
  endpoints:[{component_id:'u1',pin_id:'4',membership:'selected'}],
 });
 const result=deriveScopedTopologyCandidate(input);
 const component=result.components.find(component=>component.logical_id==='u1');
 const reportedPin=component.pins.find(pin=>pin.number==='4');
 assert.equal(reportedPin.topology_state,'conflict');
 assert.ok(result.conflicts.some(conflict=>conflict.logical_id==='u1'&&conflict.pin_number==='4'));
 assert.equal(result.assessment.topology,'conflict');
 assert.equal(result.gate.state,'blocked');
});
test('two classified projection nets sharing one pin preserve ambiguity',()=>{
 const input=base();
 input.projection.components[1].pins.push(pin('5','AUX'));
 input.projection.nets.push({raw_name:'AUX',state:'internal-interconnect',endpoints:[{component_id:'u1',pin_id:'1',membership:'selected'},{component_id:'h2',pin_id:'5',membership:'selected'}]});
 input.topology.internal_nets.push({raw_name:'AUX',endpoints:[{component_id:'u1',pin_id:'1'},{component_id:'h2',pin_id:'5'}]});
 const t=input.topology;
 t.digest=createHash('sha256').update(canonical({project_uuid:t.project_uuid,enet_sha256:t.enet_sha256,internal_nets:t.internal_nets,boundary_nets:t.boundary_nets})).digest('hex');
 const result=deriveScopedTopologyCandidate(input);
 const sharedPin=result.components.find(component=>component.logical_id==='u1').pins.find(row=>row.number==='1');
 assert.equal(result.nets.find(net=>net.raw_name==='SIG').classification,'internal-interconnect');
 assert.equal(result.nets.find(net=>net.raw_name==='AUX').classification,'internal-interconnect');
 assert.equal(sharedPin.topology_state,'unknown');
 assert.equal(sharedPin.intentional_nc,'unknown');
 assert.equal(result.assessment.topology,'conflict');
 assert.ok(result.conflicts.some(conflict=>conflict.kind==='endpoint-projection-membership-ambiguous'&&conflict.endpoint==='["u1","1"]'&&conflict.projected_net_count===2&&conflict.topology_classified_count===2));
 assert.equal(result.gate.state,'blocked');
 assert.equal(result.engineering_verified,false);
});
