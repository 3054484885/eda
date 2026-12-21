/** Adapt two same-invocation supervisor captures, not an independent revision authority. */
import {createHash} from 'node:crypto';
import {closeSync,fstatSync,lstatSync,openSync,readdirSync,readSync,realpathSync} from 'node:fs';
import type {BigIntStats} from 'node:fs';
import {basename,dirname,join,normalize} from 'node:path';
import {createOwnedEnetCaptureReader} from './owned-dual-enet-files.js';
import {verifyOwnedNativeSourceRevision,type OwnedNativeSourceAcquisition,type OwnedSourceExpected,type OwnedNativeSourceSupervisor} from './owned-native-source-revision.js';
import {observeProjectReadOnly,safeSegment} from './source-project.js';

type RecordValue=Record<string,unknown>;
type Side='schematic'|'pcb';
type Row={path:string;bytes:number;sha256:string};
const sides=['schematic','pcb'] as const;
const sha=(b:Buffer|string)=>createHash('sha256').update(b).digest('hex');
const digest=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/u.test(v);
function need(predicate:unknown,message:string):asserts predicate {if(!predicate)throw Error(message);}
function row(v:unknown):RecordValue {need(v!==null&&typeof v==='object'&&!Array.isArray(v),'Expected observation object');return v as RecordValue;}
function str(v:unknown):string {need(typeof v==='string'&&v.length>0,'Expected nonempty observation string');return v;}
function integer(v:unknown):number {need(typeof v==='number'&&Number.isSafeInteger(v)&&v>0,'Expected positive observation integer');return v;}
function date(v:unknown):number {const n=Date.parse(str(v));need(Number.isFinite(n),'Invalid lifecycle timestamp');return n;}
function list(v:unknown):unknown[] {need(Array.isArray(v),'Expected observation array');return v;}
const order=(a:Row,b:Row)=>a.path<b.path?-1:a.path>b.path?1:0;
function inventory(v:unknown):Row[] {
  const a=list(v),paths=new Set<string>();need(a.length>0&&a.length<=512,'Project inventory count outside 1..512');
  return a.map(entry=>{
    const r=row(entry),path=str(r.path),segments=path.split('/'),bytes=r.bytes;
    for(const segment of segments)safeSegment(segment);
    need(segments.length<=16&&!paths.has(path.toLowerCase())&&typeof bytes==='number'&&Number.isSafeInteger(bytes)&&bytes>=0&&digest(r.sha256),'Invalid or duplicate inventory row');
    paths.add(path.toLowerCase());return {path,bytes,sha256:str(r.sha256)};
  }).sort(order);
}
const canonical=(rows:readonly Row[])=>JSON.stringify(rows);
const sameInventory=(rows:readonly Row[],v:unknown)=>canonical(rows)===canonical(inventory(v));
const outputFlags={source_revision_verified:false as const,engineering_verified:false as const,migration_authorized:false as const};
const buildKeys=['executable_sha256','engine_sha256','bootstrap_sha256','runtime_manifest_sha256','guard_sha256','module_sha256'] as const;
const prefix=['mode-query-started','mode-query-returned','doctor-started','doctor-returned','editor-started','window-visible','command-context-ready'];
const suffix=['editor-returned','dispose-started','dispose-returned','host-disposed'];
const midImport=['native-import-intent','native-import-manifest-observed','native-save-selection','native-save-result','native-save-selection','native-save-result'];
const midCold=['active-tab','export-sealed','active-tab','export-sealed','pads-observed','same-session-captures-returned'];

