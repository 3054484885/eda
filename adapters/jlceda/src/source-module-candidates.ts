/** Source-contact graph proposals, not functional circuit recognition. */
import {createHash} from 'node:crypto';
import type {BoundProject} from './source-context.js';
import {prepareSourceEndpoints} from './source-endpoints.js';
import {observeSourceContacts} from './source-contacts.js';

const compare=(a:string,b:string)=>a<b?-1:a>b?1:0;
export function discoverSourceModuleCandidates(project:BoundProject,pageUuid:string,result:unknown){
 const preparation=prepareSourceEndpoints(project,pageUuid),contacts=observeSourceContacts(preparation,result);
 if(preparation.components.length>2048)throw new Error('Module discovery component limit exceeded');
 const owners=new Map(preparation.components.flatMap(c=>c.pins.map(p=>[p.id,c.atom.id] as const)));
 const components=new Map(preparation.components.map(c=>[c.atom.id,c]));
 const peers=new Map(contacts.groups.map(g=>[g.id,[...new Set(g.pins.map(p=>{
  const owner=owners.get(p.pin_id);if(owner===undefined)throw new Error('Unknown source pin owner');return owner;
 }))].sort(compare)]));
 // WIRE identity alone does not establish contact. Use only the validated native
 // partition and exact hit IDs; equal NET names and cross-WIRE intersections do
 // not contribute graph edges. Ambiguous pins remain evidence, not bridges.
 const regions=new Map(contacts.groups.map(g=>[g.id,g.geometric_components?.map(ids=>{
  const memberIds=new Set(ids);
  const pins=contacts.pins.filter(p=>p.contacts.length===1&&p.contacts[0]!.group===g.id&&
   p.contacts[0]!.hits.length>0&&p.contacts[0]!.hits.every(h=>memberIds.has(h.geometry_id)));
  return {geometry_ids:[...ids],pin_ids:pins.map(p=>p.id),component_ids:[...new Set(pins.map(p=>owners.get(p.id)!))].sort(compare)};
 })??null]));
 const adjacency=new Map([...components.keys()].map(id=>[id,new Set<string>()]));
 let relationships=0;
 for(const parts of regions.values())for(const {component_ids:ids} of parts??[])for(const a of ids)for(const b of ids)if(a!==b){
  const neighbors=adjacency.get(a)!;if(!neighbors.has(b)&&++relationships>131072)throw new Error('Module discovery graph limit exceeded');neighbors.add(b);
 }
 const proposals=new Map<string,{ids:string[];methods:string[];anchors:string[]}>();
 let memberships=0;
 const propose=(ids:string[],method:string,anchor?:string)=>{
  ids.sort(compare);if(ids.length<2)return;
  const key=JSON.stringify(ids),prior=proposals.get(key);
  if(prior){if(!prior.methods.includes(method))prior.methods.push(method);if(anchor!==undefined)prior.anchors.push(anchor);return;}
  if((memberships+=ids.length)>131072)throw new Error('Module discovery candidate limit exceeded');
  proposals.set(key,{ids,methods:[method],anchors:anchor===undefined?[]:[anchor]});
 };
 const visited=new Set<string>();
 for(const start of [...components.keys()].sort(compare)){
  if(visited.has(start))continue;const pending=[start],region:string[]=[];visited.add(start);
  while(pending.length){const id=pending.pop()!;region.push(id);for(const peer of adjacency.get(id)!){if(!visited.has(peer)){visited.add(peer);pending.push(peer);}}}
  propose(region,'connected-contact-region');
 }
 for(const id of [...components.keys()].sort(compare))propose([id,...adjacency.get(id)!],'one-hop-contact-neighborhood',id);
 const candidates=[...proposals].sort(([a],[b])=>compare(a,b)).map(([,proposal])=>{
  const selected=new Set(proposal.ids);
  const groups=contacts.groups.filter(g=>peers.get(g.id)!.some(id=>selected.has(id))).map(g=>({
   ...g,component_ids:peers.get(g.id)!,contact_regions:regions.get(g.id)!,
   selected_pins:g.pins.filter(p=>selected.has(owners.get(p.pin_id)!)).map(p=>({...p,component_id:owners.get(p.pin_id)!})),
   external_pins:g.pins.filter(p=>!selected.has(owners.get(p.pin_id)!)).map(p=>({...p,component_id:owners.get(p.pin_id)!})),
   boundary:peers.get(g.id)!.some(id=>!selected.has(id))?'observed-external-contact':'no-observed-external-contact',
   copy_policy:'context-only-do-not-copy-whole-wire'
  }));
  const touched=new Set(groups.map(g=>g.id));
  const pins=contacts.pins.filter(p=>selected.has(owners.get(p.id)!));
  const source=proposal.ids.map(id=>({component_id:id,source:components.get(id)!.source,issues:components.get(id)!.issues}));
  const crossings=contacts.cross_group_intersections?.filter(x=>touched.has(x.a_group)||touched.has(x.b_group))??null;
  const sameNames=contacts.same_name_groups.filter(g=>g.groups.some(id=>touched.has(id)));
  const id=createHash('sha256').update(JSON.stringify({page_uuid:pageUuid,source})).digest('hex');
  return {candidate_id:id,selection:{...preparation.selection,component_ids:proposal.ids},components:source,groups,pin_observations:pins,
   unresolved_pins:pins.filter(p=>p.state==='unsupported-geometry'||p.state==='multiple-wire-candidates').map(p=>({pin_id:p.id,component_id:owners.get(p.id)!,state:p.state,issues:p.issues})),
   crossing_context:crossings,same_name_context:sameNames,
   discovery:{methods:proposal.methods.sort(compare),anchor_component_ids:proposal.anchors.sort(compare)},
   assessment:{state:'candidate-unreviewed',functional_recognition:'not-run',electrical_closure:'not-verified',boundary_closure:'not-established',host_generation:'not-run',pcb_reuse:'not-run'},
   summary:{components:source.length,wire_groups:groups.length,groups_with_external_peers:groups.filter(g=>g.external_pins.length>0).length,
    unsupported_pins:pins.filter(p=>p.state==='unsupported-geometry').length,multiple_wire_pins:pins.filter(p=>p.state==='multiple-wire-candidates').length,
    partial_wire_groups:groups.filter(g=>g.coverage!=='all-members-supported').length,disconnected_wire_groups:groups.filter(g=>(g.geometric_components?.length??0)>1).length},
  };
 });
 // Detach all source arrays and objects, including the nested source claims.
 return structuredClone({schema_version:1,kind:'jlceda-source-module-candidate-discovery',selection:preparation.selection,candidates,
  pin_observations:contacts.pins,
  isolated_components:[...components.keys()].filter(id=>adjacency.get(id)!.size===0).sort(compare).map(id=>({component_id:id,source:components.get(id)!.source,issues:components.get(id)!.issues})),
  unresolved_page_components:preparation.components.filter(c=>c.issues.length).map(c=>({component_id:c.atom.id,source:c.source,issues:c.issues})),
  unsupported_partition_groups:contacts.groups.filter(g=>g.geometric_components===null).map(g=>({group_id:g.id,source:g.source,state:'geometry-partition-unavailable',graph_edges:'not-inferred'})),
  summary:{candidate_count:candidates.length,components:components.size,geometric_contact_relationships:relationships,functional_recognition:'not-run',electrical_connectivity:'not-verified',host_verification:'not-run'},
  limits:['Connected regions and one-hop neighborhoods are graph proposals, not circuit functions or ranked recommendations. Shared rails may create large or overlapping candidates.',
   'Graph edges use exact pin hits within one native geometric component of one WIRE. Ambiguous multi-WIRE pins do not create edges. Missing partitions create no edges. This does not prove electrical membership; equal names and crossings never merge groups.',
   'All observed external pins remain context. No observed external pins does not prove closure; unsupported pins or missing source information may hide boundaries.',
   'No library equivalence, datasheet applicability, PCB ownership, editable host generation, save/reopen, DRC or simulation acceptance.']});
}
