import {isDeepStrictEqual} from 'node:util';
import {parseStrictJson} from './probe.js';
import type {ScopedBoundProject} from './source-context.js';
import {observeCorrespondence} from './source-correspondence.js';
import {projectWithExportGraph} from './scoped-multiunit-endpoints.js';

function counts(names:string[]) {
  const result=new Map<string,number>();
  for(const name of names)result.set(name,(result.get(name)??0)+1);
  return result;
}

/** Compact view of an in-process census. Never accept a serialized report as CLI input. */
export function focusSourceConflicts(report:ReturnType<typeof observeSourceCoverage>) {
  const {scope,summary,blockers,engineering_gate,engineering_verified,revision_authority}=report;
  const differences=report.differences.filter(d=>d.state==='different-or-incomplete');
  const names=new Set(differences.map(d=>d.enet_name));
  const nets=new Set<string>();
  if(summary.board_pcb_documents===1)for(const c of report.exported)for(const p of c.pins)
    if(names.has(p.net)&&p.pcb?.net.trim())nets.add(p.pcb.net);
  const page=new Map(report.page_rows.map(c=>[c.source.atom_id,c.source]));
  const pins=report.exported.flatMap(c=>c.pins.filter(p=>names.has(p.net)||(p.pcb&&nets.has(p.pcb.net)))
    .map(p=>({id:c.id,designator:c.designator,instance:p.primitive_id?page.get(p.primitive_id)??null:null,...p})));
  const base={schema_version:1,kind:'source-net-conflict-context',state:'candidate',scope,summary,blockers,
    engineering_gate,engineering_verified,revision_authority,producer_authenticated:false,design_wide_coverage:'unverified',
    connectivity:'not-inferred',differences,pins};
  // A net name is local to a PCB document. Do not merge names across layouts.
  if(summary.board_pcb_documents!==1)return {...base,reverse_scope:'requires-single-pcb',instances:null};
  const key=(doc:string,id:string)=>JSON.stringify([doc,id]);
  const groups=new Map(report.board_groups.map(g=>[g.uid,g]));
  const owners=new Map(report.pcb_rows.map(c=>[key(c.source.document_uuid,c.source.atom_id),c]));
  const declarations=new Map<string,typeof report.unpaired_pcb_declarations>();
  for(const d of report.unpaired_pcb_declarations) {
    const id=parseStrictJson(d.source.atom_id);
    if(!Array.isArray(id)||id.length!==4||id[0]!=='PAD_NET'||typeof id[1]!=='string'||id[2]!==d.number||
      typeof id[3]!=='string'||(d.pad&&id[3]!==d.pad.atom_id))
      throw Error('Invalid reverse PAD_NET locator');
    const k=key(d.source.document_uuid,id[1]);
    if(!owners.has(k))throw Error('Missing reverse PAD_NET owner');
    const list=declarations.get(k)??[];
    list.push(d);declarations.set(k,list);
  }
  const instances=[...declarations].flatMap(([k,rows])=>{
    const touched=[...new Set(rows.filter(d=>nets.has(d.net)).map(d=>d.net))];
    if(!touched.length)return [];
    const owner=owners.get(k)!,group=owner.uid===null?undefined:groups.get(owner.uid);
    return [{...owner,uid_group:group?.state??'unknown',uid_pcb_instances:group?.pcb.length??null,
      touched_nets:touched,unpaired_declarations:rows}];
  });
  return {...base,reverse_scope:'unpaired-declarations-on-touched-pcb-nets',instances};
}