function capture(v:unknown,operation:string,middle:readonly string[]) {
  const c=row(v),launch=row(c.launch),supervisor=row(c.supervisor),proc=row(c.process),after=row(c.after);
  const run=str(launch.run_id),session=str(supervisor.host_session_id),pid=integer(launch.pid);
  const creation=date(proc.process_created_utc),ended=date(proc.observed_utc),postDate=date(after.observed_utc);
  need(launch.operation===operation&&supervisor.operation===operation&&supervisor.schema_version===1&&supervisor.kind==='retained-process-ui-observation'&&
    [supervisor,proc,after].every(x=>x.run_id===run&&x.pid===pid)&&proc.process_created_utc===supervisor.process_created_utc&&
    buildKeys.every(k=>digest(launch[k]))&&supervisor.module_sha256===launch.module_sha256&&digest(supervisor.inventory_sha256)&&
    proc.evidence_origin==='retained-process-handle'&&proc.exited===true&&proc.exit_code===0&&proc.census_error===null&&list(proc.residual_pids).length===0&&
    after.exit_evidence_origin==='retained-process-handle'&&after.process_absent===true&&after.exit_code===0&&creation<=date(launch.started_utc)&&creation<ended&&ended<=postDate&&
    after.original_unchanged===true&&after.copy_unchanged===true&&list(after.original_difference).length===0&&list(after.copy_difference).length===0&&
    supervisor.source_revision_verified===false&&supervisor.engineering_verified===false&&supervisor.migration_authorized===false,'Invalid retained process observation');
  const before=inventory(c.before);
  need(sameInventory(before,c.copy_before)&&sameInventory(before,after.original_inventory)&&sameInventory(before,after.copy_inventory),'Original or working copy inventory changed');
  const b64=str(c.host_log_base64);
  need(b64.length<=6*1024*1024,'Host stream exceeds byte budget');
  const raw=Buffer.from(b64,'base64');
  need(raw.toString('base64')===b64&&sha(raw)===supervisor.live_log_sha256,'In-memory host stream digest mismatch');
  const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(raw);
  need(text.endsWith('\n')&&!text.includes('\r'),'Invalid host stream framing');
  const frames=text.slice(0,-1).split('\n');
  const sequence=[...prefix,...middle,...suffix];
  need(frames.length===sequence.length&&frames.length===supervisor.host_event_count&&frames.every(f=>Buffer.byteLength(f)<=300000),'Invalid host event count or frame budget');
  const events=frames.map((frame,i)=>{
    const e=row(JSON.parse(frame));need(e.step===sequence[i]&&e.run_id===run&&e.host_session_id===session,'Host event identity or order differs');return e;
  });
  const window=events[5]!;
  need(window.pid===pid&&window.project_uuid===launch.project_uuid,'Host window does not bind to launch');
  const manifest=before.find(r=>r.path===window.manifest_name);
  need(manifest!==undefined&&manifest.sha256===window.manifest_sha256,'Opened manifest does not bind to frozen inventory');
  const process_identity=`${pid}:${sha(str(proc.process_created_utc))}`;
  return {c,launch,supervisor,run,session,pid,creation,postDate,before,window,events,host:{run_id:run,host_session_id:session,process_identity,
    host_build_sha256:sha(JSON.stringify(buildKeys.map(k=>launch[k])))}};
}

