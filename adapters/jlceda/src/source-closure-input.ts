import {observePageSelection} from './enet-page-census.js';
import {pcbIdentityIndex} from './pcb-identity.js';
import {stableJson} from './project-tree.js';
import {createHash} from 'node:crypto';
import type {ScopedBoundProject} from './source-context.js';
import {observeProjectReadOnly,safeSegment} from './source-project.js';
import {verifyIndependentRevisionWitness, type AuthorityVerifier, type RevisionArtifactObservation,
  type RevisionAuthorityObservation, type RevisionRunContext} from './independent-revision-witness-verifier.js';
import {deriveScopedMultiunitSource} from './scoped-multiunit-source.js';
import {symbolPins, observeCorrespondence} from './source-correspondence.js';

type Correspondence=ReturnType<typeof observeCorrespondence>;
type Description=Correspondence['components'][number];
type Json=Record<string,any>;
const object=(v:unknown):v is Json=>typeof v==='object'&&v!==null&&!Array.isArray(v);
const text=(v:unknown):v is string=>typeof v==='string'&&v.length>0;
const digest=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{64}$/i.test(v);
const sha=(v:any)=>createHash('sha256').update(stableJson(v)).digest('hex');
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
// Only an exact selected-page witness can link a DEVICE template to a unit.
// Keep instance claims and cross-file correspondence unchanged.
function unitEvidence(project:ScopedBoundProject,board?:string,page?:string) {
  const bindings=project.bindings.filter(b=>b.doc_type==='SCH_PAGE'&&b.uuid===page&&b.board===board);
  const binding=bindings[0];
  if(!board||!page||!binding||bindings.length!==1||!binding.observation.documents)return;
  const docs=new Map(binding.observation.documents.map(d=>[d.uuid,d]));
  const atoms=docs.get(binding.uuid)?.atoms.filter(a=>!a.deleted)??[];
  const byId=new Map(atoms.map(a=>[a.id,a]));
  const owners=new Map<string,Set<string>>();
  for(const {type,data} of atoms)if(type==='ATTR'&&data?.key==='Unique ID'&&text(data.value)&&text(data.parentId)){
    const ids=owners.get(data.value)??new Set<string>();ids.add(data.parentId);owners.set(data.value,ids);
  }
  const repeated=new Set([...owners].filter(([,ids])=>ids.size>1).map(([uid])=>uid));
  const witnesses=new Map<string,ReturnType<typeof deriveScopedMultiunitSource>[number]>();
  if(repeated.size)try{
    for(const w of deriveScopedMultiunitSource(binding))witnesses.set(w.unique_id,w);
  }catch{ /* Invalid or incomplete page: retain conflict for every repeated UID. */ }
  const resolveGroup=(uid:string,rows:Description[])=>{
    const w=witnesses.get(uid);
    if(!w||w.units.length!==rows.length||new Set(rows.map(c=>c.source.atom_id)).size!==rows.length)return;
    const doc=docs.get(w.symbol);
    if(!doc||doc.doc_type!=='SYMBOL')return;
    const units=new Map(w.units.map(u=>[u.primitive_id,u]));
    const resolved=new Map<string,UnitEvidence>();
    const meta=docs.get(w.device)?.atoms.find(a=>!a.deleted&&a.type==='META');
    if(!meta)return;
    const base={path:binding.path,sha256:binding.observation.source.sha256};
    const device_symbol={value:w.symbol,source:{...base,document_type:'DEVICE',document_uuid:w.device,
      line:meta.line,atom_id:meta.id,field:'/attributes/Symbol'}};
    const template=symbolPins(binding,rows[0]!.component,{state:'observed',document:doc});
    const byPin=new Map([...template.pins,...template.other_part_pins].map(pin=>[pin.source.atom_id,pin]));
    const parts=new Map(doc.atoms.filter(a=>!a.deleted&&a.type==='PART').map(a=>[a.id,a]));
    for(const c of rows){
      const unit=units.get(c.source.atom_id),direct=c.identifiers.symbol;
      const part=unit&&parts.get(unit.part_id);
      if(!unit||c.source.document_type!=='SCH_PAGE'||c.source.document_uuid!==page||c.board!==board||
         !part||c.source.path!==base.path||c.source.sha256!==base.sha256||byId.get(c.source.atom_id)?.line!==c.source.line||
         c.pins.part_id!==unit.part_id||c.identifiers.device.value!==w.device||c.identifiers.designator.value!==w.designator||
         (direct.state!=='missing'&&direct.value!==w.symbol))return;
      const source_part={...base,document_type:'SYMBOL',document_uuid:w.symbol,line:part.line,atom_id:part.id};
      const pins:UnitEvidence['pins']=[];
      for(const expected of unit.pins){
        const pin=byPin.get(expected.source_pin_id);
        if(!pin||pin.number.value!==expected.number||pin.name.value!==expected.name)return;
        pins.push(pin);
      }
      resolved.set(unit.primitive_id,{device_symbol,source_part,pins});
    }
    return resolved;
  }
  const multipart=new Set([...docs.values()].filter(doc=>doc.doc_type==='SYMBOL'&&
    doc.atoms.filter(a=>!a.deleted&&a.type==='PART').length>1).map(doc=>doc.uuid));
  function needsGroup(c:Description){
    if(multipart.has(c.identifiers.symbol.value??''))return true;
    return c.device.metadata?.some(m=>{
      const attrs=m.atom.data?.attributes;
      return object(attrs)&&multipart.has(attrs.Symbol);
    });
  }
  return {repeated,resolveGroup,needsGroup};
}
type UnitEvidence={pins:Description['pins']['pins'];source_part:Description['source'];
  device_symbol:{value:string;source:Description['source']}};

