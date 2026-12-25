/** Independent hidden original-path capture. No copy/rebind/save/close/import. */
import fs from 'node:fs';
import {isDeepStrictEqual} from 'node:util';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawn,spawnSync,type ChildProcess} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {inventory} from './project-inventory.js';
import {createOwnedChildEnvironment} from './owned-child-environment.js';
import {ENGINE_SHA256,PATH_NAMES} from './owned-host-probe.cjs';
import {canonicalOriginalD,parseOriginalReadonlyRequest,parseUniqueJson,validateOriginalReadonlySnapshot,originalReadonlyStages,validateOriginalDependencyObservation,type OriginalReadonlyRequest} from './owned-project-export.cjs';
import {validateLibraryObservation} from './library-observation.js';

/** Bind resolved rows to the separately captured, byte-checked ENET stage. */
export function verifyDependencyEnet(dep:any, net:any){
 for(const row of dep.components){
  if(!row.library_resolution)continue;
  const id=row.selected.unique_id;
  if(net?.projectId!==dep.project_uuid||!net.components||!Object.hasOwn(net.components,id)||
    !isDeepStrictEqual(net.components[id],row.netlist))throw Error('External dependency ENET instance mismatch');
 }
}
const hash=(v:Buffer|string)=>crypto.createHash('sha256').update(v).digest('hex');
const within=(root:string,target:string)=>{const rel=path.relative(root,target);return rel===''||(!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel));};
const overlap=(a:string,b:string)=>within(a,b)||within(b,a);
const EXE_SHA='2093e35d77eab5b10e05f507fc5822de8893c30f8457a22c81793afbf068a3e5';
const BOOTSTRAP="'use strict';\nrequire(process.env.EDA_OWNED_PROBE_MODULE).runOwnedHostProbe().catch(error=>{console.error(error);require('electron').app.exit(96);});\n";
export function parseOriginalReadonlyCliArgs(args:string[]){
 const allowed=['--runtime-root','--run-root','--request','--request-sha256'],map=new Map<string,string>();
 for(let i=0;i<args.length;i+=2){const k=args[i],v=args[i+1];if(!k||!allowed.includes(k)||map.has(k)||!v||v.startsWith('--'))throw Error('Only fixed runtime-root/run-root/request/request-sha256 arguments accepted');map.set(k,v);}
 if(map.size!==4||!/^[a-f0-9]{64}(?![\s\S])/u.test(map.get('--request-sha256')!))throw Error('Four fixed arguments and explicit request SHA-256 required');
 return {runtimeRoot:map.get('--runtime-root')!,runRoot:map.get('--run-root')!,request:map.get('--request')!,requestSha256:map.get('--request-sha256')!};
}
export function sanitizeOriginalReadonlyChildEnv(request:Readonly<OriginalReadonlyRequest>,runRoot:string,base:NodeJS.ProcessEnv=process.env){
 const clean:NodeJS.ProcessEnv={};
 for(const key of ['SystemRoot','WINDIR','PATH','PATHEXT','COMSPEC','SystemDrive','NUMBER_OF_PROCESSORS','PROCESSOR_ARCHITECTURE','OS'])if(base[key]!==undefined)clean[key]=base[key];
 const env=createOwnedChildEnvironment(runRoot,clean,{EDA_OWNED_PROBE_ROOT:runRoot,EDA_OWNED_PROBE_MODE:'original-source-readonly-v1',EDA_OWNED_ORIGINAL_REQUEST:path.join(runRoot,'request.json')});
 // run_id is data inside the externally pinned request, never an environment mode.
 if(!request.run_id)throw Error('Original request run identity missing');return env;
}
/** Actual child ownership seam. Deadline never replays or kills an unrelated tree. */
export async function superviseOriginalReadonlyChild(child:Pick<ChildProcess,'pid'|'once'|'removeListener'>,recordLaunch:()=>void,timeoutMs=180000){
 if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>180000)throw Error('Invalid original owner deadline');
 let timer:ReturnType<typeof setTimeout>|undefined,error:string|undefined,launchError:string|undefined;
 let resolveExit!:(value:{code:number|null;signal:NodeJS.Signals|null}|null)=>void;
 const onError=(e:Error)=>{error=e.message;if(!child.pid)resolveExit(null);};let onClose!:(code:number|null,signal:NodeJS.Signals|null)=>void;
 const exited=new Promise<{code:number|null;signal:NodeJS.Signals|null}|null>(resolve=>{resolveExit=resolve;onClose=(code,signal)=>resolve({code,signal});child.once('error',onError);child.once('close',onClose);});
 try{
  try{recordLaunch();}catch(e){launchError=e instanceof Error?e.message:String(e);}
  const exit=await Promise.race([exited,new Promise<null>(resolve=>{timer=setTimeout(()=>resolve(null),timeoutMs);})]);
  return {exit,pid:child.pid??null,state:exit&&!error&&!launchError?'exited':'unknown',...(error?{error}:{}),...(launchError?{launch_record_error:launchError}:{})};
 }finally{if(timer!==undefined)clearTimeout(timer);child.removeListener('error',onError);child.removeListener('close',onClose);}
}
export function evaluateOriginalReadonlyLifecycle(host:any,editor:any,exit:{code:number|null;signal:string|null}|null,census:unknown,pid:number){
 if(!exit||exit.code!==0||exit.signal!==null||!Array.isArray(census)||census.length||!Number.isSafeInteger(pid)||pid<1||host?.pid!==pid||
   host?.mode!=='original-source-readonly-v1'||host?.status!=='probe-operations-returned'||host?.design_write!=='not-run'||host?.project_bytes_unchanged!==true||
   host?.host_observation?.active_before!==true||host?.host_observation?.reused!==false||host?.host_observation?.active_after_dispose!==false||
   editor?.window_destroyed!==true||editor?.design_write!=='not-run'||!['original-source-readonly-v1','original-source-readonly-v2'].includes(editor?.original_source?.contract)||
   !Array.isArray(editor?.original_source?.artifacts)||editor.original_source.artifacts.length!==(editor.original_source.contract==='original-source-readonly-v2'?4:3))throw Error('Original process exit/dispose/census incomplete; outcome unknown');
 return {state:'original-source-readback-candidate',engineering_verified:false,fresh_process_verified:false,revision_authority:'unknown',enet_page_scope:'unknown'} as const;
}
/** Separate OS read. An unreadable EDA process is an uncertainty, never an empty census. */
function census(exe:string,runRoot:string,temp:string,pid?:number):{pid:number;created:string}[]{
 const system=process.env.SystemRoot;if(!system)throw Error('Windows process census unavailable');
 const program='$ErrorActionPreference="Stop";$p=@(Get-CimInstance Win32_Process | Where-Object { ($env:EDA_ORIGINAL_PID -and $_.ProcessId -eq [int]$env:EDA_ORIGINAL_PID) -or $_.ExecutablePath -ieq $env:EDA_ORIGINAL_EXE -or ($_.Name -ieq "lceda-pro.exe" -and ((-not $_.ExecutablePath) -or (-not $_.CommandLine) -or $_.CommandLine.IndexOf($env:EDA_ORIGINAL_RUN,[StringComparison]::OrdinalIgnoreCase) -ge 0)) } | ForEach-Object { @{pid=[int]$_.ProcessId;created=$_.CreationDate.ToUniversalTime().ToString("o")} });[Console]::Write((ConvertTo-Json -InputObject $p -Compress))';
 const result=spawnSync(path.join(system,'System32/WindowsPowerShell/v1.0/powershell.exe'),['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(program,'utf16le').toString('base64')],
  {windowsHide:true,encoding:'utf8',timeout:15000,maxBuffer:65536,cwd:temp,env:{...process.env,TEMP:temp,TMP:temp,TMPDIR:temp,PSModuleAnalysisCachePath:path.join(temp,'ps-module-analysis'),EDA_ORIGINAL_PID:pid===undefined?'':String(pid),EDA_ORIGINAL_EXE:exe,EDA_ORIGINAL_RUN:runRoot}});
 if(result.error||result.status!==0)throw Error('Original runtime census failed');
 const rows=parseUniqueJson(result.stdout);if(!Array.isArray(rows)||!rows.every(v=>v&&Object.keys(v).sort().join(',')==='created,pid'&&Number.isSafeInteger(v.pid)&&v.pid>0&&typeof v.created==='string'&&!Number.isNaN(Date.parse(v.created))))throw Error('Malformed original runtime census');return rows;
}
function readBounded(file:string,maximum:number){
 canonicalOriginalD(file,'file');const stat=fs.statSync(file);if(stat.size<1||stat.size>maximum)throw Error('Original input byte limit exceeded');
 const raw=fs.readFileSync(file),after=fs.statSync(file);if(raw.length!==stat.size||after.size!==stat.size||after.mtimeMs!==stat.mtimeMs||after.ctimeMs!==stat.ctimeMs)throw Error('Original input changed during read');return raw;
}
export async function runOriginalReadonlyCli(options:ReturnType<typeof parseOriginalReadonlyCliArgs>){
 if(process.platform!=='win32')throw Error('Original hidden host requires Windows');
 for(const k of ['TEMP','TMP','npm_config_cache'])if(!process.env[k]||!/^D:\\/u.test(process.env[k]!))throw Error('Load scripts/project-env.ps1 before original read-only capture');
 const runtime=canonicalOriginalD(options.runtimeRoot,'directory'),build=canonicalOriginalD(path.dirname(fileURLToPath(import.meta.url)),'directory');
 const requestPath=canonicalOriginalD(options.request,'file'),requestRaw=readBounded(requestPath,262144);
 if(hash(requestRaw)!==options.requestSha256)throw Error('Explicit request SHA-256 mismatch');
 const request=parseOriginalReadonlyRequest(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(requestRaw));
 const manifest=canonicalOriginalD(request.project_path,'file'),source=canonicalOriginalD(path.dirname(manifest),'directory');
 const root=options.runRoot;
 if(!/^D:\\/u.test(root)||path.resolve(root)!==root||root===path.dirname(root)||fs.existsSync(root)||[source,runtime,build].some(p=>overlap(p,root))||within(root,requestPath))throw Error('Fresh disjoint original run root required');
 canonicalOriginalD(path.dirname(root),'directory');
 const exe=canonicalOriginalD(path.join(runtime,'lceda-pro.exe'),'file'),engine=canonicalOriginalD(path.join(runtime,'resources/jlceda-host-engine/app.js'),'file'),bootstrap=canonicalOriginalD(path.join(runtime,'resources/app/probe-built.cjs'),'file');
 if(hash(readBounded(exe,256*1048576))!==EXE_SHA||hash(readBounded(engine,64*1048576))!==ENGINE_SHA256||readBounded(bootstrap,16384).toString('utf8').replaceAll('\r\n','\n')!==BOOTSTRAP||
  parseUniqueJson(readBounded(path.join(runtime,'resources/app/package.json'),16384).toString('utf8')).main!=='probe-built.cjs'||fs.existsSync(path.join(runtime,'resources/app.asar')))throw Error('Pinned original runtime identity mismatch');
 const original=await inventory(source);for(const name of original.keys())canonicalOriginalD(path.join(source,...name.split('/')),'file');
 const before=await validateOriginalReadonlySnapshot(request,original);
 if(census(exe,root,process.env.TEMP!).length)throw Error('Original runtime already active or unreadable EDA process; no launch');
 fs.mkdirSync(root);
 const write=(name:string,value:unknown)=>fs.writeFileSync(path.join(root,name),JSON.stringify(value,null,2)+'\n',{flag:'wx'});
 const report:any={schema_version:1,kind:'owned-original-source-readonly-result',state:'unknown',engineering_verified:false,fresh_process_verified:false,revision_authority:'unknown',request_sha256:options.requestSha256,request,
  relation:{kind:'reconciliation',readback_id:request.reconciles_readback_id,receipt_sha256:request.reconciles_receipt_sha256},before,process_started:false,started_at:new Date().toISOString()};
 const descriptors:number[]=[];
 try{
  for(const name of [...PATH_NAMES,'localAppData'])fs.mkdirSync(path.join(root,name));
  fs.writeFileSync(path.join(root,'request.json'),requestRaw,{flag:'wx'});
  const env=sanitizeOriginalReadonlyChildEnv(request,root);
  Object.assign(env,{EDA_OWNED_ENGINE:engine,EDA_OWNED_PROBE_MODULE:canonicalOriginalD(path.join(build,'owned-host-probe.cjs'),'file'),EDA_OWNED_ORIGINAL_REQUEST_SHA256:options.requestSha256});
  const builds=fs.readdirSync(build).filter(n=>/\.(?:c?js)$/u.test(n)).sort().map(n=>({path:n,sha256:hash(readBounded(path.join(build,n),32*1048576))}));write('build-identity.json',{files:builds,engine_sha256:ENGINE_SHA256,exe_sha256:EXE_SHA,bootstrap_sha256:hash(fs.readFileSync(bootstrap))});
  const stdout=fs.openSync(path.join(root,'stdout.log'),'wx'),stderr=fs.openSync(path.join(root,'stderr.log'),'wx');descriptors.push(stdout,stderr);
  const child=spawn(exe,['--user-data-dir='+path.join(root,'userData'),'--crash-dumps-dir='+path.join(root,'crashDumps'),'--log-file='+path.join(root,'logs/chromium.log'),'--no-first-run','--disable-breakpad'],{cwd:runtime,env,windowsHide:true,stdio:['ignore',stdout,stderr]});
  report.process_started=Boolean(child.pid);report.pid=child.pid??null;
  const lifecycle=await superviseOriginalReadonlyChild(child,()=>{
   while(descriptors.length)fs.closeSync(descriptors.pop()!);
   if(!child.pid)throw Error('Original process spawn did not provide PID');
   const samples=census(exe,root,path.join(root,'temp'),child.pid),identity=samples.find(v=>v.pid===child.pid);
   if(!identity)throw Error('New process PID/create time unavailable');report.process_identity=identity;
   write('launch.json',{...identity,run_id:request.run_id,started_at:new Date().toISOString(),exe,request_sha256:options.requestSha256});
  });report.lifecycle=lifecycle;
  const remaining=census(exe,root,path.join(root,'temp'),child.pid);report.remaining_processes=remaining;
  if(lifecycle.state!=='exited'||!report.process_identity)throw Error('Original child lifecycle unknown; no replay');
  const host=parseUniqueJson(readBounded(path.join(root,'probe-result.json'),4*1048576).toString('utf8'));
  const editor=parseUniqueJson(readBounded(path.join(root,'editor-observation.json'),1048576).toString('utf8'));
  if(host?.status!=='probe-operations-returned'||host?.error||editor?.original_source_error||editor?.error){
   const reason=editor?.original_source_error??editor?.error?.message??host?.error?.message??'host/original renderer did not complete';
   throw Error(`Original host/editor failed: ${String(reason).slice(0,512)}`);
  }
  const after=await inventory(source);for(const name of after.keys())canonicalOriginalD(path.join(source,...name.split('/')),'file');report.after=await validateOriginalReadonlySnapshot(request,after);
  const sorted=(rows:any)=>Array.isArray(rows)?[...rows].sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0):null;
  if(JSON.stringify(before.inventory)!==JSON.stringify(sorted(host?.project_files?.before))||JSON.stringify(before.inventory)!==JSON.stringify(sorted(host?.project_files?.after))||
    host?.engine_sha256!==ENGINE_SHA256||host?.original_source_request?.sha256!==options.requestSha256||JSON.stringify(host?.original_source_request?.request)!==JSON.stringify(request)||
    JSON.stringify(host?.host_observation?.editor)!==JSON.stringify(editor)||hash(readBounded(requestPath,262144))!==options.requestSha256||hash(readBounded(path.join(root,'request.json'),262144))!==options.requestSha256)throw Error('Host/external original inventory or request mismatch');
  const stages=originalReadonlyStages(request),artifacts=editor?.original_source?.artifacts;if(!Array.isArray(artifacts)||artifacts.length!==stages.length||editor.original_source.contract!==`original-source-readonly-v${request.schema_version}`)throw Error('Original artifact metadata missing');
  let capturedEnet:unknown;
  for(let i=0;i<stages.length;i++){
   const stage=stages[i],name=['source-page.esch2','source.enet','project.epro2','dependencies.json'][i]!,item=artifacts[i],raw=readBounded(path.join(root,name),(i===0?8:4)*1048576);
   if(item?.stage!==stage||item?.path!==name||item?.bytes!==raw.length||item?.sha256!==hash(raw))throw Error('Original artifact external readback mismatch');
   const context=item.before;if(context?.project_uuid!==request.project_uuid||context?.page_uuid!==request.page_uuid||context?.document_type!==1||typeof context?.tab_id!=='string'||!context.tab_id||JSON.stringify(context)!==JSON.stringify(item.after)||
     i>0&&JSON.stringify(context)!==JSON.stringify(artifacts[0].before))throw Error('Original external artifact context mismatch');
   if(i<2){const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(raw);if(!Buffer.from(text).equals(raw))throw Error('Original external text UTF-8 mismatch');
    if(i===1){const net=parseUniqueJson(text);if(!net||net.projectId!==request.project_uuid||!net.components||typeof net.components!=='object'||Array.isArray(net.components))throw Error('Original external ENET identity mismatch');capturedEnet=net;}}
   if(stage==='dependencies'){
    const dep=validateOriginalDependencyObservation(parseUniqueJson(new TextDecoder('utf-8',{fatal:true}).decode(raw)),request);
    verifyDependencyEnet(dep,capturedEnet);
    report.dependency_inventories=dep.inventories.map((value:any,index:number)=>{
     const c=dep.components[index],expected=request.components![index]!;if(JSON.stringify(c.selected)!==JSON.stringify(expected)||value.request?.deviceUuid!==(c.library_resolution?.device_uuid??expected.device_uuid)||value.request?.libraryUuid!==(c.library_resolution?.resolved_library_uuid??c.canvas?.component?.libraryUuid))throw Error('External dependency request mismatch');
     return validateLibraryObservation(value,value.request);
    });
   }
  }
  Object.assign(report,evaluateOriginalReadonlyLifecycle(host,editor,lifecycle.exit,remaining,child.pid!));report.artifacts=artifacts;
 }catch(error){report.state='unknown';report.error=error instanceof Error?error.message:String(error);}
 finally{
  for(const fd of descriptors)try{fs.closeSync(fd);}catch{/* preserve primary failure */}
  try{report.final_snapshot=await validateOriginalReadonlySnapshot(request,await inventory(source));}catch(error){report.state='unknown';report.final_snapshot_error=String(error);}
  report.finished_at=new Date().toISOString();write('original-source-readonly-result.json',report);
 }
 return report;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 Promise.resolve().then(()=>runOriginalReadonlyCli(parseOriginalReadonlyCliArgs(process.argv.slice(2)))).then(result=>{
  console.log(JSON.stringify({state:result.state,run_id:result.request.run_id,pid:result.pid??null,error:result.error??null}));process.exitCode=result.state==='original-source-readback-candidate'?0:1;
 }).catch(error=>{console.error(error instanceof Error?error.message:String(error));process.exitCode=1;});
}
