/** Recompute discovery and export projection from source, never trust serialized candidates. */
import type {BoundProject} from './source-context.js';
import {observeNetlistBinding,type SourceEnetProfile} from './source-netlist.js';
import {discoverSourceModuleCandidates} from './source-module-candidates.js';
import {bindSourceModuleNetlist} from './source-module-netlist.js';
import {prepareModulePorts} from './source-module-ports.js';

export function reviewDiscoveredModuleNetlists(project:BoundProject,pageUuid:string,result:unknown,
 bytes:Buffer,profile:SourceEnetProfile){
 const discovery=discoverSourceModuleCandidates(project,pageUuid,result);
 if(typeof discovery.selection.board!=='string')throw new Error('Discovery page lacks board binding');
 // Even an empty candidate set must validate the supplied export.
 const exportObservation=observeNetlistBinding(project,bytes,discovery.selection.board,profile);
 // Each projection currently validates the export independently. Bound this work
 // explicitly; do not silently truncate the candidate set or call it complete.
 if(discovery.candidates.length>32)throw new Error('Discovery export review exceeds 32 candidates; explicit selection required');
 const candidates=discovery.candidates.map(candidate=>{
  const netlist=bindSourceModuleNetlist(project,pageUuid,result,candidate.selection.component_ids,bytes,profile);
  const ports=prepareModulePorts(netlist);
  return {candidate_id:candidate.candidate_id,selection:candidate.selection,netlist,ports,
   assessment:{state:'candidate-unreviewed',functional_recognition:'not-run',
    export_provenance:'caller-supplied-not-authenticated',electrical_verification:'not-run',reuse:'not-ready'}};
 });
 return {schema_version:1,kind:'jlceda-discovered-module-export-review',discovery,candidates,
  export_source:{sha256:exportObservation.enet.source_sha256,profile:exportObservation.enet.profile_id,
   provenance:'caller-supplied-not-authenticated',freshness:'not-verified'},
  summary:{candidates:candidates.length,unresolved_components:candidates.reduce((n,c)=>n+c.netlist.summary.unresolved_components,0),
   mapped_pin_memberships:candidates.reduce((n,c)=>n+c.netlist.summary.mapped_pins,0),
   boundary_port_memberships:candidates.reduce((n,c)=>n+c.ports.summary.boundary_ports,0)},
  limits:['Counts include overlapping candidate memberships, not unique pins or independent accuracy labels.',
   'Export provenance, revision, scope and freshness are not authenticated. Matching claims do not validate electrical function or module ownership.',
   'No candidate is automatically selected, compiled for a target, written to the host or approved for reuse.']};
}
