import {pairSpec,type PairMode} from './pair-modes.cjs';
/** Serial production candidate chain; never translates Job candidates into authority. */
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {parseStrictJson} from './probe.js';
import {inventory} from './project-inventory.js';
import {observeScopedPagePreflight} from './scoped-page-preflight.js';
import {sealCompleteE5Snapshot,verifyE5Snapshot,copyVerifiedE5Snapshot,type SnapshotFile} from './e5-project-snapshot.js';
import {writeE5WriterFinalInventory} from './e5-writer-final-inventory.js';
import {runOwnedE5HostChild} from './owned-e5-job-launcher.js';
import {ENGINE_SHA256,PATH_NAMES,validateOwnedE5WriterRequest,observeOwnedProjectFiles} from './owned-host-probe.cjs';
import {validatePcbPadNets,comparePcbPadNets} from './pcb-pad-nets.cjs';
import {observeProjectReadOnly} from './source-project.js';
import {observeCorrespondence} from './source-correspondence.js';
import {compareNetlistPair,compareSourceBindings} from './paired-netlists.js';
import {validateReadOnlyFrame} from './owned-editor-probe.cjs';

export interface OwnedE5CoordinatorRequest {
  schema_version: 1; kind: 'owned-e5-coordinator-request'; source_root: string; output_root: string;
  runtime_root: string; runner_path: string; executable_sha256: string; bootstrap_sha256: string;
  manifest_name: string; board_uuid: string; page_uuid: string; timeout_ms: number;
}
const REQUEST_KEYS=['schema_version','kind','source_root','output_root','runtime_root','runner_path','executable_sha256',
  'bootstrap_sha256','manifest_name','board_uuid','page_uuid','timeout_ms'];
const sha=(raw:Buffer|string)=>crypto.createHash('sha256').update(raw).digest('hex');
const fullHex=(value:unknown,length=64):value is string=>typeof value==='string'&&new RegExp('^[a-f0-9]{'+length+'}(?![\\s\\S])').test(value);
const json=(value:unknown)=>JSON.stringify(value);
const object=(value:unknown):value is Record<string,any>=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const rows=(files:Map<string,Buffer>):SnapshotFile[]=>[...files].map(([name,raw])=>({path:name,bytes:raw.length,sha256:sha(raw)}))
  .sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
const rowDigest=(value:SnapshotFile[])=>sha(json(value));
const writeJson=(file:string,value:unknown)=>fs.writeFile(file,JSON.stringify(value,null,2)+'\n',{flag:'wx'});
const inside=(root:string,target:string)=>{const rel=path.relative(root,target);return rel===''||(!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel));};