function primitive(c:Description,logical:string,bound:boolean,template?:UnitEvidence) {
  const pins=(template?.pins??c.pins.pins??[]).map(p=>({pin_id:p.source?.atom_id??null,number:ref(p.number),name:ref(p.name),
    source_locator:p.source, state:p.source&&p.number?.state==='explicit'?'observed':'unresolved',
    net:null,intentional_nc:'unknown'}));
  const footprint=ref(c.identifiers.footprint);
  if (hasPcbLocator(c.identifiers.footprint) && footprint.state==='observed') footprint.state='conflict';
  const state=bound&&footprint.state==='observed'&&c.identifiers.device.state==='explicit'&&
    c.identifiers.symbol.state==='explicit'&&c.identifiers.designator.state==='explicit'&&
    c.source.document_type==='SCH_PAGE'&&c.pins.state==='observed-part'&&text(c.pins.part_id)&&
    pins.length>0&&pins.every(p=>p.state==='observed'&&p.name.state==='observed')?'observed':'unresolved';
  return {primitive_id:c.source.atom_id,logical_component_id:logical,designator:ref(c.identifiers.designator),
    part_id:c.pins.part_id??null,source_locator:locator(c),
    identity:{unique_id:ref(c.identifiers.unique_id),parent_id:c.component?.data?.parentId??null,
      device:ref(c.identifiers.device),symbol:ref(c.identifiers.symbol),footprint},
    ...(template?{pin_basis:'device-symbol-part',device_symbol:template.device_symbol,source_part:template.source_part}:{}),pins,state};
}

const closureId=({closure_id,...body}:Json)=>'sha256:'+sha(body);

type RevisionReceipt={revision:string;run_id:string;authority_evidence_id:string;locator:string;
  enet_path:string;artifact_count:number;artifacts_sha256:string};

/** Library-only port. Build every claim from the bytes being compiled. A serialized
 * verification result, legacy witness or caller-supplied digest cannot stand in for the verifier. */
