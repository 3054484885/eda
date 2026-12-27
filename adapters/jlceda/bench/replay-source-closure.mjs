// Frozen RA6E2 N2 replay. Private JSON goes to stdout only.
import assert from 'node:assert/strict';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {readSourceInput, recheckSourceInput} from '../build/source-input.js';
import {parseStrictJson} from '../build/probe.js';
import {stableJson} from '../build/project-tree.js';
import {observeNativeE5EndpointReadback,observeNativeE5Pair} from '../build/native-e5-endpoint-readback.js';
import {checkTopologyUnitPins} from '../build/topology-unit-pins.js';
import {compileScopedTopologyCandidateFromClosure} from '../build/source-closure-topology-adapter.js';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const digest = value => hash(stableJson(value));
const [run, closureFile, resolvedFile, option, pairRoot] = process.argv.slice(2);
const bindingReference=option==='--binding-reference';
assert.ok(process.argv.length===5 || (process.argv.length===7 && (bindingReference||['--unit-pair','--module-reference'].includes(option)) && pairRoot),
  'Expected E5 run, N1 closure and ENET resolution paths [--unit-pair run | --module-reference run | --binding-reference run]');
const root = path.resolve(run);
const sources = await Promise.all([closureFile, resolvedFile, path.join(root, 'native-endpoint-readback.json')]
  .map(file => readSourceInput(path.resolve(file), 16 * 1024 * 1024)));
const [closure, {candidate}, prior] = sources.map(s => parseStrictJson(new TextDecoder('utf8', {fatal:true}).decode(s.bytes)));
// Only byte-identical archived inputs predate the all-page check. Never infer legacy from missing fields.
const archived = new Set([
  '834fac0f6b4cde17277109de93fbd1223acd34e6590b4beee0ab036b9279ae4d',
  'a6f0f4441e52e136fad90d45395a28096d5983f42e66afb2dc3ad0706524900a',
]).has(hash(sources[0].bytes));
const pcbIdentity=closure.coverage?.pcb_identity==='same-board-declarations-v1';
const current = await observeNativeE5EndpointReadback(root, prior.provenance.selected_primitive_ids, pcbIdentity?'pcb-identity':!archived);
const check = current.page_check;
if (!archived) assert.equal(check.closure_id, closure.closure_id, 'N1 differs from captured source and export');
assert.deepEqual(current.projection, prior.projection);
assert.equal(current.provenance.saved_inventory_sha256, closure.source_project.root_sha256);
assert.equal(candidate.kind, 'enet-module-candidate');
assert.equal(current.artifact.enet_sha256, candidate.source_sha256);
assert.deepEqual(candidate.selection.component_ids.toSorted(), closure.logical_components.map(c => c.unique_id).sort());
const nets = scope => candidate.nets.filter(n => n.scope === scope).map(n => ({
  raw_name:n.name,
  endpoints:[...n.selected_pins, ...n.external_pins].map(({component_id, pin_id}) => ({component_id, pin_id})),
}));
const payload = {project_uuid:current.artifact.project_uuid, enet_sha256:candidate.source_sha256,
  internal_nets:nets('internal-export'), boundary_nets:nets('boundary-export')};
assert.equal(payload.internal_nets.length + payload.boundary_nets.length, candidate.nets.length);
const topology = {...payload, digest:digest(payload)};
const result = compileScopedTopologyCandidateFromClosure(closure, {projection:current.projection, topology,
  ...(check ? {observed_closure_id:check.closure_id} : {}),
  selected_page_uuid:current.artifact.page_uuid, selected_board_uuid:current.artifact.board_uuid});
