/** Reconcile one supervisor-owned native source lineage. Does not authenticate a supervisor or authorize migration. */
import {createHash} from 'node:crypto';
import {checkOwnedEpro2} from './owned-project-import.cjs';
import {observeProjectReadOnly} from './source-project.js';
import {ENET_V2_MAX_BYTES,normalizeEnetV2} from './enet-v2.js';
import type {EnetCaptureReader,EnetSide,RevisionRunContext} from './independent-revision-witness-verifier.js';

export type OwnedSourceExpected = Readonly<{
  acquisition_id:string; archive_sha256:string; archive_bytes:number; host_build_sha256:string;
  board_uuid:string; schematic_document_uuid:string; pcb_document_uuid:string;
}>;
type FileRow = Readonly<{path:string; bytes:number; sha256:string}>;
type Event = Readonly<{event_id:string; sequence:number}>;
type HostEvent = Event & Readonly<{run_id:string; host_session_id:string; process_identity:string; host_build_sha256:string}>;
type Import = HostEvent & Readonly<{
  outcome:'native-import-succeeded'; invocation_id:string; archive_sha256:string; archive_bytes:number; project_uuid:string;
}>;
type Save = HostEvent & Readonly<{
  outcome:'persisted-after-owned-exit'; invocation_id:string; import_event_id:string; project_uuid:string;
  folder_identity:string; manifest_path:string; inventory:readonly FileRow[];
}>;
type Freeze = Event & Readonly<{
  save_event_id:string; source_folder_identity:string; folder_identity:string; snapshot_id:string;
  copy_kind:'same-folder'|'supervisor-byte-copy'; inventory:readonly FileRow[];
}>;
type Open = HostEvent & Readonly<{
  outcome:'opened-frozen-folder'; freeze_event_id:string; folder_identity:string; snapshot_id:string; project_uuid:string;
  inventory_before:readonly FileRow[];
}>;
type Active = Readonly<{project_uuid:string; document_uuid:string; document_type:1|3; tab_id:string}>;
type DocumentSave = HostEvent & Readonly<{
  import_event_id:string; invocation_id:string; saved:true;
  active_before:Active; active_after:Active;
}>;
type Export = HostEvent & Readonly<{
  open_event_id:string; export_id:string; file_identity:string; bytes:number; sha256:string;
  active_before:Active; active_after:Active;
}>;
type Close = HostEvent & Readonly<{
  outcome:'readback-closed-after-owned-exit'; open_event_id:string; folder_identity:string; inventory_after:readonly FileRow[];
}>;
export type OwnedNativeSourceAcquisition = Readonly<{
  acquisition_id:string; archive:Uint8Array; frozen_files:ReadonlyMap<string,Buffer>;
  import_event?:Import; save_event?:Save; freeze_event?:Freeze; open_event?:Open; close_event?:Close;
  document_saves?:Readonly<Partial<Record<EnetSide,DocumentSave>>>;
  exports?:Readonly<Partial<Record<EnetSide,Export>>>; capture_reader?:EnetCaptureReader;
}>;
/** Privileged dependency: use real supervisor-owned events and bytes, never deserialize a candidate witness as an acquisition. */
export interface OwnedNativeSourceSupervisor {
  readAcquisition(acquisitionId:string): OwnedNativeSourceAcquisition|undefined;
}

type Stage='supervisor'|'archive'|'import-save'|'freeze'|'open-close'|'active-exports';
const sha=(value:Uint8Array|string)=>createHash('sha256').update(value).digest('hex');
const id=(value:unknown):value is string=>typeof value==='string'&&/^[A-Za-z0-9:_-]{1,192}$/u.test(value);
const tab=(value:unknown):value is string=>typeof value==='string'&&value.length>0&&value.length<=256&&value.trim()===value&&!/[\x00-\x1f\x7f]/u.test(value);
const digest=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{64}$/u.test(value);
const doc=(value:unknown):value is string=>typeof value==='string'&&/^(?:[a-f0-9]{16}|[a-f0-9]{32}|[a-f0-9]{64})$/u.test(value);
const ordinal=(a:string,b:string)=>a<b?-1:a>b?1:0;
const canonical=(rows:readonly FileRow[])=>JSON.stringify(rows.map(({path,bytes,sha256})=>({path,bytes,sha256})).sort((a,b)=>ordinal(a.path,b.path)));
const matchesInventory=(rows:readonly FileRow[],expected:string)=>Array.isArray(rows)&&rows.length<=512&&canonical(rows)===expected;
const sameHost=(a:HostEvent,b:HostEvent)=>a.run_id===b.run_id&&a.host_session_id===b.host_session_id&&
  a.process_identity===b.process_identity&&a.host_build_sha256===b.host_build_sha256;
const host=(event:HostEvent,build:string)=>id(event.run_id)&&id(event.host_session_id)&&id(event.process_identity)&&event.host_build_sha256===build;
const need=(condition:unknown,message:string)=>{if(!condition)throw Error(message);};

