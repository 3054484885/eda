/** Export-derived module interfaces. No inferred signal direction, role or NC intent. */
import type {bindSourceModuleNetlist} from './source-module-netlist.js';

type Observation=ReturnType<typeof bindSourceModuleNetlist>;
export function prepareModulePorts(observation:Observation){
 const mappings=observation.pin_mappings;
 const pinKey=(component:string,pin:string)=>JSON.stringify([component,pin]);
 const byExport=new Map<string,typeof mappings>();
 for(const mapping of mappings){
  if(!mapping.export_pin)continue;
  const selected=observation.selections.find(s=>s.component_id===mapping.component_id)!;
  const key=pinKey(selected.export_component_id!,mapping.export_pin.number);
  const bucket=byExport.get(key)??[];bucket.push(mapping);byExport.set(key,bucket);
 }
 const nets=observation.export_subgraph.nets.map(net=>{
  const selectedPins=net.selected_pins.map(ref=>{
   const candidates=byExport.get(pinKey(ref.component_id,ref.pin_id))??[];
   const mapping=candidates.length===1?candidates[0]:undefined;
   return {export_ref:ref,state:mapping?'source-pin-candidate':candidates.length?'ambiguous-source-pin':'unmapped-source-pin',
    source_pin:mapping?{pin_id:mapping.pin_id,component_id:mapping.component_id,source:mapping.source}:null};
  });
  return {id:JSON.stringify(['export-net',net.name]),name:net.name,export_boundary:net.boundary,
   selected_pins:selectedPins,external_pins:net.external_pins,
   interface_kind:net.external_pins.length?'boundary-port-candidate':'internal-net-candidate',
   direction:'unknown',role:'unknown',scope:'single-export-net-names',
   source_coverage:selectedPins.every(p=>p.state==='source-pin-candidate')?'all-export-selected-pins-mapped':'partial',
   electrical_verification:'not-run'};
 });
 const unconnected=observation.export_subgraph.unconnected_pins.map(ref=>{
  const candidates=byExport.get(pinKey(ref.component_id,ref.pin_id))??[];
  return {export_ref:ref,
   source_candidates:candidates.map(p=>({component_id:p.component_id,pin_id:p.pin_id,source:p.source})),
   mapping_state:candidates.length===1?'source-pin-candidate':candidates.length?'ambiguous-source-pin':'unmapped-source-pin',
   state:'unconnected-reported',intentional_nc:'unknown'};
 });
 const unresolved=mappings.filter(p=>p.export_pin===null).map(p=>({pin_id:p.pin_id,source:p.source,state:p.state}));
 const blockers:string[]=[];
 if(observation.summary.unresolved_components)blockers.push('unmapped-selected-components');
 if(unresolved.length)blockers.push('unmapped-source-pins');
 if(nets.some(n=>n.source_coverage==='partial')||unconnected.some(p=>p.mapping_state!=='source-pin-candidate'))blockers.push('unmapped-export-pins');
 if(unconnected.length)blockers.push('unresolved-nc-intent');
 if(observation.summary.name_disagreements)blockers.push('source-export-name-disagreement');
 if(mappings.some(p=>p.name_comparison==='different-source-claims'))blockers.push('source-export-pin-name-disagreement');
 const packages=observation.module.package_candidates.components;
 if(packages.some(p=>p.state==='conflicting-library-declarations'))blockers.push('conflicting-library-declarations');
 if(packages.some(p=>p.state==='uninterpreted-instance-controls'))blockers.push('uninterpreted-instance-controls');
 if(packages.some(p=>p.state!=='package-candidate'))blockers.push('unresolved-package-candidates');
 if(packages.some(p=>p.number_coverage.state!=='one-to-one-declaration-candidate'))blockers.push('incomplete-pin-pad-declarations');
 if(observation.module.summary.selected_unresolved_components||observation.module.summary.selected_unsupported_pins)blockers.push('unsupported-source-observation');
 // Current source positions have no host measurement witness, even if integer geometry is supported.
 blockers.push('export-freshness-not-verified','host-library-identity-not-resolved','host-measured-geometry-required','module-ownership-not-reviewed');
 return {schema_version:1,kind:'jlceda-module-port-candidates',export_source:observation.export_source,
  nets,unconnected_pins:unconnected,unresolved_source_pins:unresolved,
  summary:{nets:nets.length,boundary_ports:nets.filter(n=>n.interface_kind==='boundary-port-candidate').length,
   internal_nets:nets.filter(n=>n.interface_kind==='internal-net-candidate').length,
   partially_mapped_nets:nets.filter(n=>n.source_coverage==='partial').length,unconnected_export_pins:unconnected.length,
   unresolved_source_pins:unresolved.length,
   unmapped_unconnected_export_pins:unconnected.filter(p=>p.mapping_state!=='source-pin-candidate').length},
  generation:{state:'not-ready',blockers},
  limits:['Interfaces follow caller-supplied export membership, not inferred electrical truth, function, direction or current rating.',
   'Export references retain exact net spelling and pin identity; no case/space normalization or same-name cross-project merge.',
   'Unconnected export pins do not prove NC. No fake bounding boxes, target library identities, host IDs or physical mappings are generated.',
   'This is an input plan for later typed composition, not compose input, playbook, host write or complete editable design.']};
}
