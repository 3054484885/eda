import {pairModes} from './pair-modes.cjs';
/** Native E5 -> existing source endpoint/declaration consumers. No EDA calls. */
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {parseStrictJson,requireDPath} from './probe.js';
import {readSourceInput,recheckSourceInput} from './source-input.js';
import {inventory} from './project-inventory.js';
import {observeProjectReadOnly} from './source-project.js';
import {canvasGridControl,prepareCanvasComparison,prepareScopedPageContacts} from './source-endpoints.js';
import {archiveRequest,compareGeometry} from './archive-geometry.js';
import {observeSourceContacts} from './source-contacts.js';
import {joinWireTrace} from './source-wire-trace.js';
import {projectScopedMultiunitEndpoints} from './scoped-multiunit-endpoints.js';
import {deriveRa6e2PinLocators} from './ra6e2-pin-locator-candidates.js';
import {observeCorrespondence} from './source-correspondence.js';
import {observeSourceCoverage} from './source-coverage.js';
import {observeLayouts,observeLayoutChannels} from './source-layouts.js';
import {bindSourceTree} from './source-tree-bindings.js';
import {compileObservedPageClosure} from './source-closure-input.js';
import {observeEnetPages,observePageSelection} from './enet-page-census.js';
import {pageWireClaims,compareUnnamedWires} from './page-wire-claims.js';
import {pageSymbolKinds,labelContacts,unmappedPinLocations} from './source-labels.js';
import {observeFootprintClaims,observeBoundaryClaims,observeSelectedClaims} from './source-footprint-claims.js';
import {validateE5JobRunnerReceipt,validateE5HostReceiptAgainstJob,E5_JOB_RUNNER_SHA256} from './owned-e5-job-launcher.js';
import {ENGINE_SHA256} from './owned-host-probe.cjs';
import {validateOwnedE5CoordinatorRequest,verifyE5CoordinatorProjectFiles} from './owned-e5-coordinator.js';
import {selectPage} from './scoped-page-preflight.js';
import {validateReadOnlyFrame} from './owned-editor-probe.cjs';
import {validatePcbPadNets,comparePcbPadNets} from './pcb-pad-nets.cjs';
import {compareBindingDeclarations,compareBindingNames,compareNetlistPair,compareSourceBindings} from './paired-netlists.js';
import {verifyNativeE5Lifecycle} from './native-e5-lifecycle.js';

type Json=Record<string,any>;
const object=(value:unknown):value is Json=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const hash=(raw:Buffer|string)=>createHash('sha256').update(raw).digest('hex');
const hex=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{64}(?![\s\S])/u.test(value);
const requireThat=(ok:unknown,reason:string):void=>{if(!ok)throw Error('Native E5 readback rejected: '+reason);};
const equalFiles=(left:Map<string,Buffer>,right:Map<string,Buffer>)=>left.size===right.size&&[...left].every(([name,raw])=>right.get(name)?.equals(raw));
const sourceRows=(files:Map<string,Buffer>)=>[...files].map(([name,raw])=>({path:name,bytes:raw.length,sha256:hash(raw)})).sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
const SIDECARS=['coordinator-result.json','saved-snapshot/snapshot-seal.json','writer/launch.json','writer/lifecycle-observation.json',
  'writer/probe-result.json','writer/job-result.json','writer/supervisor-result.json','writer/final-project-inventory.json',
  'reader/launch.json','reader/lifecycle-observation.json','reader/probe-result.json','reader/job-result.json',
  'reader/supervisor-result.json','reader/archive-request.json'] as const;

export function validateNativeE5PrimitiveIds(value:unknown):readonly string[] {
  requireThat(Array.isArray(value)&&value.length>0&&value.length<=512&&value.every(id=>typeof id==='string'&&id.length>0&&id.length<=128&&!/[\x00-\x1f\x7f]/u.test(id))&&new Set(value).size===value.length,'explicit distinct primitive ID selection required');
  return Object.freeze([...(value as string[])]);
}
async function canonicalDirectory(requested:string) {
  const root=requireDPath(requested),actual=await fs.realpath(root),stat=await fs.lstat(root);
  requireThat(path.resolve(root)===root&&actual===root&&stat.isDirectory()&&!stat.isSymbolicLink(),'canonical unlinked D: run directory required');
  return root;
}
/** Validate exact raw and normalized renderer payloads, without authenticating their producer. */
export function verifyNativeE5ReaderFrame(probe:unknown,launch:unknown,request:unknown,archive:Buffer,enet:Buffer) {
  requireThat(object(probe)&&object(launch)&&object(request),'reader frame inputs must be objects');
  const host=probe as Json,run=launch as Json,operation=request as Json;
  const editor=host.host_observation?.editor,hand=editor?.handshake,frame=hand?.frame,payload=hand?.payload;
  requireThat(object(editor)&&object(hand)&&object(frame)&&object(payload)&&frame.reply?.ok===true&&typeof frame.reply.json==='string','raw reader frame missing');
  requireThat(host.mode==='project-export'&&host.design_write==='not-run'&&host.supervisor_run_id===run.supervisor_run_id&&
    host.pid===run.pid&&host.engine_sha256===ENGINE_SHA256&&host.host_observation?.active_before===true&&host.host_observation?.reused===false&&
    host.host_observation?.active_after_dispose===false&&editor.window_destroyed===true,'reader host/run identity mismatch');
  requireThat(typeof editor.session_id==='string'&&editor.session_id.length>0&&frame.sessionId===editor.session_id&&
    typeof frame.invocationId==='string'&&frame.invocationId.length>0&&hand.ack?.invocationId===frame.invocationId&&hand.ack?.ok===true&&
    hand.ack?.accepted===true&&hand.scope==='read-only-handshake'&&hand.design_write==='not-run','reader handshake identity mismatch');
  requireThat(Number.isSafeInteger(editor.renderer_id)&&editor.renderer_id>0,'reader renderer identity missing');
  const raw=parseStrictJson(frame.reply.json);
  requireThat(object(raw)&&object(raw.project_export)&&object(payload.project_export),'reader export envelope missing');
  const normalized=payload.project_export,original=(raw as Json).project_export;
  requireThat(normalized.status==='project-archive-exported-unverified'&&normalized.design_write==='not-run'&&normalized.engineering_verified===false&&
    isDeepStrictEqual(normalized.request,operation)&&isDeepStrictEqual(operation,{schema_version:1,kind:'owned-project-export-request',archiveOnly:true,captureEnet:true,
      maxBytes:786432,page:{project_uuid:run.project_uuid,page_uuid:run.page_uuid}}),'reader fixed export request mismatch');
  for(const [key,bytes,limit] of [['file',archive,786432],['enet',enet,1048576]] as const){
    const left=original[key],right=normalized[key];
    requireThat(object(left)&&object(right)&&left.sha256===null&&hex(right.sha256)&&Number.isSafeInteger(right.size)&&right.size>0&&right.size<=limit&&
      bytes.length===right.size&&hash(bytes)===right.sha256&&right.base64===bytes.toString('base64'),'reader artifact bytes/digest/base64 mismatch: '+key);
    // The main-process collector alone adds these two digest fields.
    left.sha256=hash(bytes);
  }
  requireThat(isDeepStrictEqual(raw,payload),'raw renderer frame differs from normalized payload');
  const tab=payload.after?.tabId;
  requireThat(typeof tab==='string'&&tab.length>0&&payload.project?.uuid===run.project_uuid&&payload.scope==='archive-context-only'&&
    payload.design_write==='not-run'&&payload.engineering_verified===false,'reader project/context mismatch');
  requireThat(payload.board_uuid===run.board_uuid&&['host-board-uuid','manifest-bound-host-board-uuid-unavailable'].includes(payload.board_identity),
    'reader board identity or observation basis mismatch');
  for(const context of [payload.after,normalized.before,normalized.after])requireThat(context?.uuid===run.page_uuid&&context?.parentProjectUuid===run.project_uuid&&
    context?.tabId===tab&&context?.documentType===1,'reader active page/tab changed');
  requireThat(normalized.enet.project_uuid===run.project_uuid&&normalized.enet.context_page_uuid===run.page_uuid&&
    normalized.enet.context_tab_id===tab&&normalized.enet.page_scope==='unknown'&&normalized.enet.revision_authority==='unknown','reader ENET scope cannot be upgraded');
  return {enet_sha256:hash(enet),enet_bytes:enet.length,archive_sha256:hash(archive),archive_bytes:archive.length,
    project_uuid:run.project_uuid,page_uuid:run.page_uuid,board_uuid:run.board_uuid,board_identity:payload.board_identity,session_id:editor.session_id,renderer_id:editor.renderer_id,
    invocation_id:frame.invocationId,producer_authenticated:false,revision_authority:'unknown',enet_page_scope:'unknown',atomic_snapshot:false};
}