export function compileWitnessedPageClosure(manifest:string,files:ReadonlyMap<string,Buffer>,
    enet:{path:string;bytes:Buffer},board:string,page:string,ids:readonly string[],
    run:RevisionRunContext,authority:RevisionAuthorityObservation,verifier:AuthorityVerifier){
  enet.path.split('/').forEach(safeSegment);
  if(!Buffer.isBuffer(enet.bytes)||!enet.bytes.length||
    [...files.keys()].some(path=>path.toLowerCase()===enet.path.toLowerCase()))throw Error('Separate ENET input required');
  const project=observeProjectReadOnly(manifest,files,{project_uuid:run.project_uuid,enet,check_excluded_revisions:true});
  const w=project.revision_witness;
  if(!w.inventory.sha256||!w.enet_binding?.sha256||w.issues.length||
    w.blockers.some(b=>b.code!=='revision-witness-missing')||
    !project.bindings.some(b=>b.board===board&&b.doc_type==='PCB')||
    !project.bindings.some(b=>b.board===board&&b.uuid===page&&b.doc_type==='SCH_PAGE'))
    throw Error('Source revision preconditions failed');
  const identity={project_uuid:run.project_uuid,snapshot_id:w.source_snapshot_id,root_sha256:w.inventory.sha256};
  const common={...identity,revision:authority.observed_value,run_id:run.run_id,
    authority_evidence_id:authority.evidence_id,coverage:'complete' as const};
  const kinds=new Map(project.bindings.map(d=>[d.path,d.doc_type]));
  for(const d of project.excluded_design_files)kinds.set(d.path,'excluded');
  const artifacts:RevisionArtifactObservation[]=project.inventory.map(({path:locator,bytes,sha256})=>{
    const doc=kinds.get(locator);
    const kind=locator===manifest?'manifest':doc==='SCH_PAGE'?'schematic-page':doc==='PCB'?'pcb-page':
      doc?'binding':'inventory';
    return {...common,kind,locator,bytes,sha256};
  });
  artifacts.push({...common,kind:'enet',locator:enet.path,bytes:enet.bytes.length,sha256:w.enet_binding.sha256});
  const result=verifyIndependentRevisionWitness({
    snapshot:{...identity,inventory_sha256:w.inventory.sha256,inventory:project.inventory},
    authority:[authority],runs:[run],artifacts,expected_run_id:run.run_id
  },verifier);
  if(result.state!=='verified'||!result.revision||!result.authority_evidence_id)
    throw Error('Independent revision evidence incomplete or inconsistent');
  return pageClosure(project,enet.bytes,board,page,ids,'pcb-identity',{
    revision:result.revision,run_id:run.run_id,authority_evidence_id:result.authority_evidence_id,
    locator:authority.locator,enet_path:enet.path,artifact_count:artifacts.length,artifacts_sha256:sha(artifacts)});
}

/** One observed v2 export, compared with every bound page. No implied host scope. */
export function compileObservedPageClosure(project:ScopedBoundProject,raw:Buffer,board:string,page:string,
    ids:readonly string[],mode:'pages'|'pcb-identity'='pages'){
  return pageClosure(project,raw,board,page,ids,mode);
}

function pageClosure(project:ScopedBoundProject,raw:Buffer,board:string,page:string,
    ids:readonly string[],mode:'pages'|'pcb-identity',receipt?:RevisionReceipt){
  const {project_uuid,source_snapshot_id,enet_binding}=project.revision_witness;
  if(!project_uuid||!enet_binding||!board)throw Error('Missing project, board or ENET witness');
  if(mode!=='pages'&&mode!=='pcb-identity')throw Error('Unknown source closure mode');
  const selection=observePageSelection(project,raw,project_uuid,page);
  const {census}=selection;
  if(census.active_board!==board)throw Error('Selected page belongs to another board');
  const {active_page,active_board,export_source,inventory,manifest_sha256,pages,summary,enet_page_scope}=census;
  const correspondence=observeCorrespondence(project,'scoped-readonly');
  const out=sourceClosureBody(project,correspondence,{
    selected_board_uuid:board,selected_page_uuid:page,selected_unique_ids:ids,
    evidence_refs:[project.manifest_path,enet_binding.path],
    enet:{project_uuid,page_uuid:page,snapshot_id:source_snapshot_id,sha256:export_source.sha256,bytes:raw.length,
      revision:receipt?.revision??null}
  },mode==='pcb-identity'?pcbIdentityIndex(project,correspondence.components,selection):undefined,receipt);
  if(receipt)out.coverage.revision_receipt=receipt;
  if(mode==='pcb-identity')out.coverage.pcb_identity='same-board-declarations-v1';
  const states=new Map(census.components.map(c=>[c.uid,c.state]));
  const selected=out.logical_components.map(({unique_id}:Json)=>({uid:unique_id,state:states.get(unique_id)??'not-exported'}));
  for(const row of selected)if(row.state!=='active-page'){
    out.blockers.push({code:row.state==='multiple-pages'?'selected-page-ambiguous':'selected-page-unresolved',
      unique_id:row.uid,message:'Selected export identity lacks a unique exact active-page match',evidence_refs:[export_source.sha256]});
  }
  out.coverage.page_census={active_page,active_board,export_source,inventory,manifest_sha256,pages,summary,selected,
    enet_page_scope,sha256:sha(census),hierarchical_blocks:'unknown',hidden_nets:'unknown',atomic_snapshot:false};
  out.status='blocked';
  out.closure_id=closureId(out);
  return out;
}

/** Compile already observed bytes into the v1 source-closure input contract. */
export function compileSourceClosureInput(project:ScopedBoundProject, correspondence:Correspondence,
    options:SourceClosureOptions={}){
  const out=sourceClosureBody(project,correspondence,options);
  out.closure_id=closureId(out);
  return out;
}