const identity=(stat:BigIntStats)=>`${stat.dev}:${stat.ino}`;
const samePath=(a:string,b:string)=>a.toLowerCase()===b.toLowerCase();
function canonicalStat(path:string,directory:boolean):BigIntStats {
  need(process.platform==='win32'&&/^D:\\/iu.test(path)&&normalize(path)===path,'Expected a canonical D: path');
  for(const part of path.slice(3).split('\\'))safeSegment(part);
  const s=lstatSync(path,{bigint:true});
  need(!s.isSymbolicLink()&&s.ino!==0n&&(directory?s.isDirectory():s.isFile()&&s.nlink===1n)&&
    samePath(realpathSync.native(path),path),'Invalid canonical project directory or file');
  return s;
}
function unchanged(a:BigIntStats,b:BigIntStats) {
  return identity(a)===identity(b)&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs&&a.nlink===b.nlink;
}
function readFile(path:string,max:number,expected?:number) {
  const stat=canonicalStat(path,false);
  need(stat.size>=0n&&stat.size<=BigInt(max)&&(expected===undefined||Number(stat.size)===expected),'File exceeds budget or changed size');
  const fd=openSync(path,'r');
  try {
    need(unchanged(stat,fstatSync(fd,{bigint:true})),'File changed during open');
    const data=Buffer.alloc(Number(stat.size));
    for(let i=0;i<data.length;) {const n=readSync(fd,data,i,data.length-i,i);need(n>0,'File truncated during read');i+=n;}
    need(unchanged(stat,fstatSync(fd,{bigint:true}))&&unchanged(stat,canonicalStat(path,false)),'File changed during read');
    return data;
  } finally {closeSync(fd);}
}
function folder(path:string,rows:readonly Row[],retain:boolean) {
  const anchor=canonicalStat(path,true), identityKey=identity(anchor);
  const expected=new Map(rows.map(r=>[r.path,r])),prefixes=new Set<string>();
  for(const r of rows){const p=r.path.split('/');for(let n=1;n<p.length;n++)prefixes.add(p.slice(0,n).join('/'));}
  need(rows.reduce((sum,r)=>sum+r.bytes,0)<=64*1024*1024,'Project byte budget exceeded');
  const captured=new Map<string,Buffer>();
  function walk(dir:string,rel:string){
    const before=canonicalStat(dir,true),entries=readdirSync(dir,{withFileTypes:true});
    need(entries.length<=512,'Project directory entry budget exceeded');
    for(const entry of entries){
      const name=safeSegment(entry.name),key=rel+name,child=join(dir,name);
      if(entry.isDirectory()) {need(prefixes.has(key),'Unexpected project directory');walk(child,key+'/');continue;}
      const r=expected.get(key);need(entry.isFile()&&r!==undefined,'Unexpected project file');
      const bytes=readFile(child,32*1024*1024,r.bytes);
      need(sha(bytes)===r.sha256,'Project bytes disagree with the captured inventory');
      expected.delete(key);if(retain)captured.set(key,bytes);
    }
    need(unchanged(before,canonicalStat(dir,true)),'Project directory changed during scan');
  }
  walk(path,'');
  need(expected.size===0&&unchanged(anchor,canonicalStat(path,true)),'Project inventory incomplete or folder changed');
  return {captured,identityKey};
}
function active(v:unknown,side:Side,project:unknown,doc:unknown) {
  const a=row(v),type=side==='schematic'?1:3;
  need(a.uuid===doc&&a.project===project&&a.type===type,'Wrong selected document');
  return {project_uuid:str(project),document_uuid:str(doc),document_type:type as 1|3,tab_id:str(a.tab)};
}

/** Decode and bind the pair for an in-process supervisor. The input may be replayed;
 * this function does not establish live provenance or grant revision authority. */