/** Sidecar consistency only. This never authenticates a historical Job collector. */
export function verifyNativeE5JobSidecars(role:'writer'|'reader'|'pcb-reader',launch:Json,probe:Json,job:Json,life:Json,coordinatorRole:Json,probeBytes:Buffer) {
  const receipt=job.job?.receipt,rawJob=job.job?.raw_stdout_utf8,inspector=job.job?.job_exit_observation;
  const positive=(value:unknown)=>typeof value==='number'&&Number.isSafeInteger(value)&&value>0;
  requireThat(object(launch)&&object(probe)&&object(job)&&object(life)&&object(coordinatorRole),'native role sidecars missing');
  requireThat(job.state==='host-process-bound-candidate'&&job.engineering_verified===false&&job.job?.state==='candidate'&&
    job.job.engineering_verified===false&&life.engineering_verified===false&&
    [job,job.job,life,coordinatorRole,probe,launch,receipt,inspector].every(v=>object(v)&&v.error==null&&
      (!Object.hasOwn(v,'engineering_verified')||v.engineering_verified===false))&&
    typeof receipt.job_name==='string'&&receipt.job_name.trim().length>0&&
    job.job?.runner_sha256===E5_JOB_RUNNER_SHA256&&typeof rawJob==='string'&&
    Number.isSafeInteger(job.job.receipt_bytes)&&job.job.receipt_bytes===Buffer.byteLength(rawJob,'utf8')&&job.job.receipt_bytes<=16*1024&&
    isDeepStrictEqual(parseStrictJson(rawJob),receipt)&&validateE5JobRunnerReceipt(receipt,job.job.runner_pid,receipt?.job_name)&&
    (role!=='pcb-reader'||pairModes.some(m=>m.mode===launch.mode))&&
    validateE5HostReceiptAgainstJob(probe,receipt,role==='writer'?'e5-writer':role==='reader'?'project-export':launch.mode)&&
    receipt.exit_code===0&&job.job.runner_exit_code===0&&job.job.runner_signal===null&&life.exit_code===receipt.exit_code&&life.exited===true&&
    life.pid===launch.pid&&life.supervisor_run_id===launch.supervisor_run_id&&
    receipt.root_pid===launch.pid&&receipt.root_creation_filetime===launch.process_creation_filetime&&probe.engine_sha256===ENGINE_SHA256&&
    probe.supervisor_run_id===launch.supervisor_run_id&&job.host_receipt_sha256===hash(probeBytes)&&
    inspector?.active_process_count===0&&inspector?.job_name===receipt.job_name&&positive(inspector?.inspector_pid)&&inspector.inspector_pid!==job.job.runner_pid,
    'native Job/host sidecar binding mismatch: '+role);
  requireThat(launch.schema_version===1&&launch.kind==='e5-coordinator-host-launch'&&launch.role===role&&
    coordinatorRole.run_id===launch.supervisor_run_id&&coordinatorRole.root_pid===launch.pid&&
    coordinatorRole.state===job.state&&coordinatorRole.job_state===job.job.state&&coordinatorRole.host_receipt_sha256===job.host_receipt_sha256,
    'coordinator role differs from saved sidecars');
  return {state:'candidate-consistent',producer_authenticated:false,engineering_verified:false};
}

type Projection=ReturnType<typeof projectScopedMultiunitEndpoints>;
type Correspondence=ReturnType<typeof observeCorrespondence>;
const battery={digest:'b9abe8c76295043fb144d541829c020a641b37d10ccc54644ccf0f811133b496',
  board:'1bfbe5b1d177788a',page:'e187997236cb4f72b65467e1c5f6316f',pcb:'f61d39bb179e4f0994d11938c0c3db5e'};
const only=<T>(items:T[])=>items.length===1?items[0]:undefined;

/** In-process observations only. Check both directions on the selected nets, including external endpoints. */
export function compareBatteryEndpoints(projection:Projection,source:Pick<Correspondence,'components'|'correspondences'>) {
  const selected=projection.components.filter(c=>c.selected);
  requireThat(isDeepStrictEqual(selected.map(c=>c.primitive_id).sort(),['e1599','e1651'])&&
    selected.every(c=>c.source.document_uuid===battery.page&&c.pins.length===2),'expected frozen OpenBattery selection');
  const groups=source.correspondences.filter(g=>g.board===battery.board);
  const used=new Set<string>();
  const endpoints=projection.nets.flatMap(net=>net.endpoints.map(ep=>{
    const c=only(projection.components.filter(c=>c.unique_id.value===ep.component_id));
    const pin=c&&only(c.pins.filter(p=>p.number.value===ep.pin_id));
    const g=only(groups.filter(g=>g.unique_id===ep.component_id)),pair=g&&only(g.number_candidates.filter(p=>p.number===ep.pin_id));
    const pad=pair&&only(pair.pads),d=pair&&only(pair.net_declarations);
    const linked=c&&pin&&g&&pad&&d&&pair&&ep.source_mapping&&net.raw_name.trim().length>0&&
      c.identity_state==='matched-identity'&&c.pin_coverage==='exact'&&c.footprint_state!=='conflict'&&
      c.source.document_uuid===battery.page&&c.selected===ep.source_mapping.selected&&
      ep.membership===(c.selected?'selected':'external-mapped-page-pin')&&
      isDeepStrictEqual(c.source,ep.source_mapping.component_source)&&isDeepStrictEqual(pin.source,ep.source_mapping.pin_source)&&
      pin.state==='matched-pin'&&pin.enet_pin?.net===net.raw_name&&pin.enet_pin.pointer===ep.source_pointer&&
      g.state==='identity-candidate'&&isDeepStrictEqual(only(g.schematic),c.source)&&only(g.pcb)?.document_uuid===battery.pcb&&
      g.comparisons?.device==='equal-source-claims'&&g.comparisons.designator==='equal-source-claims'&&
      g.comparisons.footprint!=='different-source-claims'&&pair.state==='number-equality-candidate'&&
      isDeepStrictEqual(only(pair.pins),pin.source)&&c.device_footprint?.value===pad.document_uuid&&
      c.enet_component?.identity.Footprint===pad.document_uuid&&isDeepStrictEqual(d.template_pad,pad)&&
      d.state==='exact-template-reference'&&d.source.document_uuid===battery.pcb&&d.component_id===g.pcb[0]!.atom_id&&
      d.local_pad_id===pad.atom_id&&d.pad_number===ep.pin_id&&d.net_name.trim().length>0;
    if(linked)used.add(d.source.atom_id);
    const row=linked?{number:ep.pin_id,schematic_instance:c.source,symbol_binding:{basis:'instance-symbol',instance_symbol_claim:c.symbol},
      footprint_pad:pad,pcb_pad_net:{source:d.source,net_name:d.net_name}}:null;
    return {net:net.raw_name,endpoint:ep,row,state:!row?'unresolved':row.pcb_pad_net.net_name===net.raw_name?'equal':'conflict'};
  }));
  const names=new Set(projection.nets.map(n=>n.raw_name));
  const unmatched=source.components.filter(c=>c.board===battery.board&&c.source.document_uuid===battery.pcb)
    .flatMap(c=>c.pad_net_declarations.filter(d=>names.has(d.net_name)&&!used.has(d.source.atom_id)).map(d=>d.source));
  const components=selected.map(c=>({designator:c.designator.value,rows:endpoints.flatMap(e=>
    e.row?.schematic_instance.atom_id===c.primitive_id?[e.row]:[])}));
  const consistent=used.size===endpoints.length&&unmatched.length===0&&endpoints.every(e=>e.state==='equal')&&
    selected.every(c=>c.pins.every(p=>only(endpoints.filter(e=>e.endpoint.membership==='selected'&&
      e.endpoint.component_id===c.unique_id.value&&e.endpoint.pin_id===p.number.value))));
  return {components,comparison:{endpoints,unmatched_pcb_declarations:unmatched,
    state:consistent?'equal-source-declarations':'incomplete-or-conflicting',physical_mapping:'not-verified'}};
}

