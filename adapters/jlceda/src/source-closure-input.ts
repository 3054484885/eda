import {createHash} from 'node:crypto';
import type {ScopedBoundProject} from './source-context.js';
import type {observeCorrespondence} from './source-correspondence.js';

type Correspondence=ReturnType<typeof observeCorrespondence>;
type Description=Correspondence['components'][number];
type Json=Record<string,any>;
const object=(v:unknown):v is Json=>typeof v==='object'&&v!==null&&!Array.isArray(v);
const text=(v:unknown):v is string=>typeof v==='string'&&v.length>0;
const digest=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{64}$/i.test(v);
const stable=(v:any):string=>{
  if(Array.isArray(v))return '['+v.map(stable).join(',')+']';
  if(v&&typeof v==='object')return '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+stable(v[k])).join(',')+'}';
  return JSON.stringify(v);
};
const sha=(v:any)=>createHash('sha256').update(stable(v)).digest('hex');
const ref=(claim:any)=>claim?.state==='explicit'&&text(claim.value)?{state:'observed',value:claim.value,locators:claim.claims??[]}:
  {state:claim?.state??'unknown',value:null,locators:claim?.claims??[]};

export type SourceClosureOptions={
  snapshot_id?:string;
  selected_board_uuid?:string;
  selected_page_uuid?:string;
  selected_unique_ids?:readonly string[];
  revision?:string|null;
  enet?:{path?:string;sha256?:string;bytes?:number;project_uuid?:string;page_uuid?:string;scope?:string;snapshot_id?:string;revision?:string|null};
  evidence_refs?:readonly string[];
};

function locator(c:Description) {
  return {...c.source,field:'/component'};
}
function dependency(kind:string,claim:any,role:string,source:Description) {
  const r=ref(claim);
  return {kind,source_identity:r.value,locator:r.locators, resolution:r.state,
    target_namespace:null,evidence_refs:[source.source.sha256],role};
}
function hasPcbLocator(claim:any) {
  return Array.isArray(claim?.claims) && claim.claims.some((locator:any)=>locator?.source?.document_type==='PCB');
}
function primitive(c:Description,logical:string) {
  const pins=(c.pins.pins??[]).map((p:any)=>({pin_id:p.source?.atom_id??null,number:ref(p.number),name:ref(p.name),
    source_locator:p.source, state:p.source&&p.number?.state==='explicit'?'observed':'unresolved',
    net:null,intentional_nc:'unknown'}));
  const footprint=ref(c.identifiers.footprint);
  if (hasPcbLocator(c.identifiers.footprint) && footprint.state==='observed') footprint.state='conflict';
  const state=footprint.state==='observed'&&pins.every((p:any)=>p.state==='observed')?'observed':'unresolved';
  return {primitive_id:c.source.atom_id,logical_component_id:logical,designator:ref(c.identifiers.designator),
    part_id:c.pins.part_id??null,source_locator:locator(c),
    identity:{unique_id:ref(c.identifiers.unique_id),parent_id:c.component?.data?.parentId??null,
      device:ref(c.identifiers.device),symbol:ref(c.identifiers.symbol),footprint},
    pins,state};
}