assert.equal(result.reason_code, 'source-closure-blocked', result.blockers[0]?.message);
assert.equal(result.candidate, null);
assert.deepEqual(result.blockers.slice(1), closure.blockers);
assert.equal(result.observation.components.reduce((sum,c) => sum + c.pins.length, 0), 69);
assert.deepEqual(result.observation.conflicts, []);
assert.deepEqual(result.observation.unknown.map(x => x.kind), ['boundary-locator']);
const [closure_sha256, resolution_sha256, readback_sha256] = sources.map(s => hash(s.bytes));
const record = {schema_version:1, kind:'m41-n2-blocked-replay',
  inputs:{closure_sha256, resolution_sha256, readback_sha256, projection_sha256:digest(current.projection),
    topology_sha256:topology.digest, inventory_sha256:current.provenance.saved_inventory_sha256},
  ...(check ? {page_check:{closure_id:check.closure_id, census:closure.coverage.page_census,
    tree_sha256:digest(check.tree), tree_summary:check.tree.summary, manifest_hints:check.tree.manifest_hint_discrepancies}} : {}),
  summary:current.pin_pad_net_candidates.summary, result};
if(pcbIdentity){
  // Compare the regenerated N1 claims against the separate native selection readback.
  const rel=closure.relations.filter(r=>r.kind==='schematic-pcb');
  const remaining=new Map(current.pin_pad_net_candidates.rows.map(r=>[r.enet_pin.pointer,r]));
  assert.equal(remaining.size,69);
  assert.equal(rel.length,2);
  for(const r of rel){
    assert.equal(r.state,'identity-candidate');
    for(const m of r.matches){
      const row=remaining.get(m.export_pointer);
      assert.ok(row&&remaining.delete(m.export_pointer));
      assert.deepEqual([r.to_id,m.number,m.net,m.net,m.pin.component.atom_id,m.pin.pin,m.pad,m.declaration],
        [row.logical_id,row.number,row.enet_pin.net,row.pcb_pad_net.net_name,row.primitive_id,
          row.source_pin,row.footprint_pad,row.pcb_pad_net.source]);
    }
  }
  assert.equal(remaining.size,0);
  record.pcb_identity={profile:closure.coverage.pcb_identity,relations_sha256:digest(rel),
    groups:rel.map(r=>({uid:r.to_id,units:r.units.length,pins:r.matches.length})),
    pin_pad_mapping:'unverified',revision_authority:'unknown'};
}
// Only the native pair's replayed getter observations supply the library identities.
// A missing field cannot be recovered from a template, an ENET or the browser under test.
function attachBindings(selected,observations,document_uuid,schematic){
  const expected=schematic?'SCH_PAGE':'PCB';
  const sha=schematic?'ecb4666f49c29286117ddb1d373ccae57e73bc3872a2a91a4a5236a2de0cce05':
    'b397d46b568a09f6f320fa3c85cfc04f8d581157b8225bfb5b79c50cb2985ba3';
  const pending=new Map();
  for(const row of observations){
    const source=row.source;
    assert.ok(source.document_type===expected && source.document_uuid===document_uuid &&
      source.sha256===sha && !pending.has(source.atom_id),'Unexpected binding source');
    pending.set(source.atom_id,row);
  }
  const selectedIds=new Set(selected.map(c=>c.unique_id));
  assert.equal(selectedIds.size,2);
  for(const c of selected){
    const row=pending.get(c.primitive_id);
    assert.ok(row && pending.delete(c.primitive_id) && row.uid===c.unique_id && row.designator===c.designator,
      'Selected component has no unique binding owner');
    c.bindings={};
    for(const key of schematic?['device','symbol','footprint']:['device','footprint']){
      const host=row[key]?.host;
      const nested=!schematic && key==='device' && typeof host?.uuid==='object';
      const uuid=nested?host.uuid?.uuid:host?.uuid;
      assert.ok([host?.library_uuid,uuid].every(s=>typeof s==='string' && /^[a-zA-Z0-9_-]{1,128}(?![\s\S])/u.test(s)),
        'Missing or invalid native library identity');
      c.bindings[key]={library_uuid:host.library_uuid,uuid,...(nested?{uuid_path:'uuid.uuid'}:{})};
    }
  }
  assert.ok([...pending.values()].every(row=>!selectedIds.has(row.uid)),'Omitted selected unit');
}
let reference;
if(pairRoot) {
  // Pin the reference experiment independently of self-declared digests in its inputs.
  assert.equal(digest(record),'c45112510bd7508055acc0d7a2b46ebb7f1e3dfad516e9b5a3a46d3402fb964c','Expected full-page N2 replay');
  const pair=await observeNativeE5Pair(root,path.resolve(pairRoot));
  assert.deepEqual(pair.native.artifact,current.artifact);
  assert.equal(pair.native.provenance.saved_snapshot_id,current.provenance.saved_snapshot_id);
  assert.equal(pair.native.provenance.saved_inventory_sha256,record.inputs.inventory_sha256);
  const files=pair.paired.file_digests;
  assert.equal(files['coordinator-result.json'].sha256,'1f518eb344e16e16c058a2d851af29dd691738d2207cfdab0f80af2e15d2ff12');
  assert.equal(files['pcb-reader/probe-result.json'].sha256,'6b15e7ff314832c96d0ee1c77ebe1a5de680a2078cc1fd8d59324f21dff77a07');
  const {unit_pins,schematic_enet,pcb_enet}=pair.bindings;
  const checked=checkTopologyUnitPins(current.projection,result.observation,unit_pins);
  assert.deepEqual(checked.summary,{units:38,pins:173,blank:3,pads:175,endpoints:152,selected:69,
    external_mapped:82,export_only:1,pad_links:154,outside_topology:21});
  record.unit_pair={base_record_sha256:digest(record),paired:pair.paired,schematic_enet,pcb_enet,
    scope:pair.scope,revision_authority:pair.revision_authority,atomic_snapshot:pair.atomic_snapshot,
    producer_authenticated:pair.producer_authenticated,...checked};
  if(option==='--module-reference'||bindingReference){
    // Reuse the independently reviewed N3 replay. No browser receipt is an input.
    assert.equal(digest(record),'fcc7dc59dfba4a81753cdea59383c858a66ee14067d5996cd16f8098ef4eae02');
    const markers=new Map(unit_pins.parts.flatMap(u=>u.pins.map(p=>[p.primitive_id,p.no_connected])));
    assert.equal(markers.size,checked.summary.pins);
    const units=[],boards=[];
    const pcb_id=checked.links[0].pcb_source.document_uuid;
    for(const {logical_id:unique_id,designator,units:parts,pins} of result.observation.components){
      const links=checked.links.filter(e=>e.component_id===unique_id && e.membership==='selected');
      const parent_id=links[0].pcb_source.atom_id;
      assert.ok(links.every(e=>e.pcb_source.document_uuid===pcb_id && e.pcb_source.atom_id===parent_id));
      boards.push({primitive_id:parent_id,unique_id,designator,pads:links.flatMap(e=>e.pad_ids.map(primitive_id=>
        ({primitive_id,parent_id,number:e.pin_id,net:e.raw_name})))});
      for(const u of parts){
        const rows=pins.filter(p=>p.primitive_id===u.primitive_id);
        units.push({primitive_id:u.primitive_id,unique_id,designator,subpart_name:u.source_part.atom_id,
          pins:rows.map(p=>{
            const primitive_id=u.primitive_id+'-'+p.source.atom_id;
            assert.ok(markers.has(primitive_id));
            return {primitive_id,number:p.number,name:p.name,no_connected:markers.get(primitive_id)};
          })});
      }
    }
    if(bindingReference){
      assert.ok(pair.bindings.scope==='source-instance-getters-only' && pair.bindings.library_authority==='unknown' &&
        pair.bindings.engineering_gate==='blocked' && units.length===5 && boards.length===2);
      attachBindings(units,pair.bindings.schematic,result.selection.selected_page_uuid,true);
      attachBindings(boards,pair.bindings.pcb,pcb_id,false);
    }
    reference={schema_version:bindingReference?2:1,kind:'module-reference',engineering_verified:false,
      project_id:pair.paired.project_uuid,page_id:result.selection.selected_page_uuid,pcb_id,
      schematic_enet_sha256:schematic_enet.sha256,pcb_enet_sha256:pcb_enet.sha256,units,boards};
  }
}
await Promise.all(sources.map(recheckSourceInput));
process.stdout.write(JSON.stringify(reference??{...record, record_sha256:digest(record)}) + '\n');