/** Every selected source pin is retained, including unmatched/ambiguous declarations. */
export function compareNativeE5PinDeclarations(projection:Projection,locators:ReturnType<typeof deriveRa6e2PinLocators>|ReturnType<typeof compareBatteryEndpoints>) {
  const selected=projection.components.filter(component=>component.selected);
  const rows=selected.flatMap(component=>component.pins.map(pin=>{
    const candidates=locators.components.filter(item=>item.designator===component.designator.value)
      .flatMap(item=>item.rows.filter(row=>row.number===pin.number.value&&row.schematic_instance.atom_id===component.primitive_id));
    const candidate=candidates.length===1?candidates[0]:null;
    const state=!candidate?'missing-or-ambiguous-source-declaration':pin.state!=='matched-pin'||!pin.enet_pin?'unmapped-selected-pin':
      candidate.pcb_pad_net.net_name===pin.enet_pin.net?'equal-source-net-declarations':'conflicting-source-net-declarations';
    return {primitive_id:component.primitive_id,logical_id:component.unique_id.value,designator:component.designator.value,
      number:pin.number.value,name:pin.name.value,source_pin:pin.source,enet_pin:pin.enet_pin,network_state:pin.network_state,
      footprint_pad:candidate?.footprint_pad??null,pcb_pad_net:candidate?.pcb_pad_net??null,source_symbol_binding:candidate?.symbol_binding??null,
      state,association:'same-number-declaration-candidate',physical_mapping:'not-verified',intentional_nc:'unknown'};
  }));
  const boundary=projection.nets.flatMap(net=>net.endpoints.filter(endpoint=>endpoint.membership!=='selected').map(endpoint=>({raw_name:net.raw_name,...endpoint})));
  const unknownExternal=boundary.filter(endpoint=>endpoint.membership!=='external-mapped-page-pin'||!endpoint.source_mapping);
  const unresolvedExternalComponents=[...new Set(unknownExternal.map(endpoint=>endpoint.component_id))].map(logicalId=>({logical_id:logicalId,
    source_candidates:projection.components.filter(component=>component.unique_id.value===logicalId).map(component=>({primitive_id:component.primitive_id,
      source:component.source,designator:component.designator,device:component.device,symbol:component.symbol,footprint:component.footprint,
      identity_state:component.identity_state,identity_issues:component.identity_issues,enet_component:component.enet_component}))}));
  const unresolvedSelected=selected.filter(component=>component.identity_state!=='matched-identity'||component.pin_coverage!=='exact');
  const footprint=selected.map(component=>({primitive_id:component.primitive_id,logical_id:component.unique_id.value,designator:component.designator.value,
    instance_claim:component.footprint,device_meta:component.device_footprint,inheritance:'not-verified',state:component.footprint_state}));
  return {rows,boundary_endpoints:boundary,unresolved_external_endpoints:unknownExternal,
    unresolved_external_components:unresolvedExternalComponents,
    selected_unresolved_components:unresolvedSelected.map(component=>({primitive_id:component.primitive_id,issues:component.identity_issues,pin_coverage:component.pin_coverage})),
    footprint_inheritance:footprint,
    summary:{selected_primitives:selected.length,selected_logical_components:new Set(selected.map(c=>c.unique_id.value).filter(v=>typeof v==='string')).size,
      selected_pin_rows:rows.length,equal_source_net_declarations:rows.filter(row=>row.state==='equal-source-net-declarations').length,
      conflicting_source_net_declarations:rows.filter(row=>row.state==='conflicting-source-net-declarations').length,
      unmapped_selected_pin_rows:rows.filter(row=>!['equal-source-net-declarations','conflicting-source-net-declarations'].includes(row.state)).length,
      internal_nets:projection.nets.filter(net=>net.state==='internal-interconnect').length,
      boundary_nets:projection.nets.filter(net=>net.state==='external-endpoints').length,boundary_endpoint_references:boundary.length,
      unresolved_external_endpoint_references:unknownExternal.length,footprint_inheritance_unverified:footprint.length},
    physical_mapping:'not-verified',engineering_verified:false};
}

