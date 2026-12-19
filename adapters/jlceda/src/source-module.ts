/** Geometry-preserving source selection, not an electrically closed module or host import. */
import {sourceBindings,type BoundProject} from './source-context.js';
import {prepareSourceEndpoints} from './source-endpoints.js';
import {observeSourceContacts} from './source-contacts.js';
import type {SourceAtom} from './source-snapshot.js';
import {adaptSourceLibraryDependencies} from './source-library-dependency-adapter.js';
import {observeModulePackages} from './source-module-package.js';
import type {PackageWitnessInput} from './source-package-witness.js';

export function extractSourceModule(project:BoundProject,pageUuid:string,result:unknown,componentIds:unknown,packageWitnesses:PackageWitnessInput[]=[]){
 if(!Array.isArray(componentIds)||!componentIds.length||componentIds.length>2048||
    componentIds.some(id=>typeof id!=='string'||!id.length)||new Set(componentIds).size!==componentIds.length)
  throw new Error('Module selection requires 1..2048 distinct nonempty component IDs');
 const selected=new Set(componentIds as string[]),preparation=prepareSourceEndpoints(project,pageUuid);
 const contacts=observeSourceContacts(preparation,result);
 const available=new Set(preparation.components.map(c=>c.atom.id));
 if([...selected].some(id=>!available.has(id)))throw new Error('Selected component absent from bound page');
 const binding=sourceBindings(project).find(b=>b.uuid===pageUuid)!;
 const doc=binding.observation.documents.find(d=>d.uuid===pageUuid)!;
 const locate=(atom:SourceAtom)=>({path:binding.path,sha256:binding.observation.source.sha256,
  document_uuid:doc.uuid,document_type:doc.doc_type,line:atom.line,atom_id:atom.id});
 const components=preparation.components.filter(c=>selected.has(c.atom.id));
 const pinOwners=new Map(preparation.components.flatMap(c=>c.pins.map(p=>[p.id,c.atom.id] as const)));
 const selectedPins=contacts.pins.filter(p=>selected.has(pinOwners.get(p.id)!));
 const touched=new Set(selectedPins.flatMap(p=>p.contacts.map(c=>c.group)));
 const unresolvedPins=contacts.pins.filter(p=>p.state==='unsupported-geometry');
 const groups=contacts.groups.filter(g=>touched.has(g.id)).map(g=>{
  const selectedPeers=g.pins.filter(p=>selected.has(pinOwners.get(p.pin_id)!));
  const externalPeers=g.pins.filter(p=>!selected.has(pinOwners.get(p.pin_id)!));
  const rawIds=new Set([g.id,...preparation.lines.filter(l=>l.atom.data?.lineGroup===g.id).map(l=>l.atom.id)]);
  return {...g,selected_peers:selectedPeers,external_peers:externalPeers.map(p=>({...p,component_id:pinOwners.get(p.pin_id)!})),
   boundary:externalPeers.length?'observed-external-contact':'no-observed-external-contact',
   copy_policy:'context-only-do-not-copy-whole-wire',
   atoms:doc.atoms.filter(a=>!a.deleted&&(rawIds.has(a.id)||(a.type==='ATTR'&&rawIds.has(a.data?.parentId as string)))).map(a=>({source:locate(a),atom:a}))};
 });
 const libraryKeys=new Set<string>();
 const libraryClaims=components.flatMap(c=>([['Symbol','SYMBOL'],['Footprint','FOOTPRINT'],['Device','DEVICE']] as const).map(([key,expected])=>{
  const claims:Array<{value:unknown;source:ReturnType<typeof locate>&{field:string}}>=c.atom.attributes.filter(a=>a.data?.key===key)
   .map(a=>({value:a.data?.value,source:{...locate(a),field:'/value'}}));
  const attrs=c.atom.data?.attrs;
  if(typeof attrs==='object'&&attrs!==null&&!Array.isArray(attrs)&&Object.hasOwn(attrs,key))
   claims.push({value:(attrs as Record<string,unknown>)[key],source:{...c.source,field:'/attrs/'+key}});
  const observations=claims.map(claim=>{
   const document=typeof claim.value==='string'?binding.observation.documents.find(d=>d.uuid===claim.value):undefined;
   const state=!document?'unresolved':document.doc_type!==expected?'wrong-type':'observed';
   if(state==='observed')libraryKeys.add(document!.uuid);
   return {...claim,state};
  });
  return {component_id:c.atom.id,key,expected_document_type:expected,claims:observations,
   state:claims.length===0?'missing':claims.length>1?'ambiguous':'single-claim',precedence:'not-applied'};
 }));
 const libraries=binding.observation.documents.filter(d=>libraryKeys.has(d.uuid)).map(d=>({
  source:{path:binding.path,sha256:binding.observation.source.sha256,document_uuid:d.uuid,document_type:d.doc_type,line:d.start_line},
  document:d,dependency_closure:'not-verified'}));
 const selectedDeviceRoots=[...new Set(libraryClaims.filter(c=>c.key==='Device').flatMap(c=>c.claims.filter(x=>x.state==='observed'&&typeof x.value==='string').map(x=>x.value as string)))];
 const dependencyAdaptation=adaptSourceLibraryDependencies(binding,selectedDeviceRoots);
 const {source_observation:libraryDependencies,...libraryDependencyProjection}=dependencyAdaptation;
 const selectedAtomIds=new Set(components.flatMap(c=>[c.atom.id,...c.atom.attributes.map(a=>a.id),...c.instance_pin_attributes.map(a=>a.id)]));
 const assignedAtomIds=new Set([...selectedAtomIds,...groups.flatMap(g=>g.atoms.map(x=>x.atom.id))]);
 return {schema_version:1,kind:'jlceda-source-module-selection',selection:{...preparation.selection,component_ids:[...selected].sort()},
  components,component_atoms:doc.atoms.filter(a=>selectedAtomIds.has(a.id)).map(a=>({source:locate(a),atom:a})),
  library_claims:libraryClaims,library_documents:libraries,pins:selectedPins,wire_context:groups,
  library_dependencies:libraryDependencies,library_dependency_projection:libraryDependencyProjection,
  package_candidates:observeModulePackages(project,binding,pageUuid,[...selected],packageWitnesses),
  potential_boundary_intersections:contacts.cross_group_intersections?.filter(x=>touched.has(x.a_group)||touched.has(x.b_group))??null,
  same_name_context:contacts.same_name_groups.filter(g=>g.groups.some(id=>touched.has(id))),
  unresolved_page_pins:unresolvedPins.map(p=>({id:p.id,component_id:pinOwners.get(p.id)!,issues:p.issues})),
  unresolved_page_components:preparation.components.filter(c=>c.issues.length).map(c=>({component_id:c.atom.id,issues:c.issues,selected:selected.has(c.atom.id)})),
  unassigned_page_atoms:doc.atoms.filter(a=>!a.deleted&&!assignedAtomIds.has(a.id)).map(a=>({source:locate(a),type:a.type})),
  summary:{selected_components:components.length,selected_pins:selectedPins.length,touched_wire_groups:groups.length,
   groups_with_external_peers:groups.filter(g=>g.external_peers.length).length,
   selected_unsupported_pins:selectedPins.filter(p=>p.state==='unsupported-geometry').length,
   unresolved_page_pins:unresolvedPins.length,selected_unresolved_components:components.filter(c=>c.issues.length).length,
   unresolved_page_components:preparation.components.filter(c=>c.issues.length).length,library_documents:libraries.length},
  assessment:{functional_recognition:'not-run',electrical_closure:'not-verified',library_dependency_closure:'not-verified',
   geometry:'original-coordinates-preserved',host_generation:'not-run',pcb_reuse:'not-run'},
  limits:['Explicit source instance selection only; no automatic functional discovery or suitability acceptance.',
   'WIRE groups remain whole context. They may extend outside the selection even without observed external pins. Never treat them as copy-ready routes.',
   'Unsupported pins, same-name labels, crossings and unassigned atoms may hide boundaries; no-observed-external-contact does not prove internal connectivity.',
   'Library documents preserve full source including other parts. Device dependencies, source history and new host IDs require separate resolution.',
   'No editable project generation, host save/reload, ERC, DRC, simulation or manufacturing acceptance.']};
}