/** Compile already observed bytes into the v1 source-closure input contract. */
export function compileSourceClosureInput(project:ScopedBoundProject, correspondence:Correspondence,
    options:SourceClosureOptions={}){
  if(!project||project.kind!=='jlceda-source-project-scoped-observation')throw Error('Scoped source project required');
  if(!correspondence||!Array.isArray(correspondence.components))throw Error('Source correspondence required');
  const selectedBoard=options.selected_board_uuid;
  const selectedPage=options.selected_page_uuid;
  const wanted=new Set(options.selected_unique_ids??[]);
  const components=correspondence.components.filter(c=>
    (!selectedBoard||c.board===selectedBoard)&&(!selectedPage||c.source.document_uuid===selectedPage)&&
    (wanted.size===0|| (c.identifiers.unique_id.state==='explicit'&&wanted.has(c.identifiers.unique_id.value!))));
  const blockers:any[]=[];
  const unknowns:any[]=[];
  const witness=project.revision_witness;
  const witnessRevision=Array.isArray(witness?.revision?.values)&&witness.revision.values.length===1&&text(witness.revision.values[0])
    ? witness.revision.values[0] : null;
  const sourceSnapshotId=text(witness?.source_snapshot_id)?witness.source_snapshot_id:null;
  const effectiveSnapshotId=text(options.snapshot_id)?options.snapshot_id:sourceSnapshotId;
  const sourceProjectUuid=text(witness?.project_uuid)?witness.project_uuid:null;
  const sourceRevision=witness?.state==='observed'&&witnessRevision ? witnessRevision : null;
  if(!project.revision_witness||project.revision_witness.state!=='observed')
    blockers.push({code:'revision-unbound',message:'Source revision witness is not independently observed',evidence_refs:[]});
  if(!options.enet?.sha256||!digest(options.enet.sha256))
    blockers.push({code:'revision-export-unbound',message:'ENET export digest is not bound to this source snapshot',evidence_refs:[]});
  else if(!effectiveSnapshotId||!text(options.enet.snapshot_id)||options.enet.snapshot_id!==effectiveSnapshotId||
      !sourceRevision||!text(options.enet.revision)||options.enet.revision!==sourceRevision||
      !sourceProjectUuid||!text(options.enet.project_uuid)||options.enet.project_uuid!==sourceProjectUuid)
    blockers.push({code:'revision-export-unbound',message:'ENET export digest lacks same snapshot, project and revision binding',evidence_refs:[options.enet.sha256]});
  if(selectedPage&&options.enet?.page_uuid&&options.enet.page_uuid!==selectedPage)
    blockers.push({code:'scope-mismatch',message:'ENET page differs from selected source page',evidence_refs:[]});
  if(!components.length)blockers.push({code:'no-selected-primitives',message:'No source primitives match the requested scope',evidence_refs:[]});
  const groups=new Map<string,Description[]>();
  for(const c of components) {
    const id=c.identifiers.unique_id;
    if(id.state!=='explicit'||!text(id.value)){blockers.push({code:'primitive-unique-id-missing',message:'Primitive Unique ID is unresolved',evidence_refs:[c.source.sha256]});continue;}
    const key=JSON.stringify([c.board,id.value]);const rows=groups.get(key)??[];rows.push(c);groups.set(key,rows);
  }
  const logical_components:any[]=[];
  const primitives:any[]=[];
  const dependencies:any[]=[];
  const relations:any[]=[];
  for(const [key,rows] of groups) {
    const first=rows[0]!,uid=first.identifiers.unique_id.value!,logical='logical:'+uid;
    const ids=rows.map(c=>c.source.atom_id);
    const unique=rows.length===1;
    if(!unique)blockers.push({code:'multiunit-identity-ambiguous',message:'Repeated Unique ID requires complete logical-unit evidence',logical_component_id:logical,evidence_refs:rows.map(c=>c.source.sha256)});
    logical_components.push({logical_component_id:logical,unique_id:uid,board:first.board,
      primitive_ids:ids,expected_primitive_count:rows.length,state:unique?'candidate':'conflict',
      evidence_refs:rows.map(c=>c.source.sha256)});
    for(const c of rows) {
      const p=primitive(c,logical);primitives.push(p);
      for(const [kind,claim] of [['device',c.identifiers.device],['symbol',c.identifiers.symbol],['footprint',c.identifiers.footprint]] as const)
        dependencies.push(dependency(kind,claim,'source-primitive',c));
      if(p.identity.footprint.state!=='observed')
        blockers.push({code:'primitive-footprint-locator-missing',message:'Primitive Footprint locator is missing or unresolved',primitive_id:p.primitive_id,evidence_refs:[c.source.sha256]});
      if(hasPcbLocator(c.identifiers.footprint))
        blockers.push({code:'source-footprint-from-pcb',message:'PCB derived Footprint cannot authenticate the source Footprint locator',primitive_id:p.primitive_id,evidence_refs:[c.source.sha256]});
      if(p.pins.length===0||p.pins.some((pin:any)=>pin.state!=='observed'))
        blockers.push({code:'primitive-pin-locator-missing',message:'Primitive pin locator is missing or unresolved',primitive_id:p.primitive_id,evidence_refs:[c.source.sha256]});
      relations.push({from_id:p.primitive_id,to_id:p.identity.device.value??null,kind:'primitive-device',state:p.identity.device.state,evidence_refs:[c.source.sha256]});
      relations.push({from_id:p.primitive_id,to_id:p.identity.footprint.value??null,kind:'device-footprint',state:p.identity.footprint.state,evidence_refs:[c.source.sha256]});
    }
    if(rows.length===1&&first.source.document_type==='SCH_PAGE') {
      const pcb=correspondence.correspondences.find(x=>x.board===first.board&&x.unique_id===uid);
      if(!pcb||pcb.state!=='identity-candidate')blockers.push({code:'pcb-lineage-unresolved',message:'PCB corroboration is not an unambiguous identity candidate',logical_component_id:logical,evidence_refs:[]});
      relations.push({from_id:logical,to_id:uid,kind:'schematic-pcb',state:pcb?.state==='identity-candidate'?'observed':'unknown',evidence_refs:[]});
    }
  }
  const pages=project.bindings.filter(b=>b.doc_type==='SCH_PAGE').map(b=>({uuid:b.uuid,locator:b.path,state:'observed',source_hash:b.observation.source.sha256,evidence_refs:[b.observation.source.sha256]}));
  const pcbs=project.bindings.filter(b=>b.doc_type==='PCB').map(b=>({uuid:b.uuid,locator:b.path,state:'observed',source_hash:b.observation.source.sha256,evidence_refs:[b.observation.source.sha256]}));
  const excludedPcbs=project.excluded_design_files.filter(e=>e.doc_type==='PCB').map(e=>({uuid:e.uuid,locator:e.path,state:'excluded',source_hash:e.sha256,evidence_refs:[e.sha256]}));
  if(excludedPcbs.length) blockers.push({code:'unassigned-pcb-not-analyzed',message:'Unassigned PCB files are excluded from electrical closure',evidence_refs:excludedPcbs.flatMap(p=>p.evidence_refs)});
  const simulations=project.excluded_design_files.filter(e=>e.reason==='simulation-not-analyzed').map(e=>({uuid:e.uuid??null,locator:e.path,state:'excluded',source_hash:e.sha256,evidence_refs:[e.sha256]}));
  if(simulations.length)blockers.push({code:'simulation-files-unmapped',message:'Simulation files are excluded from electrical closure',evidence_refs:simulations.flatMap(s=>s.evidence_refs)});
  if(!selectedPage||pages.length!==1)blockers.push({code:'pages-not-fully-mapped',message:'The emitted export does not prove complete page coverage',evidence_refs:pages.map(p=>p.source_hash)});
  blockers.push({code:'pin-pad-mapping-unverified',message:'Pin to pad mapping has not been independently verified',evidence_refs:[]});
  const electrical_state=options.enet?'emitted-only':'unknown';
  if(electrical_state==='emitted-only')blockers.push({code:'electrical-scope-emitted-only',message:'Emitted ENET scope cannot claim design-wide coverage',evidence_refs:[options.enet?.sha256]});
  const inventory_state=project.revision_witness?.inventory?.coverage==='complete'&&project.inventory.length===project.summary.files?'complete':'partial';
  const source_project={snapshot_id:effectiveSnapshotId,root_sha256:witness?.inventory?.sha256??null,
    revision:sourceRevision,project_uuid:sourceProjectUuid,manifest_locator:project.manifest_path};
  const scope={inventory_state,electrical_state,pages,boards:Object.entries((project.manifest.profile as any).boards??{}).map(([uuid,b]:any)=>({uuid,state:'observed',source_hash:project.revision_witness.manifest.sha256,evidence_refs:[project.revision_witness.manifest.sha256],name:b.title})),
    pcbs:[...pcbs,...excludedPcbs],simulations,exports:options.enet?[{page_uuid:options.enet.page_uuid??selectedPage??null,scope:options.enet.scope??'one-emitted-enet-export',export_hash:options.enet.sha256,bytes:options.enet.bytes??null,
      project_uuid:options.enet.project_uuid??null,snapshot_id:options.enet.snapshot_id??null,revision:options.enet.revision??null,state:'observed',evidence_refs:[options.enet.sha256]}]:[]};
  const out:any={schema_version:1,kind:'m41-source-closure-input',closure_id:'',source_project,scope,primitives,logical_components,dependencies,relations,
    coverage:{component_count:correspondence.summary.components,selected_component_count:components.length,unresolved_components:correspondence.summary.unresolved_components,
      identity_candidates:correspondence.summary.identity_candidates,ambiguous_identities:correspondence.summary.ambiguous_identities,design_wide_coverage:'unverified'},
    blockers,unknowns,evidence_refs:[...(options.evidence_refs??[]),...project.inventory.slice(0,1).map(i=>i.sha256)],
    status:blockers.length?'blocked':'candidate'};
  const copy={...out};delete copy.closure_id;out.closure_id='sha256:'+sha(copy);
  return out;
}