type Project=ReturnType<typeof observeProjectReadOnly>;
type Capture={project:Project;binding:Project['bindings'][number];archive:Buffer;enet:Buffer;projectId:string;digest:string;files:Map<string,Buffer>};
async function readSidecars(requestedRun:string,names:readonly string[]){
  const run=await canonicalDirectory(requestedRun);
  const captured=new Map<string,Awaited<ReturnType<typeof readSourceInput>>>(),data=new Map<string,Json>();
  const capture=async(relative:string)=>{
    const requested=path.join(run,...relative.split('/')),stat=await fs.lstat(requested);
    requireThat(stat.isFile()&&!stat.isSymbolicLink()&&stat.nlink===1,'unlinked single-file evidence required: '+relative);
    const file=await readSourceInput(requested,16*1024*1024);requireThat(file.path===requested,'canonical evidence file required');captured.set(relative,file);return file.bytes;
  };
  for(const name of names){const raw=await capture(name),text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(raw);
    requireThat(text.charCodeAt(0)!==0xfeff,'BOM unsupported');const value=parseStrictJson(text);requireThat(object(value),'sidecar object required');data.set(name,value as Json);}
  return {run,captured,data,capture};
}
type CaptureObserver<T>=(capture:Capture,tree:unknown,context:ReturnType<typeof verifyNativeE5ReaderFrame>)=>T;
async function withNativeCapture<T>(requestedRun:string,observe:CaptureObserver<T>) {
  const {run,captured,data,capture}=await readSidecars(requestedRun,SIDECARS);
  const archive=await capture('reader/project-archive.epro2'),enet=await capture('reader/project-netlist.enet');
  const coordinator=data.get('coordinator-result.json')!,seal=data.get('saved-snapshot/snapshot-seal.json')!,reader=data.get('reader/launch.json')!;
  requireThat(coordinator.schema_version===1&&coordinator.kind==='owned-e5-coordinator-result'&&coordinator.state==='candidate-chain-observed'&&coordinator.engineering_gate==='blocked'&&coordinator.engineering_verified===false&&
    coordinator.revision_authority==='unknown'&&coordinator.request?.output_root===run,'coordinator native run boundary mismatch');
  requireThat(reader.schema_version===1&&reader.kind==='e5-coordinator-host-launch'&&reader.role==='reader'&&reader.mode==='project-export'&&
    reader.source_snapshot_id===seal.snapshot_id&&reader.source_root_sha256===seal.root_sha256,'reader saved snapshot lineage mismatch');
  const {observation:{observation,artifact},lifecycle}=await verifyNativeE5Lifecycle(run,async()=>{
    for(const role of ['writer','reader'] as const){
      const launch=data.get(role+'/launch.json')!,probe=data.get(role+'/probe-result.json')!,job=data.get(role+'/job-result.json')!;
      verifyNativeE5JobSidecars(role,launch,probe,job,data.get(role+'/lifecycle-observation.json')!,coordinator[role],captured.get(role+'/probe-result.json')!.bytes);
      requireThat(coordinator[role]?.run_root===path.join(run,role),'coordinator role run path mismatch');
    }
    const readerRoot=await canonicalDirectory(path.join(run,'reader','input','project')),savedRoot=await canonicalDirectory(path.join(run,'saved-snapshot','project'));
    requireThat(reader.project_uuid===hash(readerRoot),'reader path/project identity mismatch');
    const probe=data.get('reader/probe-result.json')!;
    const artifact=verifyNativeE5ReaderFrame(probe,reader,data.get('reader/archive-request.json'),archive,enet);
    const files=await inventory(savedRoot),readerFiles=await inventory(readerRoot),actualRows=sourceRows(files);
    requireThat(equalFiles(files,readerFiles)&&isDeepStrictEqual(actualRows,seal.inventory)&&hash(JSON.stringify(actualRows))===seal.root_sha256,'saved/reader complete inventory mismatch');
    const project=observeProjectReadOnly(seal.project_manifest,files,{project_uuid:reader.project_uuid,enet:{path:'reader/project-netlist.enet',bytes:enet}});
    const bindings=project.bindings.filter(row=>row.doc_type==='SCH_PAGE'&&row.uuid===reader.page_uuid&&row.board===reader.board_uuid);
    requireThat(bindings.length===1,'unique reader source page binding missing');
    const observation=observe({project,binding:bindings[0]!,archive,enet,projectId:reader.project_uuid,digest:seal.root_sha256,files},
      probe.host_observation.editor.handshake.payload.project,artifact);
    await Promise.all([...captured.values()].map(file=>recheckSourceInput(file)));
    const [savedAfter,readerAfter]=await Promise.all([inventory(savedRoot),inventory(readerRoot)]);
    requireThat(equalFiles(files,savedAfter)&&equalFiles(readerFiles,readerAfter),'source snapshot changed during endpoint observation');
    return {observation,artifact};
  });
  await Promise.all([...captured.values()].map(file=>recheckSourceInput(file)));
  const provenance={run_root:run,writer_run_id:data.get('writer/launch.json')!.supervisor_run_id,
    reader_run_id:reader.supervisor_run_id,reader_project_uuid:reader.project_uuid,saved_snapshot_id:seal.snapshot_id,
    saved_inventory_sha256:seal.inventory_sha256};
  const verification={lifecycle_verification_scope:'existing-v2-candidate-consistency',
    file_digests:Object.fromEntries([...captured].map(([name,file])=>[name,{bytes:file.bytes.length,sha256:hash(file.bytes)}]))};
  return {observation,provenance,verification,lifecycle,artifact};
}

/** Accept whole historical shapes only. A digest-only receipt never witnesses later derived fields. */
export function verifyStoredPair(stored:unknown,current:ReturnType<typeof compareNetlistPair>){
  const {endpoint_changes,...membership}=current;
  const {membership_changes,...reverse}=membership;
  const {pcb_only_pins,same_name_different_endpoints,...basic}=reverse;
  if(isDeepStrictEqual(stored,current))return 'endpoint-changes';
  if(current.census)throw Error('Stored census report differs from replay');
  if(current.instance_pins)throw Error('Stored instance pin report differs from replay');
  if(isDeepStrictEqual(stored,membership))return 'membership-changes';
  if(isDeepStrictEqual(stored,reverse))return 'reverse-pins';
  if(!current.netlist_file){
    if(isDeepStrictEqual(stored,basic))return 'counts-and-differences';
    if(isDeepStrictEqual(stored,{pcb_sha256:current.pcb.sha256,schematic_sha256:current.schematic.sha256,atomic_snapshot:false}))return 'digests-only';
  }
  throw Error('Stored paired netlist report differs from replay');
}

function readPairFrame(probe:Json,launch:Json,co:Json,fileMode:boolean){
  const host=probe.host_observation,editor=host?.editor,hand=editor?.handshake,invocation=hand?.ack?.invocationId;
  requireThat(host?.active_before===true&&host.reused===false&&host.active_after_dispose===false&&editor?.window_destroyed===true&&
    Number.isSafeInteger(editor.renderer_id)&&editor.renderer_id>0&&editor.ui_scope===launch.mode&&
    probe.design_write==='not-run'&&editor.design_write==='not-run'&&hand?.design_write==='not-run'&&hand.scope==='read-only-handshake'&&
    hand.ack?.accepted===true&&hand.ack.ok===true&&typeof invocation==='string'&&invocation.trim()&&
    typeof editor.session_id==='string'&&editor.session_id.trim(),'paired host scope or handshake mismatch');
  requireThat(isDeepStrictEqual(validateReadOnlyFrame(hand.frame,editor.session_id,invocation),hand.payload)&&
    isDeepStrictEqual(parseStrictJson(hand.frame.reply.json),hand.payload),'paired frame differs from payload');
  const {pair,pads}=hand.payload;
  requireThat(Object.hasOwn(co,'file_sha256')===fileMode,'unexpected file digest scope');
  if(!fileMode)return {pair,pads};
  const file=pair?.schematic?.netlist_file;
  requireThat(object(file)&&Object.keys(file).sort().join(',')==='base64,size'&&typeof file.base64==='string'&&file.base64.length<=1398104&&
    hash(Buffer.from(file.base64,'base64'))===co.file_sha256,'paired ENET file digest mismatch');
  return {pair:{...pair,schematic:{...pair.schematic,netlist_file:{...file,sha256:co.file_sha256}}},pads};
}

// Pre-endpoint coordinator reports have no schema discriminator. Do not accept
// a newly truncated report simply because it resembles an older shape.
const legacyPairs=new Map([
  ['7e683c73034c00d2596f2fbe6fa2ae6f6398dcd2dc1e5bcafcc1ba3b6bd896eb','digests-only'],
  ['d99e5012d6e4c01626672b1480f7144dfce197a6dfe81d75ff70f8d8ee8a52f7','counts-and-differences'],
  ['cc7aefed64cd7f16f1b30c9849f6aabab449911f76b0f2df8cbf32c799a24716','reverse-pins'],
  ['ce88d0ead6e720d33f0c739905487ef416dea3d9bf09e1ee495ef9c865a43575','reverse-pins'],
]);

/** Cross-run replay. No executable or file location is taken from a historical receipt. */
export async function observeNativeE5Pair(nativeRun:string,requestedPair:string,declarationsRequested:boolean|'names'=false){
  return (await withPairedCapture(nativeRun,requestedPair,declarationsRequested,()=>null)).pair;
}