/** No trusted port or no causal receipts means blocked even if both ENET files are valid. */
export function verifyOwnedNativeSourceRevision(expected:OwnedSourceExpected,supervisor?:OwnedNativeSourceSupervisor) {
  let stage:Stage='supervisor';
  try {
    need(expected&&id(expected.acquisition_id)&&digest(expected.archive_sha256)&&digest(expected.host_build_sha256)&&
      Number.isSafeInteger(expected.archive_bytes)&&expected.archive_bytes>=22&&expected.archive_bytes<=1024*1024&&
      [expected.board_uuid,expected.schematic_document_uuid,expected.pcb_document_uuid].every(doc)&&
      new Set([expected.board_uuid,expected.schematic_document_uuid,expected.pcb_document_uuid]).size===3,'Invalid pinned acquisition expectations');
    const b=supervisor?.readAcquisition(expected.acquisition_id);
    if(!b||b.acquisition_id!==expected.acquisition_id)throw Error('Expected supervisor-owned acquisition is unavailable');
    stage='archive';
    need(b.archive instanceof Uint8Array&&b.archive.byteLength===expected.archive_bytes&&sha(b.archive)===expected.archive_sha256,'Archive bytes differ from the independent pin');
    checkOwnedEpro2(Buffer.from(b.archive));
    const imp=b.import_event,save=b.save_event,freeze=b.freeze_event,open=b.open_event,close=b.close_event;
    const ids=new Set<string>();
    let last=0;
    const next=(e:Event)=>{
      need(id(e.event_id)&&!ids.has(e.event_id)&&Number.isSafeInteger(e.sequence)&&e.sequence>last,'Missing, duplicate or out-of-order supervisor event');
      ids.add(e.event_id);last=e.sequence;
    };
    stage='import-save';
    if(!imp||!save)throw Error('Missing native import/save linkage');
    next(imp);
    need(host(imp,expected.host_build_sha256)&&sameHost(imp,save)&&imp.outcome==='native-import-succeeded'&&
      save.outcome==='persisted-after-owned-exit'&&id(imp.invocation_id)&&id(save.invocation_id)&&imp.invocation_id!==save.invocation_id&&
      imp.archive_bytes===expected.archive_bytes&&imp.archive_sha256===expected.archive_sha256&&doc(imp.project_uuid)&&
      save.import_event_id===imp.event_id&&save.project_uuid===imp.project_uuid&&id(save.folder_identity),'Native save is not causally bound to the pinned import');
    const invocations=new Set([imp.invocation_id,save.invocation_id]);
    const saveTabs=new Set<string>();
    const schSave=b.document_saves?.schematic,pcbSave=b.document_saves?.pcb;
    if(!schSave||!pcbSave)throw Error('Missing explicit schematic or PCB save receipt');
    for(const [side,e] of ([['schematic',schSave],['pcb',pcbSave]] satisfies [EnetSide,DocumentSave][]).sort((a,b)=>a[1].sequence-b[1].sequence)) {
      next(e);
      const uuid=side==='schematic'?expected.schematic_document_uuid:expected.pcb_document_uuid;
      const type=side==='schematic'?1:3;
      const a=e.active_before,z=e.active_after;
      need(e.import_event_id===imp.event_id&&sameHost(e,imp)&&e.saved===true&&id(e.invocation_id)&&!invocations.has(e.invocation_id)&&
        a&&z&&a.project_uuid===imp.project_uuid&&z.project_uuid===imp.project_uuid&&a.document_uuid===uuid&&z.document_uuid===uuid&&
        a.document_type===type&&z.document_type===type&&tab(a.tab_id)&&z.tab_id===a.tab_id&&!saveTabs.has(a.tab_id),
        `Invalid ${side} document save or active document identity`);
      invocations.add(e.invocation_id);saveTabs.add(a.tab_id);
    }
    next(save);
    stage='freeze';
    if(!freeze)throw Error('Missing supervisor freeze receipt');
    next(freeze);
    need(freeze.save_event_id===save.event_id&&freeze.source_folder_identity===save.folder_identity&&id(freeze.folder_identity)&&id(freeze.snapshot_id)&&
      ((freeze.copy_kind==='same-folder'&&freeze.folder_identity===save.folder_identity)||
       (freeze.copy_kind==='supervisor-byte-copy'&&freeze.folder_identity!==save.folder_identity)),'Frozen folder is not bound to the native save');
    need(b.frozen_files instanceof Map&&b.frozen_files.size<=512&&[...b.frozen_files.values()].every(Buffer.isBuffer),
      'Frozen inventory must supply actual file buffers');
    const folder=observeProjectReadOnly(save.manifest_path,b.frozen_files);
    need(folder.inventory.filter(r=>/\.eprj3$/iu.test(r.path)).length===1,'Frozen tree lacks one unambiguous project manifest');
    const inventory=canonical(folder.inventory);
    need(matchesInventory(save.inventory,inventory)&&matchesInventory(freeze.inventory,inventory),'Saved or frozen inventory differs from current full folder bytes');
    const binding=(type:string,uuid:string)=>folder.bindings.some(d=>d.doc_type===type&&d.uuid===uuid&&d.board===expected.board_uuid);
    need(binding('SCH_PAGE',expected.schematic_document_uuid)&&binding('PCB',expected.pcb_document_uuid),'Selected page and PCB do not bind to the pinned board in the frozen tree');
    stage='open-close';
    if(!open||!close)throw Error('Missing frozen-folder open or close receipt');
    next(open);
    need(host(open,expected.host_build_sha256)&&open.run_id!==imp.run_id&&open.host_session_id!==imp.host_session_id&&
      open.process_identity!==imp.process_identity&&open.outcome==='opened-frozen-folder'&&close.outcome==='readback-closed-after-owned-exit'&&
      open.freeze_event_id===freeze.event_id&&close.open_event_id===open.event_id&&sameHost(open,close)&&doc(open.project_uuid)&&
      open.folder_identity===freeze.folder_identity&&close.folder_identity===freeze.folder_identity&&open.snapshot_id===freeze.snapshot_id&&
      matchesInventory(open.inventory_before,inventory)&&matchesInventory(close.inventory_after,inventory),'Readback lifecycle does not bracket the unchanged frozen folder');
    // Host project UUID may be derived from the folder path. A supervisor copy can change it.
    need(freeze.copy_kind!=='same-folder'||open.project_uuid===save.project_uuid,'Host project identity changed for the same folder');
    const run:RevisionRunContext={run_id:open.run_id,host_session_id:open.host_session_id,process_identity:open.process_identity,snapshot_id:freeze.snapshot_id,
      project_uuid:open.project_uuid,schematic_document_uuid:expected.schematic_document_uuid,pcb_document_uuid:expected.pcb_document_uuid};
    stage='active-exports';
    const captured=[];
    const fileIds=new Set<string>(),tabs=new Set<string>();
    const sch=b.exports?.schematic,pcb=b.exports?.pcb;
    if(!sch||!pcb||!b.capture_reader)throw Error('Both supervisor-owned active exports and the byte reader are required');
    for(const [side,e] of ([['schematic',sch],['pcb',pcb]] satisfies [EnetSide,Export][]).sort((a,b)=>a[1].sequence-b[1].sequence)) {
      next(e);
      const uuid=side==='schematic'?expected.schematic_document_uuid:expected.pcb_document_uuid;
      const a=e.active_before,z=e.active_after;
      need(e.open_event_id===open.event_id&&sameHost(e,open)&&id(e.export_id)&&!invocations.has(e.export_id)&&
        id(e.file_identity)&&!fileIds.has(e.file_identity)&&digest(e.sha256)&&Number.isSafeInteger(e.bytes)&&e.bytes>0&&
        e.bytes<=ENET_V2_MAX_BYTES&&a&&z&&a.project_uuid===open.project_uuid&&z.project_uuid===open.project_uuid&&
        a.document_uuid===uuid&&z.document_uuid===uuid&&a.document_type===(side==='schematic'?1:3)&&z.document_type===a.document_type&&
        tab(a.tab_id)&&z.tab_id===a.tab_id&&!tabs.has(a.tab_id),`Invalid ${side} active document or export seal`);
      invocations.add(e.export_id);fileIds.add(e.file_identity);tabs.add(a.tab_id);
      const f=b.capture_reader.read(side,run);
      if(!f||!(f.bytes instanceof Uint8Array)||f.bytes.byteLength!==e.bytes||sha(f.bytes)!==e.sha256||f.export_id!==e.export_id||
        f.file_identity!==e.file_identity||f.run_id!==open.run_id||f.host_session_id!==open.host_session_id||f.document_uuid!==uuid)
        throw Error(`Sealed ${side} file read differs from the supervisor receipt`);
      const text=new TextDecoder('utf-8',{fatal:true}).decode(f.bytes);
      const parsed=normalizeEnetV2(text);
      need(parsed.graph?.summary.pin_count&&JSON.parse(text).projectId===open.project_uuid,`Invalid ${side} ENET project or endpoint graph`);
      captured.push({side,document_uuid:uuid,tab_id:a.tab_id,export_id:e.export_id,bytes:e.bytes,sha256:e.sha256});
    }
    next(close);
    return {state:'reconciled-native-lineage' as const, acquisition_id:expected.acquisition_id, archive_sha256:expected.archive_sha256,
      inventory_sha256:sha(inventory),run,captured,engineering_verified:false as const,
      limit:'Verified consistency of the supplied supervisor lineage only; no archive semantic equivalence, endpoint correspondence, DRC or migration authorization'};
  } catch(error) {
    return {state:'blocked' as const,stage,reason:(error instanceof Error?error.message:String(error)).slice(0,512),engineering_verified:false as const};
  }
}