export function validateOwnedE5CoordinatorRequest(value:unknown):Readonly<OwnedE5CoordinatorRequest> {
  if(!object(value)||Object.keys(value).length!==REQUEST_KEYS.length||REQUEST_KEYS.some(key=>!Object.hasOwn(value,key))||
    Object.keys(value).some(key=>!REQUEST_KEYS.includes(key))||value.schema_version!==1||value.kind!=='owned-e5-coordinator-request'||
    ['source_root','output_root','runtime_root','runner_path'].some(key=>typeof value[key]!=='string'||!/^D:\\/u.test(value[key])||/[\x00-\x1f\x7f]/u.test(value[key])||path.resolve(value[key])!==value[key])||
    !fullHex(value.executable_sha256)||!fullHex(value.bootstrap_sha256)||
    typeof value.manifest_name!=='string'||!/^[^<>:"/\\|?*\x00-\x1f]+\.eprj3(?![\s\S])/u.test(value.manifest_name)||
    ![value.board_uuid,value.page_uuid].every(id=>typeof id==='string'&&/^[a-f0-9]{16,64}(?![\s\S])/u.test(id))||
    !Number.isSafeInteger(value.timeout_ms)||value.timeout_ms<10000||value.timeout_ms>420000)
    throw Error('Invalid fixed E5 coordinator request');
  if(inside(value.source_root,value.output_root)||inside(value.output_root,value.source_root)||
     inside(value.runtime_root,value.output_root)||inside(value.output_root,value.runtime_root))throw Error('E5 output/source/runtime roots must be disjoint');
  return Object.freeze(Object.fromEntries(REQUEST_KEYS.map(key=>[key,value[key]]))) as unknown as Readonly<OwnedE5CoordinatorRequest>;
}

async function canonicalD(value:string,kind:'file'|'directory') {
  if(!/^D:\\/u.test(value)||path.resolve(value)!==value||await fs.realpath(value)!==value)throw Error('Canonical D: path required');
  const stat=await fs.lstat(value);
  if(stat.isSymbolicLink()||(kind==='file'?!stat.isFile()||stat.nlink!==1:!stat.isDirectory()))throw Error('E5 file boundary invalid');
  return value;
}
async function readJson(file:string,limit=2*1024*1024) {
  await canonicalD(file,'file');const stat=await fs.stat(file);
  if(stat.size<2||stat.size>limit)throw Error('E5 JSON byte limit exceeded');
  const raw=await fs.readFile(file);if(raw.length!==stat.size)throw Error('E5 JSON changed while reading');
  return parseStrictJson(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(raw));
}
export async function readOwnedE5CoordinatorRequest(file:string) {return validateOwnedE5CoordinatorRequest(await readJson(file,16384));}

/** The saved final inventory can differ from input; probe byte claims must match actual files. */
export function verifyE5CoordinatorProjectFiles(host:unknown,before:Map<string,Buffer>,after:Map<string,Buffer>,writer:boolean) {
  if(!object(host)||!object(host.project_files)||!Array.isArray(host.project_files.before)||!Array.isArray(host.project_files.after))throw Error('E5 host project inventory missing');
  const expected=observeOwnedProjectFiles(before,after,writer?'e5-writer':'project-export');
  const normalize=(list:unknown[])=>list.map(row=>{if(!object(row)||typeof row.path!=='string'||!Number.isSafeInteger(row.bytes)||row.bytes<0||!fullHex(row.sha256))throw Error('Invalid host inventory row');
    return {path:row.path,bytes:row.bytes,sha256:row.sha256};}).sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
  if(json(normalize(host.project_files.before))!==json(rows(before))||json(normalize(host.project_files.after))!==json(rows(after))||
     host.project_bytes_unchanged!==expected.observation.project_bytes_unchanged||expected.read_only_violation)
    throw Error('E5 host inventory disagrees with external complete bytes');
  if(writer&&json(host.e5_writer_file_changes)!==json(expected.observation.e5_writer_file_changes))throw Error('E5 writer file changes disagree with external bytes');
  return expected.observation;
}

export async function runOwnedE5Coordinator(rawRequest:unknown) {
  return coordinate(rawRequest);
}

/** Separate entry point. Never fall back to writer if the seal or scope is missing. */
export async function runSealedPcbReader(rawRequest:unknown,pcbUuid:string,inventorySha:string,paired:PairMode=false) {
  if(typeof pcbUuid!=='string'||!/^[a-f0-9]{16,64}$/u.test(pcbUuid)||!fullHex(inventorySha))
    throw Error('Explicit PCB and saved inventory required');
  if(paired!==false&&!pairSpec(paired)) throw Error('Invalid paired netlist mode');
  return coordinate(rawRequest,{pcbUuid,inventorySha,paired});
}

function inspectScopedIpc(value:unknown, pads:ReturnType<typeof validatePcbPadNets>) {
  if (!object(value) || Object.keys(value).sort().join(',')!=='ipc_after,ipc_before,pads,pcb_uuid,project_uuid,tab_id' ||
      value.project_uuid!==pads.project_uuid || value.pcb_uuid!==pads.board_uuid || value.tab_id!==pads.tab_id ||
      !Array.isArray(value.pads) || value.pads.length<1 || value.pads.length>4096)
    throw Error('IPC frame identity or pad inventory mismatch');
  const expected=new Map<string, {designator:string; number:string; net:string}>();
  for (const component of pads.components) for (const pad of component.pads)
    expected.set(json([component.id,pad.id]),{designator:component.designator,number:pad.number,net:pad.net});
  let previous:string[]|undefined;
  for (const pad of value.pads) {
    if (!object(pad) || Object.keys(pad).sort().join(',')!=='component_id,designator,net,number,primitive_id,x,y' ||
        typeof pad.component_id!=='string' || typeof pad.primitive_id!=='string' ||
        ![pad.x,pad.y].every(v=>typeof v==='number'&&Number.isFinite(v)&&Math.abs(v)<=1e9))
      throw Error('IPC frame pad shape mismatch');
    const identity=[pad.component_id,pad.primitive_id], key=json(identity), match=expected.get(key);
    if (!match || pad.designator!==match.designator || pad.number!==match.number || pad.net!==match.net ||
        (previous && (identity[0]!<previous[0]! || (identity[0]===previous[0] && identity[1]!<=previous[1]!))))
      throw Error('IPC frame pad identity, sequence or net mismatch');
    expected.delete(key);
    previous=identity;
  }
  if (expected.size) throw Error('IPC frame missing previously observed pads');
  const stamp=(file:unknown)=>{
    if (!object(file) || Object.keys(file).sort().join(',')!=='base64,size' || typeof file.base64!=='string' ||
        file.base64.length>699052 || !Number.isSafeInteger(file.size) || file.size<1 || file.size>524288)
      throw Error('IPC frame artifact envelope invalid');
    const bytes=Buffer.from(file.base64,'base64');
    if (bytes.length!==file.size || bytes.toString('base64')!==file.base64) throw Error('IPC frame artifact bytes mismatch');
    return {bytes:bytes.length,sha256:sha(bytes)};
  };
  const before=stamp(value.ipc_before),after=stamp(value.ipc_after);
  return {project_uuid:pads.project_uuid,pcb_uuid:pads.board_uuid,ipc_before:before,ipc_after:after,
    ipc_byte_state:before.sha256===after.sha256?'same-bytes':'different-bytes',
    pad_observation:{count:value.pads.length,sha256:sha(json(value.pads)),position_unit:'mil'},
    atomic_snapshot:false,common_revision:'unknown',physical_mapping:'not-verified',engineering_verified:false};
}

async function coordinate(rawRequest:unknown,pad?:{pcbUuid:string;inventorySha:string;paired:PairMode}) {
  const request=validateOwnedE5CoordinatorRequest(rawRequest);
  await canonicalD(request.source_root,'directory');await canonicalD(request.runtime_root,'directory');await canonicalD(request.runner_path,'file');
  await canonicalD(path.dirname(request.output_root),'directory');
  // A fresh root prevents accidental replay or overwriting previous evidence.
  await fs.mkdir(request.output_root,{recursive:false});
  const deadline=Date.now()+request.timeout_ms;
  const report:Record<string,any>={schema_version:1,kind:pairSpec(pad?.paired)?.kind??(pad?'sealed-pcb-reader-result':'owned-e5-coordinator-result'),state:'blocked',engineering_gate:'blocked',
    engineering_verified:false,revision_authority:'unknown',evidence_trust:'direct-launch-byte-consistency-candidate',
    request,steps:[],blockers:['revision-authority-unavailable','complete-semantic-coverage-unverified','pin-net-pin-pad-drc-unverified']};
  const check=()=>{if(Date.now()>=deadline)throw Error('E5 coordinator deadline exhausted; outcome unknown; no replay');};
  const step=(name:string)=>{check();report.steps.push({name,at:new Date().toISOString()});};
  const exe=path.join(request.runtime_root,'lceda-pro.exe'),engine=path.join(request.runtime_root,'resources','jlceda-host-engine','app.js');
  const bootstrap=path.join(request.runtime_root,'resources','app','probe-built.cjs');
  const buildRoot=path.dirname(fileURLToPath(import.meta.url));
  let lock:Awaited<ReturnType<typeof fs.open>>|undefined;
  const lockPath=path.join(path.dirname(request.output_root),'.e5-coordinator.lock');
  try {
    lock=await fs.open(lockPath,'wx');
    for(const file of [exe,engine,bootstrap,path.join(buildRoot,'owned-host-probe.cjs')])await canonicalD(file,'file');
    const expectedBootstrap="'use strict';\nrequire(process.env.EDA_OWNED_PROBE_MODULE).runOwnedHostProbe().catch(error=>{console.error(error);require('electron').app.exit(96);});\n";
    if(sha(await fs.readFile(exe))!==request.executable_sha256||sha(await fs.readFile(engine))!==ENGINE_SHA256||
       sha(await fs.readFile(bootstrap))!==request.bootstrap_sha256||(await fs.readFile(bootstrap,'utf8')).replaceAll('\r\n','\n')!==expectedBootstrap)
      throw Error('E5 runtime executable/engine/bootstrap identity mismatch');
    const pkg=await readJson(path.join(request.runtime_root,'resources','app','package.json'),16384);
    if(!object(pkg)||pkg.main!=='probe-built.cjs'||await fs.lstat(path.join(request.runtime_root,'resources','app.asar')).then(()=>true,()=>false))
      throw Error('E5 runtime bootstrap package mismatch');
    const original=await inventory(request.source_root);
    if(!original.has(request.manifest_name)||[...original.keys()].filter(name=>name.toLowerCase().endsWith('.eprj3')).length!==1)throw Error('Exactly one requested manifest required');
    const sourceRows=rows(original);
    if(pad && rowDigest(sourceRows)!==pad.inventorySha) throw Error('Initial PCB inventory mismatch');
    const preflight=observeScopedPagePreflight(request.manifest_name,original,{board_uuid:request.board_uuid,page_uuid:request.page_uuid,inventory_sha256:rowDigest(sourceRows)});
    const launch=async(role:'writer'|'reader'|'pcb-reader',sourceSeal:Awaited<ReturnType<typeof sealCompleteE5Snapshot>>)=>{
      const runId=crypto.randomUUID(),runRoot=path.join(request.output_root,role);
      await fs.mkdir(runRoot);
      const copied=await copyVerifiedE5Snapshot({seal:sourceSeal,outputRoot:path.join(runRoot,'input')});
      const projectRoot=copied.project_root,before=await inventory(projectRoot),inputRows=rows(before),inputSha=rowDigest(inputRows);
      if(inputSha!==sourceSeal.inventory_sha256) throw Error('Launch input differs from sealed snapshot');
      const projectId=sha(projectRoot),mode=role==='writer'?'e5-writer':role==='pcb-reader'?(pairSpec(pad?.paired)?.mode??'pcb-pad-nets-readonly'):'project-export';
      observeScopedPagePreflight(request.manifest_name,before,{board_uuid:request.board_uuid,page_uuid:request.page_uuid,inventory_sha256:inputSha});
      const env:NodeJS.ProcessEnv={};
      for(const key of ['SystemRoot','WINDIR','PATH','PATHEXT','COMSPEC','SystemDrive','NUMBER_OF_PROCESSORS','PROCESSOR_ARCHITECTURE','OS'])
        if(typeof process.env[key]==='string')env[key]=process.env[key]!;
      for(const name of [...PATH_NAMES,'localAppData'])await fs.mkdir(path.join(runRoot,name),{recursive:true});
      Object.assign(env,{HOME:path.join(runRoot,'home'),USERPROFILE:path.join(runRoot,'home'),APPDATA:path.join(runRoot,'appData'),LOCALAPPDATA:path.join(runRoot,'localAppData'),
        TEMP:path.join(runRoot,'temp'),TMP:path.join(runRoot,'temp'),TMPDIR:path.join(runRoot,'temp'),
        EDA_OWNED_PROBE_ROOT:runRoot,EDA_OWNED_PROBE_MODE:mode,EDA_OWNED_PROBE_MODULE:path.join(buildRoot,'owned-host-probe.cjs'),EDA_OWNED_ENGINE:engine,
        EDA_OWNED_PROJECT_MANIFEST:path.join(projectRoot,request.manifest_name),EDA_OWNED_PROJECT_UUID:projectId,EDA_OWNED_BOARD_UUID:request.board_uuid,
        EDA_OWNED_PAGE_UUID:request.page_uuid,EDA_OWNED_SOURCE_INVENTORY_SHA256:inputSha,EDA_OWNED_SUPERVISOR_RUN_ID:runId});
      let writerInput:ReturnType<typeof validateOwnedE5WriterRequest>|undefined;
      if(role==='writer'){
        writerInput=validateOwnedE5WriterRequest({schema_version:1,kind:'owned-e5-writer-request',operation:'save-close-schematic',
          run_id:runId,project_uuid:projectId,board_uuid:request.board_uuid,page_uuid:request.page_uuid,inventory_sha256:inputSha},
          {run_id:runId,project_uuid:projectId,board_uuid:request.board_uuid,page_uuid:request.page_uuid,inventory_sha256:inputSha});
        env.EDA_OWNED_E5_WRITER_REQUEST=path.join(runRoot,'e5-writer-request.json');
        await writeJson(env.EDA_OWNED_E5_WRITER_REQUEST,writerInput);
        env.EDA_OWNED_E5_WRITER_REQUEST_SHA256=sha(await fs.readFile(env.EDA_OWNED_E5_WRITER_REQUEST));
      }else if(role==='pcb-reader'){
        env.EDA_OWNED_PAD_PCB_UUID=pad!.pcbUuid;
      }else{
        env.EDA_OWNED_PROJECT_REQUEST=path.join(runRoot,'archive-request.json');
        await writeJson(env.EDA_OWNED_PROJECT_REQUEST,{schema_version:1,kind:'owned-project-export-request',archiveOnly:true,captureEnet:true,
          maxBytes:786432,page:{project_uuid:projectId,page_uuid:request.page_uuid}});
      }
      const started=new Date().toISOString();
      const launchRequest={schema_version:1,kind:'e5-coordinator-host-launch',role,supervisor_run_id:runId,started_utc:started,
        exe,
        project_uuid:projectId,board_uuid:request.board_uuid,page_uuid:request.page_uuid,inventory_sha256:inputSha,
        source_snapshot_id:sourceSeal.snapshot_id,source_root_sha256:sourceSeal.root_sha256,mode,executable_sha256:request.executable_sha256,
        ...(pad?{pcb_uuid:pad.pcbUuid}:{}),
        ...(writerInput?{e5_writer_request:{relative_path:'e5-writer-request.json',request:writerInput,sha256:env.EDA_OWNED_E5_WRITER_REQUEST_SHA256,
          bytes:(await fs.stat(env.EDA_OWNED_E5_WRITER_REQUEST!)).size}}:{})};
      await writeJson(path.join(runRoot,'launch-request.json'),launchRequest);step(role+'-launch-request-written');
      check();const remaining=Math.min(210000,deadline-Date.now());if(remaining<1000)throw Error('Insufficient remaining E5 launch budget');
      const result=await runOwnedE5HostChild({runnerPath:request.runner_path,executablePath:exe,expectedExecutableSha256:request.executable_sha256,
        args:['--user-data-dir='+path.join(runRoot,'userData'),'--crash-dumps-dir='+path.join(runRoot,'crashDumps'),
          '--log-file='+path.join(runRoot,'logs','chromium.log'),'--no-first-run','--disable-breakpad'],cwd:runRoot,env,
        hostReceiptPath:path.join(runRoot,'probe-result.json'),expectedMode:mode,timeoutMs:remaining});
      const exitObserved=new Date().toISOString();
      report[role]={run_id:runId,run_root:runRoot,state:result.state,host_receipt_sha256:result.host_receipt_sha256??null,
        job_state:result.job.state,root_pid:result.job.receipt?.root_pid??null,error:result.error??null};
      // The host owns probe-result.json; do not duplicate its large raw payload.
      const {host_receipt:_hostReceipt,...jobResult}=result;
      await writeJson(path.join(runRoot,'job-result.json'),jobResult);
      if(result.state!=='host-process-bound-candidate'||!result.host_receipt||!result.job.receipt||!result.job.job_exit_observation)
        throw Error(role+' Job/host observation blocked: '+result.error);
      const host=result.host_receipt as Record<string,any>,job=result.job.receipt;
      const launchRecord={...launchRequest,pid:job.root_pid,process_creation_filetime:job.root_creation_filetime};
      await writeJson(path.join(runRoot,'launch.json'),launchRecord);
      await writeJson(path.join(runRoot,'lifecycle-observation.json'),{supervisor_run_id:runId,pid:job.root_pid,exited:true,exit_code:job.exit_code,
        possible_residual_pids:[],census_error:null,observed_utc:exitObserved,evidence_trust:'separate-os-job-query-candidate',engineering_verified:false});
      if(host.engine_sha256!==ENGINE_SHA256||host.supervisor_run_id!==runId||host.scoped_page_preflight?.inventory_sha256!==inputSha||
        host.scoped_page_preflight?.selected?.page_uuid!==request.page_uuid||host.scoped_page_preflight?.selected?.board_uuid!==request.board_uuid)
        throw Error(role+' host launch context mismatch');
      const after=await inventory(projectRoot);
      const external=verifyE5CoordinatorProjectFiles(host,before,after,role==='writer');
      await writeJson(path.join(runRoot,'external-project-comparison.json'),external);
      if(role==='writer'){
        if(sha(await fs.readFile(env.EDA_OWNED_E5_WRITER_REQUEST!))!==env.EDA_OWNED_E5_WRITER_REQUEST_SHA256)
          throw Error('Writer launch request bytes changed during host execution');
        if(json(host.e5_writer_request?.request)!==json(writerInput)||host.e5_writer_request?.sha256!==env.EDA_OWNED_E5_WRITER_REQUEST_SHA256||
           host.design_write!=='save-close-host-candidate'||host.e5_writer_lifecycle?.state!=='tab-closed-process-exit-pending'||
           host.e5_writer_lifecycle?.engineering_verified!==false||host.e5_writer_lifecycle?.fresh_process_verified!==false||
           host.e5_writer_lifecycle?.process_tree_exit!=='external-observation-required'||host.e5_writer_lifecycle?.snapshot_seal!=='not-run')
          throw Error('Writer fixed request or lifecycle candidate mismatch');
        const writer=host.host_observation?.editor?.e5_writer?.payload?.writer,tab=host.host_observation?.editor?.e5_tab_after_close?.census;
        if(writer?.save!==true||writer?.close!==true||writer?.persist?.ok!==true||tab?.state!=='absent')throw Error('Writer save/persist/close/tab evidence incomplete');
        const final=await writeE5WriterFinalInventory(runRoot);report.writer_final_inventory=final.receipt;
        const editor=host.host_observation.editor;
        await writeJson(path.join(runRoot,'supervisor-result.json'),{status:'e5-save-close-host-candidate',pid:job.root_pid,supervisor_run_id:runId,
          project_bytes_unchanged:external.project_bytes_unchanged,before_evidence_id:editor.e5_tab_baseline?.census?.evidence_id,
          after_evidence_id:tab.evidence_id,engineering_verified:false,process_tree_exit:'external-observation-required',snapshot_seal:'not-run',
          fresh_process_verified:false,writer_final_inventory:'final-project-inventory.json'});
      }else if(role==='pcb-reader'){
        const editor=host.host_observation?.editor;
        if(host.design_write!=='not-run'||host.project_bytes_unchanged!==true||host.pad_pcb_preflight?.pcb_uuid!==pad!.pcbUuid||
          editor?.ui_scope!==mode||editor.window_destroyed!==true||editor.design_write!=='not-run'||inputSha!==pad!.inventorySha)
          throw Error('PCB reader scope mismatch');
        const pads=validatePcbPadNets(editor.handshake?.payload?.pads,{project_uuid:projectId,board_uuid:pad!.pcbUuid,
          board_title:host.scoped_page_preflight.selected.board_title});
        report.pcb_observation={pcb_uuid:pad!.pcbUuid,components:pads.components.length,
          pads:pads.components.reduce((n,c)=>n+c.pads.length,0),inventory_sha256:inputSha,readback_sha256:sha(json(pads)),
          coverage:'host-returned-only',atomic_snapshot:false,engineering_verified:false};
      }else{
        if(host.design_write!=='not-run'||host.project_bytes_unchanged!==true)throw Error('Reader must remain read-only');
        const exported=host.host_observation?.editor?.handshake?.payload?.project_export;
        if(exported?.status!=='project-archive-exported-unverified'||exported.design_write!=='not-run'||exported.engineering_verified!==false)
          throw Error('Reader export candidate missing');
        if(exported.enet?.project_uuid!==projectId||exported.enet?.context_page_uuid!==request.page_uuid||
          exported.enet?.page_scope!=='unknown'||exported.enet?.revision_authority!=='unknown')throw Error('Reader ENET context or authority mismatch');
        for(const [name,data,limit] of [['project-archive.epro2',exported.file,786432],['project-netlist.enet',exported.enet,1048576]] as const){
          if(!object(data)||typeof data.base64!=='string'||!fullHex(data.sha256)||!Number.isSafeInteger(data.size)||data.size<1||data.size>limit)throw Error('Reader artifact envelope invalid');
          const bytes=Buffer.from(data.base64,'base64');
          if(bytes.toString('base64')!==data.base64||bytes.length!==data.size||sha(bytes)!==data.sha256)throw Error('Reader artifact bytes mismatch');
          if(name==='project-netlist.enet'){
            const net=parseStrictJson(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
            if(!object(net)||net.projectId!==projectId||!object(net.components))throw Error('Reader ENET envelope does not match host context');
          }
          await fs.writeFile(path.join(runRoot,name),bytes,{flag:'wx'});
        }
        report.reader_artifacts={archive_bytes:exported.file.size,archive_sha256:exported.file.sha256,enet_bytes:exported.enet.size,
          enet_sha256:exported.enet.sha256,revision_authority:'unknown',enet_page_scope:'unknown',atomic_snapshot:false};
        await writeJson(path.join(runRoot,'supervisor-result.json'),{status:'e5-reader-host-candidate',pid:job.root_pid,supervisor_run_id:runId,
          project_bytes_unchanged:true,engineering_verified:false,...report.reader_artifacts});
      }
      step(role+'-exited-and-bytes-compared-candidate');
      return {runId,projectRoot,host,result,after,inputSha};
    };
    if(pad){
      const seal_path=path.join(path.dirname(request.source_root),'snapshot-seal.json');
      const raw=await readJson(seal_path);
      if(!object(raw)||raw.project_root!=='project'||path.basename(request.source_root)!=='project'||
        raw.inventory_sha256!==pad.inventorySha||raw.project_manifest!==request.manifest_name)
        throw Error('Saved snapshot identity mismatch');
      const seal={...raw,project_root:request.source_root,seal_path} as Awaited<ReturnType<typeof sealCompleteE5Snapshot>>;
      await verifyE5Snapshot(seal);
      const project=observeProjectReadOnly(request.manifest_name,original);
      const matches=project.bindings.filter(b=>b.doc_type==='PCB'&&b.uuid===pad.pcbUuid);
      if(matches.length!==1||matches[0]!.board!==request.board_uuid)throw Error('Saved PCB board mismatch');
      const views=matches[0]!.observation.views.filter(v=>v.uuid===pad.pcbUuid&&v.doc_type==='PCB');
      if(views.length!==1) throw Error('Saved PCB source view missing or ambiguous');
      const result=await launch('pcb-reader',seal);
      report.declaration_comparison=comparePcbPadNets(result.host.host_observation.editor.handshake.payload.pads,views[0]!);
      if(pad.paired){
        const editor=result.host.host_observation.editor,hand=editor.handshake;
        const invocation=hand.ack?.invocationId;
        if(hand.ack?.accepted!==true||hand.ack.ok!==true||typeof invocation!=='string'||!invocation.trim()||
           typeof editor.session_id!=='string'||!editor.session_id.trim()||
           json(hand.payload)!==json(validateReadOnlyFrame(hand.frame,editor.session_id,invocation))||
           json(hand.payload)!==json(parseStrictJson(hand.frame.reply.json)))
          throw Error('Paired netlist frame mismatch');
        if(pad.paired==='ipc'){
          const pads=validatePcbPadNets(hand.payload.pads,{project_uuid:sha(result.projectRoot),board_uuid:pad.pcbUuid,
            board_title:preflight.selected.board_title});
          report.ipc_observation=inspectScopedIpc(hand.payload.ipc,pads);
        }else{
          const pair=hand.payload.pair;
          if(pad.paired==='file'){
            // Preserve the renderer frame verbatim. Bind the bytes in a separate comparison input.
            const file=pair?.schematic?.netlist_file;
            if(!object(file)||Object.keys(file).sort().join(',')!=='base64,size'||typeof file.base64!=='string'||file.base64.length>1398104)
              throw Error('Missing or invalid renderer netlist file');
            report.file_sha256=sha(Buffer.from(file.base64,'base64'));
          }
          const input=pad.paired==='file'?{...pair,schematic:{...pair.schematic,
            netlist_file:{...pair.schematic.netlist_file,sha256:report.file_sha256}}}:pair;
          const components=observeCorrespondence(project,'scoped-readonly').components;
          if(pad.paired==='bindings'||pad.paired==='placement'||pad.paired==='units')
            report.bindings=compareSourceBindings(input,hand.payload.pads,preflight.selected,components,
              pad.paired==='placement',pad.paired==='units'?project:undefined);
          else report.netlists=compareNetlistPair(input,hand.payload.pads,preflight.selected,components,pad.paired==='file',pad.paired==='pins',
            pad.paired==='census'?observeProjectReadOnly(request.manifest_name,result.after,{project_uuid:sha(result.projectRoot)}):undefined);
        }
      }
      await verifyE5Snapshot(seal);
      if(json(await readJson(seal_path))!==json(raw))throw Error('Saved seal changed');
      step('sealed-pcb-reader-observed');report.state=pairSpec(pad.paired)?.state??'pcb-readback-candidate';
      return report;
    }
    const intake=await sealCompleteE5Snapshot({sourceProjectRoot:request.source_root,outputRoot:path.join(request.output_root,'intake-snapshot'),sourceRunId:crypto.randomUUID()});
    report.intake_snapshot=intake;step('intake-snapshot-sealed-candidate');
    const writer=await launch('writer',intake);
    if(json(rows(await inventory(request.source_root)))!==json(sourceRows))throw Error('Original project changed during writer');
    check();const saved=await sealCompleteE5Snapshot({sourceProjectRoot:writer.projectRoot,outputRoot:path.join(request.output_root,'saved-snapshot'),sourceRunId:writer.runId});
    if(saved.inventory_sha256!==report.writer_final_inventory.inventory_sha256)throw Error('Saved snapshot differs from writer final inventory');
    report.saved_snapshot=saved;await verifyE5Snapshot(saved);step('saved-snapshot-sealed-candidate');
    const reader=await launch('reader',saved);
    const writerIdentity=writer.result.job.receipt!,readerIdentity=reader.result.job.receipt!;
    if(writer.runId===reader.runId||writer.projectRoot===reader.projectRoot||
      (writerIdentity.root_pid===readerIdentity.root_pid&&writerIdentity.root_creation_filetime===readerIdentity.root_creation_filetime))
      throw Error('Reader is not an independent process/path');
    if(reader.inputSha!==saved.inventory_sha256)throw Error('Reader input does not match saved snapshot');
    await verifyE5Snapshot(saved);
    if(json(rows(await inventory(request.source_root)))!==json(sourceRows))throw Error('Original project changed');
    step('candidate-chain-completed-engineering-still-blocked');report.state='candidate-chain-observed';
  }catch(error){report.state='blocked';report.error=error instanceof Error?error.message:String(error);report.blockers.push(report.error);}
  finally{
    if(lock){await lock.close();await fs.unlink(lockPath);}
    await writeJson(path.join(request.output_root,'coordinator-result.json'),report);
  }
  return report;
}