async function withPairedCapture<T>(nativeRun:string,requestedPair:string,declarationsRequested:boolean|'names',observe:CaptureObserver<T>){
  if(typeof declarationsRequested!=='boolean'&&declarationsRequested!=='names')throw Error('Unsupported binding replay option');
  const role='pcb-reader',names=['launch-request','launch','lifecycle-observation','job-result','probe-result','external-project-comparison'];
  const {run,captured,data}=await readSidecars(requestedPair,['coordinator-result.json',...names.map(n=>role+'/'+n+'.json')]);
  const get=(name:string)=>data.get(role+'/'+name+'.json')!;
  const co=data.get('coordinator-result.json')!,launch=get('launch'),probe=get('probe-result'),life=get('lifecycle-observation');
  const spec=pairModes.find(m=>m.mode===launch.mode),root=path.join(run,role);
  if(!spec||spec.key==='ipc')throw Error('Unsupported pair mode');
  if(declarationsRequested==='names'&&spec.key!=='units')throw Error('Unit pins required for name replay');
  if(declarationsRequested===true&&spec.key!=='bindings')throw Error('Source bindings required for declaration replay');
  const fileMode=spec.key==='file';
  verifyNativeE5JobSidecars(role,launch,probe,get('job-result'),life,co[role],captured.get(role+'/probe-result.json')!.bytes);
  const request=validateOwnedE5CoordinatorRequest(co.request);
  const {pid,process_creation_filetime,...started}=launch;
  requireThat(co.schema_version===1&&co.kind===spec.kind&&
    co.state===spec.state&&co.engineering_gate==='blocked'&&
    co.engineering_verified===false&&co.revision_authority==='unknown'&&co[role].run_root===root&&co[role].error===null&&co.error==null&&
    co.evidence_trust==='direct-launch-byte-consistency-candidate'&&probe.process_exit==='external-observation-required'&&
    typeof probe.owned_host_session_id==='string'&&probe.owned_host_session_id.trim()&&
    request.output_root===run&&request.source_root===path.join(nativeRun,'saved-snapshot','project')&&
    request.executable_sha256===launch.executable_sha256&&launch.exe===path.join(request.runtime_root,'lceda-pro.exe')&&
    isDeepStrictEqual(started,get('launch-request'))&&life.engineering_verified===false&&life.census_error===null&&
    isDeepStrictEqual(life.possible_residual_pids,[]),'paired coordinator or launch mismatch');
  const input=await canonicalDirectory(path.join(root,'input','project')),copies=await inventory(input);
  const {pair,pads:rawPads}=readPairFrame(probe,launch,co,fileMode);
  const replayPair=({project,binding,files,digest,enet,projectId}:Capture)=>{
    requireThat(request.manifest_name===project.manifest_path&&request.board_uuid===binding.board&&request.page_uuid===binding.uuid&&
      launch.board_uuid===binding.board&&launch.page_uuid===binding.uuid&&launch.inventory_sha256===digest&&launch.source_root_sha256===digest&&
      launch.project_uuid===hash(input)&&equalFiles(files,copies),'paired copy or native scope mismatch');
    const external=verifyE5CoordinatorProjectFiles(probe,files,copies,false);
    requireThat(isDeepStrictEqual(external,get('external-project-comparison')),'paired external inventory mismatch');
    const scope=selectPage(project,{board_uuid:request.board_uuid,page_uuid:request.page_uuid,inventory_sha256:digest});
    const pcb=only(project.bindings.filter(b=>b.doc_type==='PCB'&&b.uuid===launch.pcb_uuid&&b.board===binding.board));
    const view=pcb&&only(pcb.observation.views.filter(v=>v.uuid===pcb.uuid&&v.doc_type==='PCB'));
    requireThat(view&&pcb&&isDeepStrictEqual(probe.scoped_page_preflight,scope)&&isDeepStrictEqual(probe.pad_pcb_preflight,
      {pcb_uuid:pcb.uuid,path:pcb.path,sha256:pcb.observation.source.sha256}),'paired page or PCB preflight mismatch');
    const pads=validatePcbPadNets(rawPads,{project_uuid:launch.project_uuid,board_uuid:launch.pcb_uuid,board_title:scope.selected.board_title});
    const padSummary={pcb_uuid:launch.pcb_uuid,components:pads.components.length,pads:pads.components.reduce((n,c)=>n+c.pads.length,0),
      inventory_sha256:digest,readback_sha256:hash(JSON.stringify(pads)),coverage:'host-returned-only',atomic_snapshot:false,engineering_verified:false};
    const declarations=comparePcbPadNets(pads,view!);
    requireThat(isDeepStrictEqual(co.pcb_observation,padSummary)&&isDeepStrictEqual(co.declaration_comparison,declarations),'paired pad report mismatch');
    const native=parseStrictJson(new TextDecoder('utf-8',{fatal:true}).decode(enet)) as Json;
    requireThat(native.projectId===projectId&&isDeepStrictEqual({...native,projectId:launch.project_uuid},parseStrictJson(pair.schematic.raw_enet)),
      'native and paired schematic ENET differ beyond projectId');
    const components=observeCorrespondence(project,'scoped-readonly').components;
    if(spec.key==='bindings'||spec.key==='placement'||spec.key==='units'){
      const bindings=compareSourceBindings(pair,pads,scope.selected,components,
        spec.key==='placement',spec.key==='units'?project:undefined);
      requireThat(!Object.hasOwn(co,'netlists')&&isDeepStrictEqual(co.bindings,bindings),'stored bindings differ from replay');
      return {stored_fields:'source-bindings',pcb_observation:padSummary,declaration_comparison:declarations,bindings,
        ...(declarationsRequested==='names'?{binding_names:compareBindingNames(project,bindings)}:
          declarationsRequested?{binding_declarations:compareBindingDeclarations(project,bindings)}:{})};
    }
    requireThat(!Object.hasOwn(co,'bindings'),'unexpected stored bindings');
    const netlists=compareNetlistPair(pair,pads,scope.selected,components,fileMode,spec.key==='pins',
      spec.key==='census'?observeProjectReadOnly(request.manifest_name,copies,{project_uuid:launch.project_uuid}):undefined);
    const stored_fields=verifyStoredPair(co.netlists,netlists);
    requireThat(stored_fields==='endpoint-changes'||legacyPairs.get(hash(captured.get('coordinator-result.json')!.bytes))===stored_fields,
      'unknown historical coordinator format or bytes');
    return {stored_fields,pcb_observation:padSummary,declaration_comparison:declarations,netlists};
  };
  const {observation:{selected,paired},...native}=await withNativeCapture(nativeRun,(...args)=>({
    selected:observe(...args),paired:replayPair(args[0]),
  }));
  const {provenance}=native;
  requireThat(provenance.saved_snapshot_id===launch.source_snapshot_id&&provenance.saved_inventory_sha256===launch.inventory_sha256&&
    typeof launch.supervisor_run_id==='string'&&launch.supervisor_run_id.trim()&&launch.supervisor_run_id!==provenance.reader_run_id&&
    launch.supervisor_run_id!==provenance.writer_run_id&&launch.project_uuid!==provenance.reader_project_uuid,'paired snapshot lineage mismatch');
  requireThat(equalFiles(copies,await inventory(input)),'paired input changed during replay');
  await Promise.all([...captured.values()].map(file=>recheckSourceInput(file)));
  const report={schema_version:1,kind:'native-e5-paired-replay',scope:'cross-run-sequential-declarations',...paired,
    native,paired:{mode:launch.mode,run_id:launch.supervisor_run_id,project_uuid:launch.project_uuid,
      file_digests:Object.fromEntries([...captured].map(([name,file])=>[name,{bytes:file.bytes.length,sha256:hash(file.bytes)}]))},
    schematic_equal_except_project_id:true,engineering_gate:'blocked',engineering_verified:false,revision_authority:'unknown',
    producer_authenticated:false,atomic_snapshot:false};
  return {selected:{...native,observation:selected},pair:report};
}