export function prepareOwnedVisiblePair(input:unknown) {
  try {
    const envelope=row(input);need(envelope.schema_version===1&&digest(envelope.expected_archive_sha256),'Version 1 and a pinned archive digest are required');
    const pin=str(envelope.expected_archive_sha256);
    const a=capture(envelope.import_capture,'native-import-save',midImport),b=capture(envelope.cold_capture,'readback',midCold);
    need(a.run!==b.run&&a.session!==b.session&&a.postDate<b.creation&&a.host.host_build_sha256===b.host.host_build_sha256,'Expected a later cold run on the same pinned host build');
    const ar=str(a.launch.run_root),br=str(b.launch.run_root);
    const rootIdentity=identity(canonicalStat(ar,true)),coldIdentity=identity(canonicalStat(br,true));
    need(rootIdentity!==coldIdentity&&samePath(dirname(ar),dirname(br))&&basename(ar).endsWith('-import')&&basename(br)===basename(ar).slice(0,-7)+'-cold','Runs must be distinct sibling import and cold folders');
    const archivePath=join(ar,'input','native-source.epro2'),source=join(ar,'documents','LCEDA-Pro','projects');
    const name=safeSegment(a.launch.import_project_name),sourceRoot=join(source,name),manifestPath=`${name}.eprj3`;
    const receiptPath=join(ar,'native-import-inventory.json');
    need(b.launch.source_root===sourceRoot&&b.launch.source_inventory_path===receiptPath&&b.launch.inventory_receipt_sha256===a.supervisor.inventory_sha256&&
      b.launch.source_manifest_relative===manifestPath&&b.window.manifest_name===manifestPath,'Cold source does not bind to this import');
    const receipt=readFile(receiptPath,1024*1024);
    need(sha(receipt)===a.supervisor.inventory_sha256,'Pinned source inventory receipt changed');
    const frozen=inventory(a.c.imported_files),r=row(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(receipt)));
    need(r.revision===name&&r.revision_kind==='native-ui-import-after-observed-exit'&&r.run_id===a.run&&r.archive_sha256===pin&&
      sameInventory(frozen,r.files)&&canonical(frozen)===canonical(b.before),'Saved and cold inventories differ');
    const archiveBytes=integer(a.launch.import_archive_bytes),archive=readFile(archivePath,1024*1024,archiveBytes);
    const intent=a.events[7]!,imported=a.events[8]!,project=str(intent.imported_project_uuid);
    need(sha(archive)===pin&&a.launch.import_archive_sha256===pin&&intent.archive_sha256===pin&&intent.archive_bytes===archiveBytes&&intent.project_name===name&&
      imported.archive_sha256===pin&&imported.imported_project_uuid===project&&digest(imported.manifest_sha256)&&project!==a.launch.project_uuid,'Native import does not bind to the independently selected archive');
    const views=list(a.supervisor.ui_events).map(row),picker=views[0],create=views[1],finished=views[2];
    need(views.length===3&&list(b.supervisor.ui_events).length===0&&picker&&create&&finished&&views.every(v=>v.run_id===a.run&&v.pid===a.pid&&v.process_created_utc===a.supervisor.process_created_utc&&v.window_handle===picker.window_handle)&&
      integer(picker.window_handle)>0&&new Set(views.map(v=>str(v.observation_id))).size===3&&date(picker.utc)>=a.creation&&date(picker.utc)<date(create.utc)&&date(create.utc)<date(finished.utc)&&date(finished.utc)<=a.postDate&&
      picker.step==='chooser-confirmed'&&picker.path===archivePath&&picker.sha256===pin&&picker.target_absent===true&&
      create.step==='create-form-confirmed'&&create.target_absent===true&&create.format==='eprj3'&&create.project===name&&create.directory===source&&
      finished.step==='native-success-observed'&&finished.manifest_exists===true&&finished.manifest_path===join(sourceRoot,manifestPath),'Native import UI was not observed on the retained process');
    const saved=folder(sourceRoot,frozen,false),copy=folder(join(br,'input','project'),frozen,true);
    const projectObservation=observeProjectReadOnly(manifestPath,copy.captured);
    const schematic=str(b.window.schematic_document_uuid),pcb=str(b.window.pcb_document_uuid);
    const boards=projectObservation.bindings.filter(x=>x.doc_type==='PCB'&&x.uuid===pcb&&x.board!==null).map(x=>x.board);
    need(boards.length===1&&a.window.schematic_document_uuid===schematic&&a.window.pcb_document_uuid===pcb,'Selected designs lack a single bound board');
    const expected:OwnedSourceExpected={acquisition_id:`visible:${a.run}:${b.run}`,archive_sha256:pin,archive_bytes:archiveBytes,
      host_build_sha256:a.host.host_build_sha256,board_uuid:str(boards[0]),schematic_document_uuid:schematic,pcb_document_uuid:pcb};
    const snapshot_id=`snapshot:${sha(canonical(frozen))}`;
    const event=(event_id:string,sequence:number)=>({event_id,sequence});
    const imp={...a.host,...event('import',1),outcome:'native-import-succeeded' as const,invocation_id:str(picker.observation_id),
      archive_sha256:pin,archive_bytes:archiveBytes,project_uuid:project};
    const save={...a.host,...event('save',4),outcome:'persisted-after-owned-exit' as const,invocation_id:str(finished.observation_id),
      import_event_id:imp.event_id,project_uuid:project,folder_identity:saved.identityKey,manifest_path:manifestPath,inventory:frozen};
    const freeze={...event('freeze',5),save_event_id:save.event_id,source_folder_identity:saved.identityKey,folder_identity:copy.identityKey,snapshot_id,
      copy_kind:'supervisor-byte-copy' as const,inventory:frozen};
    const open={...b.host,...event('open',6),outcome:'opened-frozen-folder' as const,freeze_event_id:freeze.event_id,folder_identity:copy.identityKey,
      snapshot_id,project_uuid:str(b.launch.project_uuid),inventory_before:b.before};
    const close={...b.host,...event('close',9),outcome:'readback-closed-after-owned-exit' as const,open_event_id:open.event_id,
      folder_identity:copy.identityKey,inventory_after:inventory(row(b.c.after).copy_inventory)};
    function documentSave(side:Side,i:number) {
      const doc=side==='schematic'?schematic:pcb,selected=a.events[9+2*i]!,result=a.events[10+2*i]!;
      const before=active(selected.response,side,project,doc),response=row(result.response),pre=row(response.before),post=row(response.after);
      need([selected,result].every(v=>v.side===side&&v.project_uuid===project&&v.window_id===a.window.window_id&&v.renderer_id===a.window.renderer_id)&&
        response.schema_version===1&&response.kind===`active-${side}-save`&&response.project_uuid===project&&response[`${side}_uuid`]===doc&&response.sdk_result==='true'&&response.saved===true&&
        pre.state==='matched'&&post.state==='matched'&&pre.tab_id===before.tab_id&&post.tab_id===before.tab_id,'Typed save did not succeed for the selected document');
      return {...a.host,...event(`save:${side}`,2+i),import_event_id:imp.event_id,invocation_id:str(result.invocation_id),saved:true as const,active_before:before,active_after:before};
    }
    function documentExport(side:Side,i:number) {
      const doc=side==='schematic'?schematic:pcb,selected=b.events[7+2*i]!,sealed=b.events[8+2*i]!;
      const a=active(selected.active,side,open.project_uuid,doc),before=row(sealed.active_before),after=row(sealed.active_after),e=row(sealed.event);
      need(selected.side===side&&sealed.side===side&&selected.invocation_id===sealed.before_invocation_id&&str(sealed.after_invocation_id)!==str(selected.invocation_id)&&
        [...Object.entries(a)].every(([k,v])=>before[k]===v&&after[k]===v)&&e.name===`${side}.enet`&&e.run_id===b.run&&e.host_session_id===b.session&&e.document_uuid===doc,
        'ENET export does not bind to the active selected document');
      const metadata={name:str(e.name),export_id:str(e.export_id),run_id:b.run,host_session_id:b.session,document_uuid:doc,file_identity:str(e.file_identity),byte_length:integer(e.byte_length),sha256:str(e.sha256)};
      const observation={...b.host,...event(`export:${side}`,7+i),open_event_id:open.event_id,export_id:metadata.export_id,file_identity:metadata.file_identity,bytes:metadata.byte_length,
        sha256:metadata.sha256,active_before:a,active_after:a};
      return {metadata,observation};
    }
    const docSaves={schematic:documentSave(sides[0],0),pcb:documentSave(sides[1],1)};
    const sch=documentExport('schematic',0),board=documentExport('pcb',1);
    const bytes=createOwnedEnetCaptureReader(join(br,'downloads'),{schematic:sch.metadata,pcb:board.metadata});
    const acquisition:OwnedNativeSourceAcquisition={acquisition_id:expected.acquisition_id,archive,frozen_files:copy.captured,
      import_event:imp,save_event:save,freeze_event:freeze,open_event:open,close_event:close,document_saves:docSaves,
      exports:{schematic:sch.observation,pcb:board.observation},capture_reader:bytes};
    const supervisor:OwnedNativeSourceSupervisor={readAcquisition:id=>id===acquisition.acquisition_id?acquisition:undefined};
    return {state:'prepared' as const,expected,supervisor,...outputFlags};
  }catch(error){return {state:'blocked' as const,stage:'visible-pair-capture' as const,reason:(error instanceof Error?error.message:String(error)).slice(0,512),...outputFlags};}
}

/** Wire replay evaluates consistency and never confers revision authority. */
export function reconcileOwnedVisiblePair(input:unknown) {
  try {
    const pair=prepareOwnedVisiblePair(input);
    if(pair.state==='blocked')return pair;
    return {...verifyOwnedNativeSourceRevision(pair.expected,pair.supervisor),...outputFlags};
  }catch(error){return {state:'blocked' as const,stage:'visible-pair-capture' as const,reason:(error instanceof Error?error.message:String(error)).slice(0,512),...outputFlags};}
}