/** Input is an in-process scoped observation. No host, revision or physical authority. */
export function observeSourceCoverage(project:ScopedBoundProject,board:string|null,page:string,enet:Buffer,projectId:string) {
  const selected=project.bindings.filter(b=>b.doc_type==='SCH_PAGE'&&b.board===board&&b.uuid===page);
  if(!board||selected.length!==1)throw Error('Unique board and page binding required');
  const {projection,graph}=projectWithExportGraph(selected[0]!,enet,projectId);
  const witness=project.revision_witness;
  if(witness.project_uuid!==projectId||witness.enet_binding?.sha256!==projection.export_source.sha256)
    throw Error('Missing or mismatched project and ENET digest in source observation');
  const {components,correspondences}=observeCorrespondence(project,'scoped-readonly');
  const groups=correspondences.filter(g=>g.board===board);
  const pcb=components.filter(c=>c.board===board&&c.source.document_type==='PCB');
  const boardDocuments=project.bindings.filter(b=>b.board===board&&b.doc_type==='PCB');
  const rawPads=boardDocuments.flatMap(b=>b.observation.views.filter(v=>v.uuid===b.uuid)
    .flatMap(v=>v.pad_nets.map(d=>JSON.stringify([b.uuid,d.id]))));
  const padKey=(s:{document_uuid:string;atom_id:string})=>JSON.stringify([s.document_uuid,s.atom_id]);
  const pads=pcb.flatMap(c=>c.pad_net_declarations);
  const boundPads=new Set(pads.map(d=>padKey(d.source)));
  if(boundPads.size!==pads.length||new Set(rawPads).size!==rawPads.length||
    rawPads.length!==pads.length||rawPads.some(k=>!boundPads.has(k)))throw Error('Incomplete or duplicate PCB declaration inventory');
  // Different declared numbers can still refer to the same local pad.
  const localPadKey=(d:typeof pads[number])=>JSON.stringify([d.source.document_uuid,d.component_id,d.local_pad_id]);
  const declarationsByLocalPad=counts(pads.map(localPadKey));

  const source=projection.components;
  const byId=new Map<string,typeof source>();
  for(const c of source)if(c.unique_id.value&&c.enet_component) {
    const list=byId.get(c.unique_id.value)??[];
    list.push(c);byId.set(c.unique_id.value,list);
  }
  const groupById=new Map(groups.map(g=>[g.unique_id,g]));
  const usedPads=new Set<string>();
  // Walk the full export, including keys missing on this page and pins with no named net.
  const exported=graph.components.map(entry=>{
    const owners=byId.get(entry.id)??[],group=groupById.get(entry.id);
    const exact=owners.length>0&&owners.every(c=>c.identity_state==='matched-identity'&&c.pin_coverage==='exact');
    const mapped=new Map<string,{c:typeof source[number];pin:typeof source[number]['pins'][number]}>();
    if(exact)for(const c of owners)for(const pin of c.pins) {
      const pointer=pin.enet_pin?.pointer;
      if(!pointer||mapped.has(pointer))throw Error('Missing or duplicate exact page pin');
      mapped.set(pointer,{c,pin});
    }
    const numbers=new Map(group?.number_candidates.map(row=>[row.number,row]));
    const pins=entry.pins.map(p=>{
      const match=mapped.get(p.source_pointer);
      const base={number:p.number,name:p.name,net:p.net,pointer:p.source_pointer,intentional_nc:'unknown',
        primitive_id:match?.c.primitive_id??null,source_pin:match?.pin.source??null};
      const unresolved=(reason:string)=>({...base,state:reason,pcb:null});
      if(!match)return unresolved('unresolved-page-pin');
      const {c,pin}=match;
      if(group?.state!=='identity-candidate'||!isDeepStrictEqual(group.schematic[0],c.source))
        return unresolved('missing-or-ambiguous-board-pair');
      if(group.comparisons?.designator!=='equal-source-claims'||group.comparisons.device!=='equal-source-claims')
        return unresolved('board-identity-conflict-or-unknown');
      const pair=numbers.get(p.number);
      const pad=pair?.pads[0],d=pair?.net_declarations[0];
      if(pair?.state!=='number-equality-candidate'||!pad||!isDeepStrictEqual(pair.pins[0],pin.source))
        return unresolved('missing-or-ambiguous-number');
      if(c.footprint_state==='conflict'||group.comparisons.footprint==='different-source-claims'||
        c.device_footprint?.value!==pad.document_uuid||entry.props.Footprint!==pad.document_uuid)
        return unresolved('footprint-conflict-or-unknown');
      if(!d||pair.net_declarations.length!==1||d.state!=='exact-template-reference'||
        !isDeepStrictEqual(d.template_pad,pad)||d.source.document_uuid!==group.pcb[0]?.document_uuid||
        d.component_id!==group.pcb[0]?.atom_id||d.local_pad_id!==pad.atom_id||
        declarationsByLocalPad.get(localPadKey(d))!==1)return unresolved('unresolved-pad-declaration');
      const key=padKey(d.source);
      if(usedPads.has(key))throw Error('PCB declaration reused');
      usedPads.add(key);
      const state=!p.net.trim()||!d.net_name.trim()?'empty-or-blank-net':d.net_name===p.net?'equal':'conflict';
      return {...base,state,pcb:{pad,source:d.source,net:d.net_name}};
    });
    return {id:entry.id,pointer:entry.source_pointer,designator:entry.props.Designator??null,
      state:!owners.length?'no-page-key':exact?'exact-page-pin-set':'unresolved-page-identity-or-pins',pins};
  });
  const endpoints=exported.flatMap(c=>c.pins);
  // A declaration is used at most once. Equality of intersection and both totals
  // therefore requires every endpoint on both sides, including reverse-only rows.
  const exportCounts=counts(endpoints.map(p=>p.net)),pcbCounts=counts(pads.map(d=>d.net_name));
  const conflicts=counts(endpoints.flatMap(p=>p.state==='conflict'&&p.pcb?[JSON.stringify([p.net,p.pcb.net])]:[]));
  const differences=[...conflicts].map(([key,paired])=>{
    const [enet_name,pcb_name]=JSON.parse(key) as [string,string];
    const export_total=exportCounts.get(enet_name)!,pcb_total=pcbCounts.get(pcb_name)!;
    return {enet_name,pcb_name,paired,export_total,pcb_total,
      state:boardDocuments.length===1&&paired===export_total&&paired===pcb_total?'same-declared-endpoint-set':'different-or-incomplete'};
  });
  const unpaired=pads.filter(d=>!usedPads.has(padKey(d.source))).map(d=>({
    source:d.source,number:d.pad_number,net:d.net_name,pad:d.template_pad,state:d.state}));
  const summary={
    page_primitives:source.length,page_pin_rows:source.reduce((n,c)=>n+c.pins.length,0),
    exact_page_primitives:source.filter(c=>c.pin_coverage==='exact').length,
    unidentified_page_primitives:source.filter(c=>c.identity_state==='unidentified-source-primitive').length,
    page_identity_conflicts_or_unknown:source.filter(c=>c.identity_state==='identity-conflict-or-unknown').length,
    page_only_primitives:source.filter(c=>c.identity_state==='source-only').length,
    export:graph.summary,export_without_page_key:exported.filter(c=>c.state==='no-page-key').length,
    unresolved_export_pins:endpoints.filter(p=>!p.source_pin).length,
    board_pcb_documents:boardDocuments.length,pcb_components:pcb.length,pcb_pad_nets:pads.length,
    empty_pcb_nets:pads.filter(d=>d.net_name==='').length,pcb_only_uid_groups:groups.filter(g=>g.state==='pcb-only').length,
    schematic_only_uid_groups:groups.filter(g=>g.state==='schematic-only').length,
    ambiguous_uid_groups:groups.filter(g=>g.state==='ambiguous').length,
    designator_disagreements:groups.filter(g=>g.comparisons?.designator==='different-source-claims').length,
    ambiguous_numbers:groups.flatMap(g=>g.number_candidates).filter(n=>n.state==='ambiguous').length,
    comparison:Object.fromEntries(counts(endpoints.map(p=>p.state))),
    differing_name_pairs:differences.length,same_set_name_pairs:differences.filter(d=>d.state==='same-declared-endpoint-set').length,
    unpaired_pcb_declarations:unpaired.length
  };
  return {schema_version:1,kind:'source-page-export-board-coverage',state:'candidate',engineering_gate:'blocked',
    engineering_verified:false,producer_authenticated:false,revision_authority:'unknown',design_wide_coverage:'unverified',
    scope:{board,page,enet_scope:'unknown',hierarchy:'unknown',simulation:'unknown',physical_mapping:'not-verified',drc:'not-run'},
    documents:project.bindings.map(b=>({path:b.path,uuid:b.uuid,board:b.board,parent:b.parent,type:b.doc_type,
      ...b.observation.source,bytes_state:'observed',endpoint_scope:b.uuid===page?'context-page':
        b.board===board&&b.doc_type==='PCB'?'board-declarations':'not-compared'})),
    excluded:project.excluded_design_files,auxiliary:project.auxiliary_files,revision_witness:witness,
    summary,exported,differences,unpaired_pcb_declarations:unpaired,
    page_rows:source.map(c=>({source:c.source,part_id:c.part_id,uid:c.unique_id.value,designator:c.designator.value,
      identity:c.identity_state,issues:c.identity_issues,pin_coverage:c.pin_coverage,pin_rows:c.pins.length,
      footprint_state:c.footprint_state,...(c.pin_coverage==='exact'?{}:{symbol:c.symbol,device_symbol:c.device_symbol,
        export_symbol:c.enet_component?.identity.Symbol??null,unresolved_pins:c.pins.map(p=>({source:p.source,number:p.number.value,state:p.state}))})})),
    pcb_rows:pcb.map(c=>({source:c.source,uid:c.identifiers.unique_id.value,designator:c.identifiers.designator.value,
      pad_nets:c.pad_net_declarations.length})),
    board_groups:groups.map(g=>({uid:g.unique_id,state:g.state,schematic:g.schematic,pcb:g.pcb,comparisons:g.comparisons,
      ambiguous_numbers:g.number_candidates.filter(n=>n.state==='ambiguous').map(n=>({number:n.number,pins:n.pins,pads:n.pads}))})),
    blockers:['revision-authority-unknown','enet-scope-unknown','hierarchy-and-simulation-unverified','physical-pin-pad-unverified','drc-not-run',
      ...(summary.exact_page_primitives!==source.length||summary.unresolved_export_pins||summary.export_without_page_key?['page-export-incomplete']:[]),
      ...(!boardDocuments.length||!endpoints.length||unpaired.length||endpoints.some(p=>p.state!=='equal')?['board-comparison-incomplete-or-conflicting']:[])]};
}