export async function observeNativeE5ProjectTree(requestedRun:string) {
  const {observation,provenance,verification,lifecycle,artifact}=await withNativeCapture(requestedRun,
    ({project},tree,context)=>bindSourceTree(project,tree,context));
  return {...observation,provenance:{...provenance,...verification},lifecycle,artifact};
}

export function checkDesignCensus(documents:Json[],audit:unknown){
  const count=(n:unknown)=>Number.isSafeInteger(n)&&(n as number)>=0;
  requireThat(Array.isArray(audit)&&audit.length===documents.length&&documents.every((d,i)=>{
    const entry=audit[i];
    if(!object(entry)||entry.uuid!==d.uuid||entry.doc_type!==d.doc_type||entry.head?.revision_authority!=='unknown'||
      !count(d.source_records)||!count(d.archive_records))return false;
    if(d.doc_type==='SCH_PAGE'){
      const pages=entry.page_and_symbols;
      if(!Array.isArray(pages)||!pages.every(p=>object(p)&&[p.body_rows,p.unchanged_rows,p.marked_rows,p.tombstones].every(count)&&
        p.body_rows===p.unchanged_rows+p.marked_rows+p.tombstones))return false;
      const main=pages.filter(p=>p.doc_type!=='SYMBOL');
      return main.length===1&&main[0].uuid===d.uuid&&main[0].doc_type===d.doc_type&&
        main[0].body_rows+1===d.source_records&&d.source_records===d.archive_records;
    }
    const p=entry.placeholders,n=entry.non_placeholder_rows;
    if(!object(p)||p.meaning!=='unknown'||![n,entry.tombstones,p.unchanged,p.changed,p.source_only,p.archive_only].every(count)||
      entry.tombstones>n||!Array.isArray(p.changes)||p.changes.length!==p.changed+p.source_only+p.archive_only)return false;
    const shared=1+n+p.unchanged+p.changed;
    return shared+p.source_only===d.source_records&&shared+p.archive_only===d.archive_records;
  }),'archive design census mismatch');
}

/** Send only the verified in-memory capture. Python never reopens a run path. */
export async function observeNativeE5ArchiveTree(requestedRun:string,mode:boolean|'design'=false) {
  const geometry=mode===true,design=mode==='design';
  requireThat(geometry||design||mode===false,'unknown archive mode');
  const kernel=geometry?await endpointKernel():null;
  const {observation,provenance,verification,lifecycle,artifact}=await withNativeCapture(requestedRun,
    ({project,files,archive,binding},tree,context)=>{
      const bound=bindSourceTree(project,tree,context);
      const documents=[...bound.documents,...bound.outside_tree.map(d=>({...d,name:d.manifest_title,host_pointer:null}))];
      const header=Buffer.from(JSON.stringify({schema_version:1,kind:'native-e5-archive-request',
        archive_bytes:archive.length,title:project.manifest.name,...(geometry?{geometry_page:binding.uuid}:{}),
        ...(design?{design_audit:true}:{}),default_sheet:project.manifest.default_sheet,boards:bound.boards,documents})+'\n');
      requireThat(header.length<=1024*1024&&archive.length+documents.reduce((n,d)=>n+d.bytes,0)<=32*1024*1024,
        'archive comparison budget exceeded');
      const input=Buffer.concat([header,archive,...documents.map(d=>files.get(d.path)!)]);
      const cwd=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../..');
      const call=spawnSync('python',['-B','-m','scripts.native_e5_archive'],{cwd,input,encoding:'utf8',
        timeout:30000,maxBuffer:2*1024*1024,windowsHide:true});
      requireThat(!call.error&&call.status===0&&!call.stderr,'archive comparison failed: '+
        (call.error?.message??call.stderr??'').slice(-512));
      const joined=parseStrictJson(call.stdout) as Json;
      requireThat(object(joined)&&joined.schema_version===1&&joined.kind==='native-e5-archive-comparison'&&
        joined.engineering_verified===false&&joined.revision_authority==='unknown'&&
        joined.archive_sha256===context.archive_sha256&&hex(joined.member_sha256)&&hex(joined.project2_sha256)&&
        Array.isArray(joined.documents)&&joined.documents.length===documents.length&&
        Array.isArray(joined.boards)&&joined.boards.length===bound.boards.length&&
        [...documents,...bound.boards].every((entry,i)=>{
          const row=i<documents.length?joined.documents[i]:joined.boards[i-documents.length];
          return object(row)&&hex(row.archive?.meta_sha256)&&Object.entries(entry).every(([k,v])=>v===row[k]);
        })&&joined.ordered_body_matches===joined.documents.filter((d:Json)=>d.ordered_body_payloads_equal===true).length,
        'archive comparison mismatch');
      const {boards,documents:sourceDocs,outside_tree,...rest}=bound;
      if(design){
        checkDesignCensus(joined.documents,joined.design_audit);
        return {...rest,kind:'native-e5-archive-design',scope:'reader-tree-folder-and-archive-design-records',
          archive_comparison:joined,atomic_snapshot:false,tombstone_replay:'unsupported'};
      }
      if(kernel){
        const page=joined.page_comparison;
        requireThat(object(page)&&page.page_uuid===binding.uuid&&Array.isArray(page.documents)&&
          page.documents.filter((d:Json)=>d.doc_type==='SCH_PAGE'&&d.uuid===binding.uuid).length===1&&
          Array.isArray(page.geometry),'missing archive page comparison');
        const {preparation:prep,missing}=prepareScopedPageContacts(project,binding.uuid);
        const request=archiveRequest(prep,page.geometry);
        const a=runEndpoints(kernel.path,prep.request),b=runEndpoints(kernel.path,request);
        const comparison=compareGeometry(prep.request,request,a.result,b.result);
        return {...rest,kind:'native-e5-archive-geometry',scope:'reader-page-and-embedded-symbols',
          archive_comparison:joined,atomic_snapshot:false,source_geometry:prep.summary,
          unresolved_symbol_components:[...missing],geometry_comparison:comparison,
          kernel:{sha256:hash(kernel.bytes),source:a.digests,archive:b.digests},
          pin_origin_interpretation:'candidate-unverified',tombstone_replay:'unsupported'};
      }
      return {...rest,kind:'native-e5-archive-tree',scope:'reader-tree-folder-and-archive',
        archive_comparison:joined,atomic_snapshot:false};
    });
  if(kernel)await recheckSourceInput(kernel);
  return {...observation,provenance:{...provenance,...verification},lifecycle,artifact};
}

export async function observeNativeE5PageCensus(requestedRun:string) {
  const {observation,provenance,verification,lifecycle,artifact}=await withNativeCapture(requestedRun,
    ({project,binding,enet,projectId},tree,context)=>{
      const source_tree=bindSourceTree(project,tree,context);
      const report=observeEnetPages(project,enet,projectId,binding.uuid);
      requireThat(source_tree.summary.pages===report.pages.length,'source page census mismatch');
      return {...report,kind:'native-e5-enet-page-census',source_tree};
    });
  return {...observation,provenance:{...provenance,...verification},lifecycle,artifact};
}