function sourceClosureBody(project:ScopedBoundProject,correspondence:Correspondence,options:SourceClosureOptions,
    identity?:ReturnType<typeof pcbIdentityIndex>,receipt?:RevisionReceipt){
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
  const sourceSnapshotId=text(witness?.source_snapshot_id)?witness.source_snapshot_id:null;
  if(options.snapshot_id!==undefined&&options.snapshot_id!==sourceSnapshotId)throw Error('Source snapshot mismatch');
  const sourceProjectUuid=text(witness?.project_uuid)?witness.project_uuid:null;
  // Legacy observed claims explicitly have verification='not-run'.
  const sourceRevision=receipt?.revision??null;
  if(options.revision!==undefined&&options.revision!==sourceRevision)throw Error('Source revision mismatch');
  if(!sourceRevision)
    blockers.push({code:'revision-unbound',message:'Source revision witness is not independently observed',evidence_refs:[]});
  if(!options.enet?.sha256||!digest(options.enet.sha256))
    blockers.push({code:'revision-export-unbound',message:'ENET export digest is not bound to this source snapshot',evidence_refs:[]});
  else if(!sourceSnapshotId||!text(options.enet.snapshot_id)||options.enet.snapshot_id!==sourceSnapshotId||
      !sourceRevision||options.enet.revision!==sourceRevision||options.enet.sha256!==witness.enet_binding?.sha256||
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
  const selectedIds=new Set(components.map(c=>c.identifiers.unique_id.value));
  for(const uid of wanted)if(!selectedIds.has(uid))
    blockers.push({code:'selected-unique-id-missing',message:'Requested source identity not found',unique_id:uid,evidence_refs:[]});
  const pageEvidence=unitEvidence(project,selectedBoard,selectedPage);
  const logical_components:any[]=[];
  const primitives:any[]=[];
  const dependencies:any[]=[];
  const relations:any[]=[];
  for(const [key,rows] of groups) {
    const first=rows[0]!,uid=first.identifiers.unique_id.value!,logical='logical:'+uid;
    const ids=rows.map(c=>c.source.atom_id);
    const multi=rows.length>1||pageEvidence?.repeated.has(uid)||pageEvidence?.needsGroup(first);
    const units=multi?pageEvidence?.resolveGroup(uid,rows):undefined;
    const complete=!multi||!!units;
    if(!complete)blockers.push({code:'multiunit-identity-ambiguous',message:'Multi-unit identity requires complete logical-unit evidence',logical_component_id:logical,evidence_refs:rows.map(c=>c.source.sha256)});
    logical_components.push({logical_component_id:logical,unique_id:uid,board:first.board,
      primitive_ids:ids,expected_primitive_count:rows.length,state:complete?'candidate':'conflict',
      evidence_refs:rows.map(c=>c.source.sha256)});
    for(const c of rows) {
      const template=units?.get(c.source.atom_id);
      const p=primitive(c,logical,complete&&!!sourceRevision&&!!pageEvidence,template);primitives.push(p);
      if(template&&c===first)relations.push({from_id:p.identity.device.value,to_id:template.device_symbol.value,
        kind:'device-symbol',state:'observed',source_locator:template.device_symbol.source,evidence_refs:[c.source.sha256]});
      for(const kind of ['device','symbol'] as const)if(p.identity[kind].state!=='observed')
        blockers.push({code:'primitive-'+kind+'-locator-missing',message:'Direct instance '+kind+' is missing or unresolved',primitive_id:p.primitive_id,evidence_refs:[c.source.sha256]});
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
    if(complete&&first.source.document_type==='SCH_PAGE') {
      if(identity){
        const match=identity(rows);
        const evidence_refs=rows.map(c=>c.source.sha256);
        if(!match)blockers.push({code:'pcb-lineage-unresolved',message:'Incomplete or conflicting board identity or pad declarations',logical_component_id:logical,evidence_refs});
        relations.push({from_id:logical,to_id:uid,kind:'schematic-pcb',...(match??{state:'unknown',evidence_refs})});
        continue;
      }
      const pcb=multi?undefined:correspondence.correspondences.find(x=>x.board===first.board&&x.unique_id===uid);
      if(!pcb||pcb.state!=='identity-candidate')blockers.push({code:'pcb-lineage-unresolved',message:'PCB corroboration is not an unambiguous identity candidate',logical_component_id:logical,evidence_refs:[]});
      relations.push({from_id:logical,to_id:uid,kind:'schematic-pcb',state:pcb?.state==='identity-candidate'?'observed':'unknown',evidence_refs:[]});
    }
  }
  const documents=project.bindings.map(({uuid,board,parent,path,doc_type,observation})=>{
    const doc=observation.documents?.find(d=>d.uuid===uuid&&d.doc_type===doc_type);
    const meta=doc?.atoms.filter(a=>!a.deleted&&a.type==='META')??[];
    return {uuid,board:board??null,parent:parent??null,doc_type,locator:path,state:'observed',
      head_line:doc?.start_line??null,meta_line:meta.length===1?meta[0]!.line:null,
      source_hash:observation.source.sha256,evidence_refs:[observation.source.sha256]};
  });
  const byType=(type:string)=>documents.filter(d=>d.doc_type===type);
  const pages=byType('SCH_PAGE'),pcbs=byType('PCB');
  const excluded=project.excluded_design_files.map(({path,sha256,...identity})=>({
    ...identity,locator:path,state:'excluded',source_hash:sha256,evidence_refs:[sha256]}));
  const excludedPcbs=excluded.filter(e=>e.doc_type==='PCB');
  if(excludedPcbs.length) blockers.push({code:'unassigned-pcb-not-analyzed',message:'Unassigned PCB files are excluded from electrical closure',evidence_refs:excludedPcbs.flatMap(p=>p.evidence_refs)});
  const simulations=excluded.filter(e=>e.reason==='simulation-not-analyzed');
  if(simulations.length)blockers.push({code:'simulation-files-unmapped',message:'Simulation files are excluded from electrical closure',evidence_refs:simulations.flatMap(s=>s.evidence_refs)});
  if(!selectedPage||!selectedBoard||pages.length!==1||pages[0]?.uuid!==selectedPage||pages[0].board!==selectedBoard)blockers.push({code:'pages-not-fully-mapped',message:'The emitted export does not prove complete page coverage',evidence_refs:pages.map(p=>p.source_hash)});
  blockers.push({code:'pin-pad-mapping-unverified',message:'Pin to pad mapping has not been independently verified',evidence_refs:[]});
  const electrical_state=options.enet?'emitted-only':'unknown';
  if(electrical_state==='emitted-only')blockers.push({code:'electrical-scope-emitted-only',message:'Emitted ENET scope cannot claim design-wide coverage',evidence_refs:[options.enet?.sha256]});
  const inventory_state=project.revision_witness?.inventory?.coverage==='complete'&&project.inventory.length===project.summary.files?'complete':'partial';
  const source_project={snapshot_id:sourceSnapshotId,root_sha256:witness?.inventory?.sha256??null,
    revision:sourceRevision,project_uuid:sourceProjectUuid,manifest_locator:project.manifest_path};
  const scope={inventory_state,electrical_state,pages,schematics:byType('SCH'),panels:byType('PANEL'),boards:Object.entries((project.manifest.profile as any).boards??{}).map(([uuid,b]:any)=>({uuid,state:'observed',source_hash:project.revision_witness.manifest.sha256,evidence_refs:[project.revision_witness.manifest.sha256],name:b.title})),
    pcbs:[...pcbs,...excludedPcbs],simulations,exports:options.enet?[{page_uuid:options.enet.page_uuid??selectedPage??null,scope:options.enet.scope??'one-emitted-enet-export',export_hash:options.enet.sha256,bytes:options.enet.bytes??null,
      project_uuid:options.enet.project_uuid??null,snapshot_id:options.enet.snapshot_id??null,revision:sourceRevision,state:'observed',evidence_refs:[options.enet.sha256]}]:[]};
  const out:any={schema_version:1,kind:'m41-source-closure-input',closure_id:'',source_project,scope,primitives,logical_components,dependencies,relations,
    coverage:{component_count:correspondence.summary.components,selected_component_count:components.length,unresolved_components:correspondence.summary.unresolved_components,
      identity_candidates:correspondence.summary.identity_candidates,ambiguous_identities:correspondence.summary.ambiguous_identities,design_wide_coverage:'unverified'},
    blockers,unknowns,evidence_refs:[...(options.evidence_refs??[]),...project.inventory.slice(0,1).map(i=>i.sha256)],
    status:blockers.length?'blocked':'candidate'};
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
    if(p.pins.some((pin:any)=>pin.intentional_nc==='confirmed'&&(pin.net==null||pin.net==='')))throw Error('Empty net cannot be marked NC');
  }
  for(const l of input.logical_components)if(!Array.isArray(l.primitive_ids)||new Set(l.primitive_ids).size!==l.primitive_ids.length)throw Error('Duplicate logical primitive');
  if(input.closure_id!==closureId(input))throw Error('Closure digest mismatch');
  return {valid:true,status:input.status,blockers:input.blockers.length};
}
