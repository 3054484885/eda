/** Explicit PCB source selection. Geometry stays in its original coordinate frames. */
import {sourceBindings,type BoundProject} from './source-context.js';
import {observeCorrespondence} from './source-correspondence.js';
import type {SourceAtom} from './source-snapshot.js';

const contextTypes=new Set(['CANVAS','LAYER','LAYER_PHYS','ACTIVE_LAYER','PRIMITIVE',
 'RULE','RULE_TEMPLATE','RULE_SELECTOR','PREFERENCE','META','PANELIZE']);

/** Accept only an in-process source observation, never a serialized module report. */
export function extractPcbModule(project:BoundProject,pcbUuid:string,componentIds:unknown){
 if(!Array.isArray(componentIds)||!componentIds.length||componentIds.length>2048||
  componentIds.some(id=>typeof id!=='string'||!id.length)||new Set(componentIds).size!==componentIds.length)
  throw new Error('PCB selection requires 1..2048 distinct nonempty component IDs');
 const matches=sourceBindings(project).filter(b=>b.uuid===pcbUuid&&b.doc_type==='PCB');
 if(matches.length!==1)throw new Error('Unique bound PCB document required');
 const binding=matches[0]!,doc=binding.observation.documents.find(d=>d.uuid===pcbUuid)!;
 const correspondence=observeCorrespondence(project);
 const all=correspondence.components.filter(c=>c.source.document_uuid===pcbUuid&&c.source.path===binding.path);
 const selected=new Set(componentIds as string[]);
 if([...selected].some(id=>!all.some(c=>c.component.id===id)))throw new Error('Selected component absent from bound PCB');
 const locate=(atom:SourceAtom)=>({path:binding.path,sha256:binding.observation.source.sha256,
  document_uuid:doc.uuid,document_type:doc.doc_type,line:atom.line,atom_id:atom.id});
 const wrap=(atom:SourceAtom)=>({source:locate(atom),atom});
 const profile='manifest' in project?project.manifest.profile as Record<string,Record<string,unknown>>:null;
 const bindingBasis='manifest' in project?{
  kind:'folder-manifest',manifest:project.inventory.find(f=>f.path===project.manifest_path)!,
  pcb_entry:profile!.pcbs![pcbUuid],board_entry:profile!.boards![binding.board!],parent:binding.parent
 }:{kind:'bundle-metadata',metadata:wrap(doc.atoms.find(a=>a.line===
   project.bindings.find(b=>b.uuid===pcbUuid)!.metadata_source.line)!),parent:binding.parent};
 const active=doc.atoms.filter(a=>!a.deleted),byId=new Map(active.map(a=>[a.id,a]));
 const components=all.filter(c=>selected.has(c.component.id)).map(c=>{
  const pads=c.pads.pads.map(p=>{
   const declarations=c.pad_net_declarations.filter(n=>n.local_pad_id===p.atom.id);
   const state=declarations.length===0?'missing-declaration':declarations.length>1?'ambiguous-declarations':
    declarations[0]!.state!=='exact-template-reference'?'invalid-template-reference':
    declarations[0]!.net_name===''?'empty-declaration':'named-declaration';
   return {...p,declarations,state,coordinate_frame:'footprint-local',world_geometry:'not-computed'};
  });
  return {source:c.source,component:c.component,identifiers:c.identifiers,footprint:c.footprint,
   device:c.device,pads,pad_net_declarations:c.pad_net_declarations,
   unmatched_declarations:c.pad_net_declarations.filter(n=>!pads.some(p=>p.atom.id===n.local_pad_id)),
   instance_atoms:active.filter(a=>a.id===c.component.id||
    (a.type==='ATTR'&&a.data?.parentId===c.component.id)||
    c.pad_net_declarations.some(n=>n.id===a.id)).map(wrap),
   transform:{coordinate_frame:'pcb-source',data:c.component.data,application:'not-applied'},
   geometry:'original-source-values',engineering_verification:'not-run'};
 });
 const touched=new Set(components.flatMap(c=>c.pad_net_declarations.filter(n=>n.net_name!=='').map(n=>n.net_name)));
 const netContext=[...touched].sort().map(name=>{
  const declarations=all.flatMap(c=>c.pad_net_declarations.filter(n=>n.net_name===name)
   .map(n=>({...n,selection:selected.has(c.component.id)?'selected':'external'})));
  // Include every netName-bearing atom, including unknown future copper types.
  // The net-name relation is context only; it never establishes route ownership.
  const atoms=active.filter(a=>a.type!=='COMPONENT'&&a.type!=='ATTR'&&a.data?.netName===name).map(wrap);
  const netDeclarations=active.filter(a=>{
   if(a.type!=='NET')return false;
   try{const id:unknown=JSON.parse(a.id);return Array.isArray(id)&&id.length===2&&id[0]==='NET'&&id[1]===name;}catch{return false;}
  }).map(wrap);
  return {name,declarations,net_declarations:netDeclarations,atoms,
   external_declarations:declarations.filter(n=>n.selection==='external'),
   boundary:'not-geometrically-resolved',copy_policy:'context-only-do-not-copy-whole-net',
   copper_continuity:'not-verified'};
 });
 const libraryIds=new Set(components.filter(c=>c.footprint.state==='observed').map(c=>c.footprint.reference.value!));
 const libraries=binding.observation.documents.filter(d=>libraryIds.has(d.uuid)).map(d=>({
  source:{path:binding.path,sha256:binding.observation.source.sha256,document_uuid:d.uuid,
   document_type:d.doc_type,line:d.start_line},document:d,coordinate_frame:'footprint-local',
  dependency_closure:'not-verified',instance_overrides:'not-applied'}));
 const assigned=new Set([...components.flatMap(c=>c.instance_atoms.map(a=>a.atom.id)),
  ...netContext.flatMap(n=>[...n.atoms,...n.net_declarations].map(a=>a.atom.id))]);
 const boardContext=active.filter(a=>contextTypes.has(a.type)).map(wrap);
 for(const a of boardContext)assigned.add(a.atom.id);
 const remaining=active.filter(a=>!assigned.has(a.id)).map(wrap);
 const unresolved=components.flatMap(c=>[
  ...(c.footprint.state!=='observed'?[{component_id:c.component.id,issue:'unresolved-footprint'}]:[]),
  ...(c.footprint.state==='observed'&&c.pads.length===0?[{component_id:c.component.id,issue:'no-observed-template-pads'}]:[]),
  ...c.pads.filter(p=>p.state!=='named-declaration').map(p=>({component_id:c.component.id,issue:p.state,pad_id:p.atom.id})),
  ...c.pads.filter(p=>p.number.state!=='explicit').map(p=>({component_id:c.component.id,issue:'unknown-pad-number',pad_id:p.atom.id})),
  ...c.pads.filter(p=>p.number.state==='explicit'&&c.pads.filter(q=>q.number.value===p.number.value).length>1)
   .map(p=>({component_id:c.component.id,issue:'repeated-template-pad-number',pad_id:p.atom.id})),
  ...c.unmatched_declarations.map(n=>({component_id:c.component.id,issue:'unmatched-pad-declaration',declaration_id:n.id}))]);
 // Guard against accidental report loss when future atom categories are added.
 if(new Set([...assigned,...remaining.map(a=>a.atom.id)]).size!==byId.size)throw new Error('PCB atom partition incomplete');
 return structuredClone({schema_version:1,kind:'jlceda-source-pcb-module-selection',
  selection:{path:binding.path,sha256:binding.observation.source.sha256,board:binding.board,
   pcb_uuid:pcbUuid,component_ids:[...selected].sort(),binding_basis:bindingBasis},components,library_documents:libraries,
  net_context:netContext,board_context:boardContext,remaining_board_atoms:remaining,
  tombstones:doc.atoms.filter(a=>a.deleted).map(wrap),unresolved,
  summary:{selected_components:components.length,template_pads:components.reduce((n,c)=>n+c.pads.length,0),
   named_pad_declarations:components.reduce((n,c)=>n+c.pads.filter(p=>p.state==='named-declaration').length,0),
   touched_net_names:netContext.length,external_pad_declarations:netContext.reduce((n,c)=>n+c.external_declarations.length,0),
   context_net_atoms:netContext.reduce((n,c)=>n+c.atoms.length,0),unresolved:unresolved.length,
   remaining_board_atoms:remaining.length,active_board_atoms:active.length},
  reuse:{state:'source-only',copy_ready:false,host_write:'not-authorized-by-this-result',
   blockers:['source-eligibility-not-verified','module-boundary-not-resolved','instance-geometry-not-resolved',
    'target-library-and-layer-mapping-required','host-save-reload-readback-required','electrical-and-drc-not-run']},
  limits:['Explicit PCB instance selection, not automatic functional discovery or a target import plan.',
   'PAD_NET is a source declaration. Empty, missing, conflicting or duplicate declarations never imply NC or physical copper continuity.',
   'Footprint-local pad geometry and PCB component transforms are preserved separately; no unit, rotation, mirror, layer or instance override is inferred.',
   'All matching netName-bearing atoms are context, including far-away/shared copper. No clipping, route ownership, island or external-boundary proof.',
   'Board context, unassigned active atoms and tombstones are preserved. Unknown atom semantics remain unsupported, not silently discarded.',
   'No live library/geometry measurement, placement/routing transfer, save/reload, simulation, DRC or manufacturing acceptance.']});
}