export async function observeNativeE5FootprintClaims(requestedRun:string,selection?:unknown,mode:'boundary'|'selected'='boundary') {
  if(mode==='selected'&&selection===undefined)throw Error('Explicit selection required');
  const ids=selection===undefined?null:validateNativeE5PrimitiveIds(selection);
  const {observation,provenance,verification,lifecycle,artifact}=await withNativeCapture(requestedRun,
    ({project,binding,enet,projectId},tree,context)=>{
      const source_tree=bindSourceTree(project,tree,context);
      if(ids&&mode==='selected')return {...observeSelectedClaims(project,binding.board,binding.uuid,enet,projectId,ids),
        kind:'native-e5-selected-claims',source_tree};
      if(ids)return {...observeBoundaryClaims(project,binding.board,binding.uuid,enet,projectId,ids),
        kind:'native-e5-boundary-claims',source_tree};
      const report=observeFootprintClaims(project,binding.board,binding.uuid,enet,projectId);
      return {...report,kind:'native-e5-footprint-claims',source_tree};
    });
  return {...observation,provenance:{...provenance,...verification},lifecycle,artifact};
}

export async function observeNativeE5Layouts(requestedRun:string,channels=false) {
  const {observation,provenance,verification,lifecycle,artifact}=await withNativeCapture(requestedRun,
    ({project,binding,files},tree,context)=>({
      source_tree:bindSourceTree(project,tree,context),...(channels?observeLayoutChannels:observeLayouts)(project,files,binding.board)
    }));
  return {...observation,provenance:{...provenance,...verification},lifecycle,artifact};
}

export async function observeNativeE5Coverage(requestedRun:string) {
  const {observation,provenance,verification,lifecycle,artifact}=await withNativeCapture(requestedRun,
    ({project,binding,enet,projectId})=>observeSourceCoverage(project,binding.board,binding.uuid,enet,projectId));
  return {...observation,provenance:{...provenance,...verification},lifecycle,artifact};
}

async function endpointKernel(){
  // Only the local endpoint build is executable. No executable path comes from a capture.
  const expected=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../../.runtime/endpoint-k1-kernel/build/eda_endpoint_cli.exe');
  const kernel=await readSourceInput(expected,16*1024*1024);
  requireThat(kernel.path===expected,'canonical local endpoint kernel required');
  return kernel;
}

function runEndpoints(executable:string,request:unknown){
  const input=JSON.stringify(request);
  const call=spawnSync(executable,[],{input,encoding:'utf8',timeout:15000,maxBuffer:16*1024*1024,
    windowsHide:true,cwd:path.dirname(executable)});
  requireThat(!call.error&&call.status===0&&!call.stderr,'endpoint kernel failed');
  return {result:parseStrictJson(call.stdout),digests:{request_sha256:hash(input),response_sha256:hash(call.stdout)}};
}

export async function observeNativeE5WireTrace(requestedRun:string,compareCanvas:boolean|'claims'|'labels'=false) {
  requireThat(typeof compareCanvas==='boolean'||compareCanvas==='claims'||compareCanvas==='labels','Unknown wire mode');
  const kernel=await endpointKernel();
  const {observation,provenance,verification,lifecycle,artifact}=await withNativeCapture(requestedRun,
    ({project,binding,enet,projectId},tree,context)=>{
      const coverage=observeSourceCoverage(project,binding.board,binding.uuid,enet,projectId);
      const {preparation:prep,missing}=prepareScopedPageContacts(project,binding.uuid);
      const {result,digests}=runEndpoints(kernel.path,prep.request);
      const contacts=observeSourceContacts(prep,result);
      const trace=joinWireTrace(coverage,contacts,missing);
      requireThat(trace.pins.length+trace.trace_summary.unsupported_page_pin_rows===coverage.summary.page_pin_rows&&
        trace.trace_summary.export_pins===coverage.summary.export.pin_count,'wire trace census mismatch');
      if(compareCanvas){
        const canvas=prepareCanvasComparison(project,binding.uuid);
        const {raw,relative,sources,unresolved}=canvas;
        const gaps=new Map(trace.geometry_gaps.map(g=>[g.source.atom_id,g]));
        const byPin=new Map(trace.unsupported_export_pins.map(p=>[JSON.stringify([p.primitive_id,p.source_pin?.atom_id]),p]));
        for(const c of raw.components){
          const gap=gaps.get(c.source.atom_id);
          requireThat(gap&&isDeepStrictEqual(gap.source,c.source)&&gap.pin_rows===c.pins.length,'canvas gap mismatch');
        }
        const compare=(preparation:typeof raw,run:ReturnType<typeof runEndpoints>)=>{
          const observed=observeSourceContacts(preparation,run.result);
          const local=new Map(preparation.components.flatMap(c=>c.pins.map(p=>[p.id,p.atom.data!] as const)));
          const pins=observed.pins.map(p=>{
            const exported=byPin.get(p.id),data=local.get(p.id)!;
            if(exported)requireThat(isDeepStrictEqual(exported.source_pin,p.pin_source)&&
              p.number.state==='explicit'&&exported.number===p.number.value,'canvas export mismatch');
            return {...p,template_coordinates:{x:data.x,y:data.y,yAxisDirection:data.yAxisDirection},exported:exported??null};
          });
          return {...run.digests,summary:observed.summary,pins};
        };
        const ids=new Set(raw.components.flatMap(c=>c.pins.map(p=>p.id)));
        requireThat(ids.size===raw.summary.pins&&[...byPin.keys()].every(id=>ids.has(id)),'canvas export census mismatch');
        if(compareCanvas==='claims'||compareCanvas==='labels'){
          const source_tree=bindSourceTree(project,tree,context);
          const {census,projection}=observePageSelection(project,enet,projectId,binding.uuid);
          const report=pageWireClaims(project,census);
          const adjusted=runEndpoints(kernel.path,relative.request);
          const relativePins=compare(relative,adjusted);
          if(compareCanvas==='labels'){
            const labels=labelContacts(pageSymbolKinds(project),report,trace.pins,relativePins.pins);
            const candidates=unmappedPinLocations(census,projection,report.pages.find(p=>p.uuid===binding.uuid)!,trace.pins);
            return {...report,kind:'native-e5-label-contacts',source_tree,scope:'all-page-symbols-active-page-geometry',
              ...labels,unmapped_pin_location_candidates:candidates,
              unresolved_export_pins:trace.unresolved_export_pins,unresolved,sources,
              producer_authenticated:false,atomic_snapshot:false,selected_interpretation:null,
              kernel:{sha256:hash(kernel.bytes),direct:digests,relative:adjusted.digests}};
          }
          const unnamed=compareUnnamedWires(report,trace.pins,relativePins.pins);
          const grid=canvasGridControl(canvas);
          const requests=new Map(grid.request.pins.map(p=>[p.id,p]));
          const trial=requests.size?compare(grid,runEndpoints(kernel.path,grid.request)):null;
          const labels=new Map(report.pages.find(p=>p.uuid===binding.uuid)!.wires.map(w=>[w.id,w.name]));
          const grid_control=trial?{
            request_sha256:trial.request_sha256,response_sha256:trial.response_sha256,
            applied_to_main_trace:false,absolute_cap:1e-12,relative_cap:4*Number.EPSILON,
            pins:trial.pins.filter(p=>requests.has(p.id)).map(p=>{
              const label=p.contacts.length===1?labels.get(p.contacts[0]!.group):null;
              const net=p.exported?.net;
              return {...p,relative_local:requests.get(p.id)!.local,wire_label:label,
                comparison:!net?.trim()||!label?'unknown':net===label?'equal':'different'};
            })}:null;
          return {...report,kind:'native-e5-page-wire-claims',source_tree,unnamed,
            scope:'all-folder-page-labels-active-page-geometry',producer_authenticated:false,atomic_snapshot:false,
            direct:trace.trace_summary,relative:relativePins.summary,unresolved,sources,grid_control,
            kernel:{sha256:hash(kernel.bytes),direct:digests,relative:adjusted.digests},
            pin_origin_interpretation:'candidate-unverified',selected_interpretation:null};
        }
        const control=runEndpoints(kernel.path,raw.request);
        // Same lines and points by construction. Reuse only byte-identical pin inputs.
        const reused=JSON.stringify(raw.request.pins)===JSON.stringify(relative.request.pins);
        const adjusted=reused?control:runEndpoints(kernel.path,relative.request);
        return {schema_version:1,kind:'native-e5-canvas-comparison',state:'candidate',scope:coverage.scope,
          engineering_gate:'blocked',engineering_verified:false,connectivity:'not-inferred',selected_interpretation:null,
          revision_authority:coverage.revision_authority,design_wide_coverage:'unverified',producer_authenticated:false,
          blockers:[...coverage.blockers,'direct-symbol-coverage-unverified'],direct:trace.trace_summary,
          geometry_gaps:trace.geometry_gaps,sources,unresolved,reused_control:reused,
          raw:compare(raw,control),relative:compare(relative,adjusted),
          kernel:{sha256:hash(kernel.bytes),...digests}};
      }
      return {...contacts,...trace,kind:'native-e5-wire-trace',state:'candidate',scope:coverage.scope,
        coverage_summary:coverage.summary,excluded:coverage.excluded,documents:coverage.documents,
        blockers:[...coverage.blockers,...(trace.geometry_gaps.length?['wire-trace-incomplete']:[])],revision_authority:coverage.revision_authority,
        producer_authenticated:false,design_wide_coverage:'unverified',pin_origin_interpretation:'candidate-unverified',
        kernel:{sha256:hash(kernel.bytes),...digests}};
    });
  await recheckSourceInput(kernel);
  return {...observation,provenance:{...provenance,...verification},lifecycle,artifact};
}