export function validateSourceClosureInput(input:unknown){
  if(!object(input)||input.schema_version!==1||input.kind!=='m41-source-closure-input')throw Error('Invalid source-closure input header');
  if(!['blocked','candidate'].includes(input.status))throw Error('Invalid source-closure status');
  if(!object(input.source_project)||![null,undefined].includes(input.source_project.revision)&&!text(input.source_project.revision))throw Error('Invalid source-project revision');
  if(!object(input.scope)||!['complete','partial','unknown'].includes(input.scope.inventory_state)||
     !['emitted-only','design-wide','unknown'].includes(input.scope.electrical_state))throw Error('Invalid source-closure scope');
  if(input.scope.electrical_state==='emitted-only'&&input.status==='candidate')throw Error('Emitted-only source closure cannot be candidate');
  if(!digest(String(input.closure_id??'').replace(/^sha256:/,'')))throw Error('Invalid closure id');
  if(!Array.isArray(input.primitives)||!Array.isArray(input.logical_components)||!Array.isArray(input.blockers))throw Error('Invalid source-closure collections');
  const ids=new Set<string>();
  for(const p of input.primitives){
    if(!object(p)||!text(p.primitive_id)||ids.has(p.primitive_id)||!object(p.source_locator))throw Error('Missing or repeated primitive locator');
    ids.add(p.primitive_id);
    if(!Array.isArray(p.pins))throw Error('Primitive pins missing');
    if(p.identity?.footprint?.locators?.some((l:any)=>l.source?.document_type==='PCB')||
       input.dependencies?.some((d:any)=>d.kind==='footprint'&&d.locator?.some((l:any)=>l.source?.document_type==='PCB')))
      throw Error('PCB footprint cannot authenticate source footprint');
    if(p.pins.some((pin:any)=>pin.intentional_nc==='confirmed'&&pin.net===''))throw Error('Empty net cannot be marked NC');
  }
  for(const l of input.logical_components)if(!Array.isArray(l.primitive_ids)||new Set(l.primitive_ids).size!==l.primitive_ids.length)throw Error('Duplicate logical primitive');
  const copy={...input};delete copy.closure_id;
  if(input.closure_id!=='sha256:'+sha(copy))throw Error('Closure digest mismatch');
  return {valid:true,status:input.status,blockers:input.blockers.length};
}
