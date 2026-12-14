/** Source module to export subgraph projection. Export revision/freshness remains caller-declared. */
import type {BoundProject} from './source-context.js';
import {extractSourceModule} from './source-module.js';
import {observeNetlistBinding,type SourceEnetProfile} from './source-netlist.js';
import type {PackageWitnessInput} from './source-package-witness.js';

export function bindSourceModuleNetlist(project:BoundProject,pageUuid:string,result:unknown,componentIds:unknown,
 bytes:Buffer,profile:SourceEnetProfile='strict-v1',packageWitnesses:PackageWitnessInput[]=[]){
 const module=extractSourceModule(project,pageUuid,result,componentIds,packageWitnesses);
 if(typeof module.selection.board!=='string')throw new Error('Module page lacks board binding');
 const observation=observeNetlistBinding(project,bytes,module.selection.board,profile);
 const graph=observation.enet.graph!;
 const equalSource=(a:{path:string;document_uuid:string;atom_id:string},b:typeof a)=>
  a.path===b.path&&a.document_uuid===b.document_uuid&&a.atom_id===b.atom_id;
 const selections=module.components.map(c=>{
  const binding=observation.bindings.find(b=>b.schematic.some(s=>equalSource(s,c.source)));
  const reason=!binding?'unresolved-source-identity':binding.state;
  return {component_id:c.atom.id,source:c.source,state:reason,export_component_id:reason==='identity-candidate'?binding!.unique_id:null,
   binding:binding??null};
 });
 const mappedIds=new Set(selections.flatMap(s=>s.export_component_id===null?[]:[s.export_component_id]));
 const components=graph.components.filter(c=>mappedIds.has(c.id));
 const touchedNets=graph.nets.filter(n=>n.pins.some(p=>mappedIds.has(p.component_id)));
 const externalIds=new Set(touchedNets.flatMap(n=>n.pins.filter(p=>!mappedIds.has(p.component_id)).map(p=>p.component_id)));
 const nets=touchedNets.map(n=>({...n,selected_pins:n.pins.filter(p=>mappedIds.has(p.component_id)),
  external_pins:n.pins.filter(p=>!mappedIds.has(p.component_id)),boundary:n.pins.some(p=>!mappedIds.has(p.component_id))?'boundary-export':'internal-export',
  electrical_verification:'not-run'}));
 const pinMappings=module.components.flatMap(c=>{
  const selection=selections.find(s=>s.component_id===c.atom.id)!;
  return c.pins.map(p=>{
   const candidate=selection.binding?.pin_candidates.find(x=>x.source_pins.some(s=>equalSource(s.source,p.source)));
   // Check both cardinalities before joining: duplicate numbers without export peers stay unresolved too.
   const eligible=candidate?.state==='number-candidate'&&candidate.source_pins.length===1&&candidate.export_pin!==null;
   const contact=module.pins.find(x=>x.id===p.id)!;
   const claims=contact.contacts.map(g=>{
    const wire=module.wire_context.find(w=>w.id===g.group)!;
    const name=wire.net.value,exportNet=eligible?candidate!.export_pin!.net:null;
    return {group:g.group,wire_source:wire.source,wire_net:wire.net,
     comparison:exportNet===null?'unmapped-export-pin':wire.net.state!=='single-nonempty-claim'?'unknown-wire-name':
      exportNet===''?'empty-export-net':name===exportNet?'equal-name-claims':'different-name-claims'};
   });
   return {pin_id:p.id,component_id:c.atom.id,source:p.source,number:p.number,
    state:eligible?'number-candidate':candidate?.state??'unresolved',export_pin:eligible?candidate!.export_pin:null,
    name_comparison:candidate?.name_comparison??'unknown',contacts:claims,mapping_verification:'not-run'};
  });
 });
 return {schema_version:1,kind:'jlceda-source-module-netlist-candidates',module,
  export_source:{sha256:observation.enet.source_sha256,profile:observation.enet.profile_id,scope:observation.export_scope,
   provenance:'caller-supplied-not-authenticated',freshness:'not-verified'},selections,pin_mappings:pinMappings,
  export_subgraph:{components,nets,external_components:graph.components.filter(c=>externalIds.has(c.id)),
   unconnected_pins:graph.unconnected_pins.filter(p=>mappedIds.has(p.component_id)),scope:'mapped-selection-only'},
  summary:{selected_components:selections.length,mapped_components:mappedIds.size,
   unresolved_components:selections.filter(s=>s.export_component_id===null).length,selected_source_pins:pinMappings.length,
   mapped_pins:pinMappings.filter(p=>p.state==='number-candidate').length,export_nets:nets.length,
   boundary_export_nets:nets.filter(n=>n.boundary==='boundary-export').length,
   equal_name_claims:pinMappings.reduce((n,p)=>n+p.contacts.filter(c=>c.comparison==='equal-name-claims').length,0),
   unknown_wire_names:pinMappings.reduce((n,p)=>n+p.contacts.filter(c=>c.comparison==='unknown-wire-name').length,0),
   name_disagreements:pinMappings.reduce((n,p)=>n+p.contacts.filter(c=>c.comparison==='different-name-claims').length,0)},
  assessment:{functional_recognition:'not-run',physical_mapping:'not-verified',electrical_verification:'not-run',host_verification:'not-run'},
  limits:['Only corroborated identity candidates project into the subgraph; unresolved selected instances remain explicit. Partial projection is not a complete module.',
   'Export subgraph preserves all exported peers on touched nonempty nets. Export origin, revision, freshness and page coverage are not authenticated.',
   'Equal names and numbers are source claims, not electrical equivalence, instance pin-map validation or verified module boundaries.',
   'Source WIRE context is not cropped or made copy-ready. No source generation, host save/reload, PCB migration, ERC/DRC or engineering acceptance.']};
}