export async function observeNativeE5EndpointReadback(requestedRun:string,requestedIds:unknown,checkPages:boolean|'pcb-identity'=false) {
  const ids=validateNativeE5PrimitiveIds(requestedIds);
  return endpointReport(ids,await withNativeCapture(requestedRun,observeEndpoints(ids,checkPages)));
}

/** Derive both reports from one verified native capture. The paired run is independently rechecked before return. */
export async function observeNativeE5EndpointAndPairReadback(requestedRun:string,requestedIds:unknown,
    checkPages:boolean|'pcb-identity',requestedPair:string) {
  const ids=validateNativeE5PrimitiveIds(requestedIds);
  const {selected,pair}=await withPairedCapture(requestedRun,requestedPair,false,observeEndpoints(ids,checkPages));
  return {current:endpointReport(ids,selected),pair};
}

function observeEndpoints(ids:readonly string[],checkPages:boolean|'pcb-identity') {
  return (capture:Capture,tree:unknown,context:ReturnType<typeof verifyNativeE5ReaderFrame>)=>{
    const readback=selectedReadback(capture,ids);
    if(!checkPages)return {...readback,page_check:undefined};
    const {project,enet,binding}=capture;
    const bound=bindSourceTree(project,tree,context);
    const uids=new Set<string>();
    for(const c of readback.projection.components)if(c.selected){
      if(!c.unique_id.value)throw Error('Unbound selected page identity');
      uids.add(c.unique_id.value);
    }
    if(!binding.board||!uids.size)throw Error('Missing selected board or identities');
    const closure=compileObservedPageClosure(project,enet,binding.board,binding.uuid,[...uids],
      checkPages==='pcb-identity'?'pcb-identity':'pages');
    requireThat(bound.summary.pages===closure.coverage.page_census.pages.length,'source page census mismatch');
    return {...readback,page_check:{closure_id:String(closure.closure_id),tree:bound}};
  };
}

type EndpointObservation=ReturnType<ReturnType<typeof observeEndpoints>>;
function endpointReport(ids:readonly string[],capture:Awaited<ReturnType<typeof withNativeCapture<EndpointObservation>>>) {
  const {observation:{projection,observed,declarations,controls,isBattery,page_check},provenance:origin,verification,lifecycle,artifact}=capture;
  const provenance={...origin,selected_primitive_ids:ids,...verification};
  const blockers=['source-export-revision-unverified','design-wide-coverage-unverified','physical-pin-pad-not-verified','pin-controls-meaning-unknown','drc-not-run'];
  if(declarations.summary.unresolved_external_endpoint_references)blockers.push('unresolved-external-source-endpoints');
  if(observed&&observed.comparison.state!=='equal-source-declarations')blockers.push('touched-net-declaration-conflict-or-unknown');
  if(declarations.summary.footprint_inheritance_unverified)blockers.push('footprint-inheritance-not-verified');
  if(projection.coverage.selected_unresolved_primitive_count||declarations.summary.unmapped_selected_pin_rows||declarations.summary.conflicting_source_net_declarations)
    blockers.push('selected-pin-declaration-conflict-or-unknown');
  return {schema_version:1,kind:'native-e5-source-endpoint-readback',state:'candidate',engineering_gate:'blocked',engineering_verified:false,
    producer_authenticated:false,revision_authority:'unknown',scope:'one-emitted-enet-export',design_wide_coverage:'unverified',
    provenance,
    ...(page_check?{page_check}:{}),lifecycle,artifact,projection,pin_pad_net_candidates:declarations,pin_controls:controls,blockers,
    ...(observed?{touched_net_comparison:observed.comparison}:{}),
    limitations:['Exact source numbers and equal net declarations do not prove native pin mapping, copper continuity, design-wide coverage, or engineering correctness.',
      (isBattery?'OpenBattery':'RA6E2')+' source adapter is frozen-fixture-specific; no target library or target EDA operation is authorized.',
      'Raw/normalized frames and local Job sidecars are consistency evidence, not independent producer authentication.']};
}

function selectedReadback({binding,project,enet,projectId,digest}:Capture,ids:readonly string[]) {
  const projection=projectScopedMultiunitEndpoints(binding,enet,projectId,ids);
  const isBattery=digest===battery.digest;
  if(isBattery)requireThat(binding.board===battery.board&&binding.uuid===battery.page&&ids.length===2&&
    ids.includes('e1599')&&ids.includes('e1651'),'unexpected OpenBattery scope');
  const observed=isBattery?compareBatteryEndpoints(projection,observeCorrespondence(project,'scoped-readonly')):null;
  const declarations=compareNativeE5PinDeclarations(projection,observed??deriveRa6e2PinLocators(project));
  const doc=binding.observation.documents.find(document=>document.uuid===binding.uuid)!;
  const controls=projection.components.filter(component=>component.selected).map(component=>{
    const atom=doc.atoms.find(atom=>!atom.deleted&&atom.type==='COMPONENT'&&atom.id===component.primitive_id)!;
    return {primitive_id:component.primitive_id,source:component.source,fields:['pinMap','pinSwap','pinSwapInfo'].map(key=>({key,
      state:Object.hasOwn(atom.data??{},key)?'reported-uninterpreted':'not-present',value:atom.data?.[key]??null,meaning:'unknown'}))};
  });
  return {projection,observed,declarations,controls,isBattery};
}
