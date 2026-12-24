/** Browser-only official extension entry. No Node, daemon, or source execution. */
interface FileItem {name:string;isDirectory:boolean;fullPath:string;relativePath?:string;subFiles?:FileItem[]}
interface IntakeApi {
  sys_Environment:{isClient():boolean;isOfflineMode():boolean};
  sys_FileSystem:{
    getProjectsPaths():Promise<string[]>;
    openReadFilePathDialog(extensions:string,multiFiles:false):Promise<string|undefined>;
    readFileFromFileSystem(uri:string):Promise<File|undefined>;
    existsPathInFileSystem(uri:string):Promise<boolean>;
    listFilesOfFileSystem(folderPath:string,recursive?:boolean):Promise<FileItem[]>;
    saveFileToFileSystem(uri:string,file:File|Blob,fileName?:string):Promise<boolean>;
  };
  sys_FileManager:{importProjectByProjectFile(file:File,fileType:'EasyEDA Pro',props:undefined,
    saveTo:{operation:'Offline Client Local Path';folderPath:string;fileFormat:'eprj3'}):Promise<unknown>};
  sys_Dialog:{showInformationMessage(content:string,title?:string,buttonTitle?:string):void};
  sys_Timer?:{setIntervalTimer(id:string,interval:number,callback:()=>void):boolean;clearIntervalTimer(id:string):boolean};
}
declare const eda:IntakeApi;
/** Build-local adapter backed by the pinned, licensed js-sha256 browser implementation. */
declare function sourceIntakeSha256(bytes:Uint8Array):string;
/** Fixed build-local browser module; never loaded from request data. */
declare const sourceReadbackModule:typeof import('./source-readback');
interface IntakeRequest {schema_version:1;kind:'eda-source-intake-request';operation:'offline-source-intake';run_id:string;run_root:string;archive_sha256:string;archive_bytes:number}
const REQUEST_KEYS=['schema_version','kind','operation','run_id','run_root','archive_sha256','archive_bytes'];
const TIMER_ID='eda-source-intake-single-slot-v1',VERSION='0.4.0';
const SLOT_SUFFIX='\\.ai-intake-v2';
let workerRoot:string|undefined;
const uuid=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}(?![\s\S])/u.test(value);
const sha256=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{64}(?![\s\S])/u.test(value);
interface BackgroundJob {schema_version:1;kind:'eda-source-intake-job-v2';job_id:string;request_path:string;exact_request_sha256:string}
let active=false;
let outcomeUnknown=false;
let readbackGeneration=0;
let workerTimedOut=false;
const object=(value:unknown):value is Record<string,unknown>=>value!==null&&typeof value==='object'&&!Array.isArray(value);
function fail(message:string):never {throw Error(message);}
const sameBytes=(left:Uint8Array,right:Uint8Array)=>left.length===right.length&&left.every((byte,index)=>byte===right[index]);
const safeText=(value:unknown,maximum:number,allowEmpty=false):value is string=>typeof value==='string'&&value.length<=maximum&&
  !/[\x00-\x1f\x7f]/u.test(value)&&(allowEmpty||value.trim().length>0);

export function lexicalDPath(value:unknown):string {
  if(typeof value!=='string'||!/^D:\\/u.test(value)||value.length<=3||value.length>250)fail('仅允许规范词法 D 盘路径');
  const pieces=value.slice(3).split('\\');
  if(pieces.some(part=>!part||part==='.'||part==='..'||/[<>:"/\\|?*\x00-\x1f\x7f]/u.test(part)||/[. ]$/u.test(part)||/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/iu.test(part)))
    fail('路径含不支持的分段');
  return value;
}
/** Only an existing project root reported by the public host API may select this fixed suffix. */
export function resolveBackgroundRoot(projectRoots:unknown):string {
  if(!Array.isArray(projectRoots))fail('官方项目目录查询未返回数组');
  for(const root of projectRoots){
    try{lexicalDPath(root);}catch{continue;}
    const slot=root+SLOT_SUFFIX;
    // A too-long first eligible root stops; never silently switch to another project.
    lexicalDPath(slot+'\\jobs\\00000000-0000-4000-8000-000000000000\\receipts\\intake-00000000-0000-4000-8000-000000000000.intent.json');
    return slot;
  }
  return fail('没有路径长度受支持的官方 D 盘项目目录');
}
async function backgroundRoot(guard?:()=>void):Promise<string>{
  if(workerRoot===undefined){
    if(typeof eda.sys_FileSystem.getProjectsPaths!=='function')fail('unsupported: 官方项目目录接口 getProjectsPaths 缺失');
    const root=resolveBackgroundRoot(await eda.sys_FileSystem.getProjectsPaths());
    guard?.();workerRoot=root;
  }
  return workerRoot;
}
/** Strict flat JSON; decoded duplicate keys and nested input are rejected. */
function parseFlat(text:string):Record<string,unknown> {
  if(typeof text!=='string'||new TextEncoder().encode(text).length>8192||text.charCodeAt(0)===0xfeff)fail('请求超限或包含 BOM');
  let index=0;
  const whitespace=()=>{while(/[ \t\r\n]/u.test(text[index]??'x'))index++;};
  const string=():string=>{
    if(text[index]!=='"')fail('JSON 字符串无效');const start=index++;
    while(index<text.length){const ch=text[index++];if(ch==='\\'){index++;continue;}if(ch==='"'){
      const result:unknown=JSON.parse(text.slice(start,index));if(typeof result!=='string')fail('JSON 字符串无效');return result;
    }}return fail('JSON 字符串未结束');
  };
  const fields:Record<string,unknown>=Object.create(null),seen=new Set<string>();
  whitespace();if(text[index++]!=='{')fail('请求必须是对象');whitespace();
  if(text[index]==='}')fail('请求为空');
  for(;;){
    whitespace();const key=string();if(seen.has(key))fail('请求包含重复字段');seen.add(key);
    whitespace();if(text[index++]!==':')fail('JSON 冒号缺失');whitespace();
    if(text[index]==='"')fields[key]=string();
    else{const match=/^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/u.exec(text.slice(index));
      if(!match)fail('请求仅允许字符串和数字');fields[key]=JSON.parse(match[0]);index+=match[0].length;}
    whitespace();const separator=text[index++];if(separator==='}')break;if(separator!==',')fail('JSON 分隔符无效');
  }
  whitespace();if(index!==text.length)fail('JSON 尾随内容');
  return fields;
}
export function parseIntakeRequest(text:string):Readonly<IntakeRequest> {
  const fields=parseFlat(text),seen=new Set(Object.keys(fields));
  if(seen.size!==REQUEST_KEYS.length||REQUEST_KEYS.some(key=>!seen.has(key))||[...seen].some(key=>!REQUEST_KEYS.includes(key))||
    fields.schema_version!==1||fields.kind!=='eda-source-intake-request'||fields.operation!=='offline-source-intake'||
    typeof fields.run_id!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}(?![\s\S])/u.test(fields.run_id)||
    typeof fields.archive_sha256!=='string'||!/^[a-f0-9]{64}(?![\s\S])/u.test(fields.archive_sha256)||
    !Number.isSafeInteger(fields.archive_bytes)||(fields.archive_bytes as number)<22||(fields.archive_bytes as number)>1048576)fail('请求不符合固定白名单合同');
  const root=lexicalDPath(fields.run_root);
  lexicalDPath(root+'\\receipts\\intake-'+fields.run_id+'.intent.json');
  return Object.freeze({...fields,run_root:root}) as unknown as Readonly<IntakeRequest>;
}
export function parseBackgroundJob(text:string,slotRoot:string):Readonly<BackgroundJob> {
  lexicalDPath(slotRoot);
  const fields=parseFlat(text),keys=['schema_version','kind','job_id','request_path','exact_request_sha256'];
  if(Object.keys(fields).length!==keys.length||keys.some(key=>!Object.hasOwn(fields,key))||fields.schema_version!==1||
    fields.kind!=='eda-source-intake-job-v2'||!uuid(fields.job_id)||!sha256(fields.exact_request_sha256))fail('后台任务不符合 v2 单槽合同');
  if(lexicalDPath(fields.request_path)!==slotRoot+'\\jobs\\'+fields.job_id+'\\intake-request.json')fail('后台请求必须位于固定 job 目录');
  return Object.freeze({...fields}) as unknown as Readonly<BackgroundJob>;
}
async function fileBytes(file:File|undefined,maximum:number,label='文件'):Promise<Uint8Array<ArrayBuffer>>{
  if(!file)fail(label+'：官方接口未返回文件（可能未获目录访问、文件不存在或宿主读取失败）');
  if(!Number.isSafeInteger(file.size)||typeof file.arrayBuffer!=='function')fail(label+'：官方文件返回形状无效');
  if(file.size<1||file.size>maximum)fail(label+'：文件为空或超过 '+maximum+' 字节上限');
  const bytes=new Uint8Array(await file.arrayBuffer());if(bytes.length!==file.size)fail('文件读取长度变化');return bytes;
}
async function digest(bytes:Uint8Array):Promise<string>{
  if(typeof sourceIntakeSha256!=='function')fail('unsupported: 固定 SHA-256 浏览器适配器不可用');
  const result=sourceIntakeSha256(bytes);
  if(!sha256(result))fail('固定 SHA-256 适配器输出无效');
  return result;
}
function decode(bytes:Uint8Array):string {return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}
/** The listing is an observed API result, not an OS canonical/reparse proof. */
export function checkedListing(value:unknown,root:string):FileItem[]{
  if(!Array.isArray(value))fail('文件清单没有返回数组');
  const rows:FileItem[]=[],seen=new Set<string>();
  const visit=(items:unknown[],depth:number)=>{
    if(depth>16)fail('目录层级超限');
    for(const item of items){
      if(!object(item)||typeof item.name!=='string'||typeof item.isDirectory!=='boolean')fail('文件清单行不完整');
      const full=lexicalDPath(item.fullPath);
      if(!full.toLowerCase().startsWith(root.toLowerCase()+'\\')||seen.has(full.toLowerCase())||full.split('\\').at(-1)!==item.name||rows.length>=512)
        fail('文件清单路径越界或重复');
      seen.add(full.toLowerCase());rows.push(item as unknown as FileItem);
      if(item.subFiles!==undefined){if(!item.isDirectory||!Array.isArray(item.subFiles))fail('目录子项无效');visit(item.subFiles,depth+1);}
    }
  };visit(value,0);return rows;
}

type CoreOptions={background?:boolean;requestPath?:string;expectedRequestSha256?:string;expectedRunId?:string;guard?:()=>void;workerOwned?:boolean};
/** Shared single-flight core; background has no dialogs and cannot select an arbitrary D: path. */
async function runIntake(options:CoreOptions={}):Promise<unknown>{
  if(active||outcomeUnknown||(workerBusy&&!options.workerOwned))return {state:'blocked',reason:outcomeUnknown?'上次结果未知，需人工确认':'已有摄取动作正在进行',engineering_verified:false};
  active=true;
  let request:Readonly<IntakeRequest>|undefined,intentAttempted=false,receiptWriteAttempted=false;
  const receipt:Record<string,unknown>={schema_version:1,kind:'eda-source-intake-receipt',extension_version:VERSION,state:'blocked',
    engineering_verified:false,revision_authority:'unknown',canonical_path_verification:'unsupported',atomic_exclusive_create:false,
    overwrite_protection:'existence-precheck-only',path_scope:'lexical-D-only',steps:[]};
  let deadline=Number.POSITIVE_INFINITY;
  const bounded=async<T>(label:string,operation:()=>Promise<T>,limit?:number):Promise<T>=>{
    options.guard?.();
    const remaining=Math.min(limit??Number.POSITIVE_INFINITY,Math.ceil(deadline-performance.now()));
    if(remaining<=0){outcomeUnknown=true;if(options.workerOwned)workerTimedOut=true;fail(label+'超时，结果未知，禁止自动重试');}
    let timer:ReturnType<typeof setTimeout>|undefined;
    try{const result=await Promise.race([Promise.resolve().then(operation),new Promise<never>((_resolve,reject)=>{
      timer=setTimeout(()=>{outcomeUnknown=true;if(options.workerOwned)workerTimedOut=true;reject(Error(label+'超时，结果未知，禁止自动重试'));},remaining);
    })]);options.guard?.();return result;}finally{if(timer!==undefined)clearTimeout(timer);}
  };
  const info=(message:string)=>{if(options.background)return;try{eda.sys_Dialog.showInformationMessage(message,'AI 来源摄取（候选）','知道了');}catch{/* preserve data result */}};
  const persistFresh=async(target:string,value:unknown)=>{
    if(await bounded('文件存在性检查',()=>eda.sys_FileSystem.existsPathInFileSystem(target),10000))fail('证据文件已存在，不覆盖');
    const bytes=new TextEncoder().encode(JSON.stringify(value,null,2)+'\n');
    const accepted=await bounded('官方证据写入',()=>eda.sys_FileSystem.saveFileToFileSystem(target,new Blob([bytes],{type:'application/json'})),10000);
    if(accepted!==true)fail('官方证据写入未返回 true');
    const readback=await bounded('证据读回',()=>eda.sys_FileSystem.readFileFromFileSystem(target),10000);
    if(!sameBytes(await bounded('证据字节读取',()=>fileBytes(readback,32768)),bytes))fail('证据写后读回不一致');
  };
  try{
    if(eda?.sys_Environment?.isClient?.()!==true||eda.sys_Environment.isOfflineMode?.()!==true)fail('unsupported: 仅允许官方离线客户端');
    for(const name of ['readFileFromFileSystem','existsPathInFileSystem','listFilesOfFileSystem','saveFileToFileSystem'] as const)
      if(typeof eda.sys_FileSystem?.[name]!=='function')fail('unsupported: 官方文件接口缺失 '+name);
    if(!options.background&&typeof eda.sys_FileSystem.openReadFilePathDialog!=='function')fail('unsupported: 官方文件接口缺失 openReadFilePathDialog');
    if(typeof eda.sys_FileManager?.importProjectByProjectFile!=='function')fail('unsupported: 官方离线导入接口缺失');
    const slotRoot=options.background?await bounded('官方项目目录查询',()=>backgroundRoot(options.guard),10000):undefined;
    // Immediate dialog preserves the originating user gesture. Cancellation performs no write.
    if(options.background&&(!uuid(options.expectedRunId)||!sha256(options.expectedRequestSha256)||
      options.requestPath!==slotRoot+'\\jobs\\'+options.expectedRunId+'\\intake-request.json'))fail('后台请求身份或单槽路径无效');
    const selected=options.background?options.requestPath:await eda.sys_FileSystem.openReadFilePathDialog('.json',false);
    if(selected===undefined)return {state:'cancelled',engineering_verified:false};
    const requestPath=lexicalDPath(selected);deadline=performance.now()+120000;
    if(requestPath.split('\\').at(-1)!=='intake-request.json')fail('请选择 intake-request.json；build-receipt.json 是构建回执，不能用于摄取');
    receipt.request_path=requestPath;
    const requestBytes=await bounded('请求读取',async()=>fileBytes(await eda.sys_FileSystem.readFileFromFileSystem(requestPath),8192,'请求读取'));
    const requestSha=await bounded('请求摘要',()=>digest(requestBytes));
    if(options.background&&requestSha!==options.expectedRequestSha256)fail('后台请求原始字节摘要不符');
    request=parseIntakeRequest(decode(requestBytes));
    if(options.background&&(request.run_id!==options.expectedRunId||request.run_root!==slotRoot+'\\jobs\\'+options.expectedRunId))
      fail('后台请求 run_id 或 run_root 不匹配单槽任务');
    if(requestPath!==request.run_root+'\\intake-request.json')fail('请求必须位于其独立运行根');
    const root=request.run_root,input=root+'\\input\\source.epro2',output=root+'\\import-output',receipts=root+'\\receipts';
    const intentPath=receipts+'\\intake-'+request.run_id+'.intent.json',receiptPath=receipts+'\\intake-'+request.run_id+'.json';
    Object.assign(receipt,{run_id:request.run_id,run_root:root,request_sha256:requestSha,archive_sha256:request.archive_sha256,
      archive_bytes:request.archive_bytes,source_path:input,output_path:output,intent_path:intentPath,receipt_path:receiptPath});
    for(const directory of [root,root+'\\input',output,receipts])if(await bounded('目录存在性检查',()=>eda.sys_FileSystem.existsPathInFileSystem(directory))!==true)fail('运行目录必须由操作者预先准备');
    const entries=checkedListing(await bounded('证据目录检查',()=>eda.sys_FileSystem.listFilesOfFileSystem(receipts,true)),receipts);
    if(entries.length||await bounded('intent 检查',()=>eda.sys_FileSystem.existsPathInFileSystem(intentPath)))fail('已有 intent 或回执，禁止复用或自动重试');
    const empty=async()=>{if(checkedListing(await bounded('空目标检查',()=>eda.sys_FileSystem.listFilesOfFileSystem(output,true)),output).length)fail('目标目录不是空目录');};
    const source=async()=>{
      const file=await bounded('来源读取',()=>eda.sys_FileSystem.readFileFromFileSystem(input)),bytes=await bounded('来源字节读取',()=>fileBytes(file,1048576,'来源读取'));
      // File.name is host metadata and may be the complete Windows path. Only the
      // fixed read path and measured bytes establish this source's identity.
      const name:unknown=file!.name,observation={api_file_name:typeof name==='string'?name.slice(0,1024):null,
        api_file_name_truncated:typeof name==='string'&&name.length>1024,actual_bytes:bytes.length,actual_sha256:null as string|null};
      receipt.source_observations=[...((receipt.source_observations as unknown[]|undefined)??[]),observation].slice(-3);
      if(bytes.length!==request!.archive_bytes)fail('来源实际字节长度与请求不符');
      observation.actual_sha256=await bounded('来源摘要',()=>digest(bytes));
      if(observation.actual_sha256!==request!.archive_sha256)fail('来源实际摘要与请求不符');
      return {bytes};
    };
    await empty();const first=await source();
    const intent={schema_version:1,kind:'eda-source-intake-intent',run_id:request.run_id,request_sha256:receipt.request_sha256,
      archive_sha256:request.archive_sha256,archive_bytes:request.archive_bytes,output_path:output,state:'import-may-run-outcome-unknown',
      engineering_verified:false,created_at:new Date().toISOString(),atomic_exclusive_create:false};
    intentAttempted=true;await persistFresh(intentPath,intent);
    const second=await source();if(!sameBytes(first.bytes,second.bytes))fail('两次来源字节不同');await empty();
    (receipt.steps as unknown[]).push('intent-written-and-readback-matched','source-rechecked','empty-output-rechecked');
    receipt.state='unknown';receipt.import_attempted=true;
    const importFile=new File([second.bytes],'source.epro2',{type:'application/octet-stream'});
    const imported=await bounded('官方离线来源导入',()=>eda.sys_FileManager.importProjectByProjectFile(importFile,'EasyEDA Pro',undefined,
      {operation:'Offline Client Local Path',folderPath:output,fileFormat:'eprj3'}));
    receipt.api_result=imported??null;
    // Versioned offline-only contract: public types 0.3.101.420b48f4, lines 49321-49324.
    if(!object(imported)||imported.itemType!=='Project'||typeof imported.uuid!=='string'||!/^[a-f0-9]{64}(?![\s\S])/u.test(imported.uuid)||
      !safeText(imported.friendlyName,255)||!safeText(imported.teamUuid,1024,true)||imported.folderUuid!==undefined)
      fail('官方导入返回不完整或不是预期离线工程回执');
    const files=checkedListing(await bounded('输出清单读取',()=>eda.sys_FileSystem.listFilesOfFileSystem(output,true)),output);
    receipt.output_inventory=files;
    if(files.filter(item=>!item.isDirectory&&item.name.toLowerCase().endsWith('.eprj3')).length!==1||files.filter(item=>!item.isDirectory).length<2)
      fail('输出缺唯一 EPRJ3 或兄弟来源文件，尚不能认定完整摄取');
    await source();
    receipt.state='api-returned-files-observed-candidate';receipt.source_unchanged_by_readback=true;
    (receipt.steps as unknown[]).push('official-api-returned','output-file-list-observed','source-readback-matched');
    receiptWriteAttempted=true;await persistFresh(receiptPath,receipt);
    info('来源导入 API 已返回，文件清单已观察；仍为候选，未验证工程正确性。回执已在指定 D 盘路径读回。');
    return {receipt,receipt_saved:true,receipt_path:receiptPath};
  }catch(error){
    receipt.state=outcomeUnknown||intentAttempted||receipt.import_attempted===true?'unknown':'blocked';
    receipt.error=(error instanceof Error?error.message:String(error)).slice(0,1024);
    let saved=false;
    if(request&&intentAttempted&&!receiptWriteAttempted&&!outcomeUnknown){
      receiptWriteAttempted=true;
      try{await persistFresh(request.run_root+'\\receipts\\intake-'+request.run_id+'.json',receipt);saved=true;}catch{/* retain intent; no write or import replay */}
    }
    receipt.intent_write_attempted=intentAttempted;
    receipt.import_attempted=receipt.import_attempted===true;
    info(String(receipt.error)+'\n'+(receipt.state==='unknown'?'操作结果可能未知，保留现场，禁止自动重试。':
      '尚未尝试写入 intent 或调用导入；没有确认产生导入操作。'));
    return {receipt,receipt_saved:saved};
  }finally{if(!outcomeUnknown)active=false;}
}

/** Manual compatibility entry: a single explicit menu action. */
export function intakeSource():Promise<unknown>{return runIntake();}
export function intakeSourceAtPath(requestPath:string,expectedRequestSha256:string,expectedRunId:string):Promise<unknown>{
  return runIntake({background:true,requestPath,expectedRequestSha256,expectedRunId});
}

const readbackHelpers=(generation=readbackGeneration)=>({lexicalDPath,parseFlat,digest,fileBytes,checkedListing,
  guard:()=>{if(generation!==readbackGeneration){outcomeUnknown=true;fail('扩展已停用，回读结果未知，禁止迟到动作');}
    if(outcomeUnknown)fail('已有未知结果，禁止继续回读动作');}});
export function parseSourceReadbackRequest(text:string,slotRoot:string){
  return sourceReadbackModule.parseSourceReadbackRequest(text,slotRoot,readbackHelpers());
}
/** Fixed source-only action; the caller must activate the exact source page first. */
export async function readbackSource():Promise<unknown>{
  if(active||workerBusy||outcomeUnknown)return {state:'blocked',reason:'已有动作或未知结果，禁止并发回读',engineering_verified:false};
  active=true;
  const helpers=readbackHelpers();
  try{
    const root=await workerBounded(backgroundRoot);
    helpers.guard();
    const result=await sourceReadbackModule.runSourceReadback(eda as unknown as import('./source-readback').SourceReadbackApi,root,helpers);
    if(result.outcome_unknown)outcomeUnknown=true;
    if(outcomeUnknown)return result;
    try{eda.sys_Dialog.showInformationMessage('来源回读状态：'+String(result.state)+'。'+
      (result.receipt_saved?'回执已写入并读回。':'回执未确认保存，请保留现场。')+' 仍为候选，不是工程验证。','AI 来源回读（候选）','知道了');}catch{/* preserve returned evidence */}
    return result;
  }catch(error){return {state:outcomeUnknown?'unknown':'blocked',error:(error instanceof Error?error.message:String(error)).slice(0,1024),engineering_verified:false};}
  finally{if(!outcomeUnknown)active=false;}
}

let workerStarted=false,workerBusy=false,workerObserved=false,workerGeneration=0,workerStatus='';
let pinnedJobSha:string|undefined;
let workerSession='',workerStartedAt='';
let workerStatusFailed=false;
let readyWrittenAt=Number.NEGATIVE_INFINITY;
function stopWorker(){
  workerStarted=false;workerGeneration++;
  try{eda.sys_Timer?.clearIntervalTimer(TIMER_ID);}catch{/* stopped flag still prevents dispatch */}
}
async function workerBounded<T>(operation:()=>Promise<T>):Promise<T>{
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{return await Promise.race([Promise.resolve().then(operation),new Promise<never>((_,reject)=>{
    timer=setTimeout(()=>{outcomeUnknown=true;workerTimedOut=true;reject(Error('后台文件操作超时，结果未知'));},10000);
  })]);}finally{if(timer!==undefined)clearTimeout(timer);}
}
async function writeWorkerJson(target:string,value:unknown,fresh:boolean,maximum:number){
  const bytes=new TextEncoder().encode(JSON.stringify(value)+'\n');if(bytes.length>maximum)fail('后台输出超限');
  if(fresh&&await workerBounded(()=>eda.sys_FileSystem.existsPathInFileSystem(target)))fail('后台结果已存在，不覆盖');
  if(await workerBounded(()=>eda.sys_FileSystem.saveFileToFileSystem(target,new Blob([bytes],{type:'application/json'})))!==true)
    fail('后台结果写入未返回 true');
  const observed=await workerBounded(async()=>fileBytes(await eda.sys_FileSystem.readFileFromFileSystem(target),maximum));
  if(!sameBytes(observed,bytes))fail('后台结果写后读回不一致');
}
async function status(state:string,details:Record<string,unknown>={}){
  if(workerStatus===state&&(state!=='ready'||performance.now()-readyWrittenAt<30000))return;
  try{await writeWorkerJson(workerRoot+'\\worker-status.json',{schema_version:1,kind:'eda-source-intake-worker-status',extension_version:VERSION,state,slot_root:workerRoot,
    worker_session_id:workerSession,started_at:workerStartedAt,observed_at:new Date().toISOString(),
    producer_authentication:false,exclusive_claim:'unsupported',engineering_verified:false,authority:'non-authoritative-control-status',...details},false,4096);}
  catch(error){workerStatusFailed=true;throw error;}
  workerStatus=state;
  if(state==='ready')readyWrittenAt=performance.now();
}
async function workerTick(){
  if(workerBusy||!workerStarted||workerObserved||active||outcomeUnknown)return;
  workerBusy=true;workerTimedOut=false;workerStatusFailed=false;const generation=workerGeneration;
  let parsedJobId:string|null=null,mayHaveSideEffects=false,resultAttempted=false;
  const guard=()=>{if(!workerStarted||generation!==workerGeneration)fail('后台工作器已停止；不得继续派发');};
  try{
    if(eda.sys_Environment.isClient()!==true||eda.sys_Environment.isOfflineMode()!==true)fail('后台仅允许官方离线客户端');
    const root=await workerBounded(()=>backgroundRoot(guard));guard();
    const JOB_PATH=root+'\\job.json',RESULT_PATH=root+'\\result.json';
    if(await workerBounded(()=>eda.sys_FileSystem.existsPathInFileSystem(RESULT_PATH))){workerObserved=true;stopWorker();return;}
    guard();
    if(await workerBounded(()=>eda.sys_FileSystem.existsPathInFileSystem(JOB_PATH))!==true){
      guard();if(await workerBounded(()=>eda.sys_FileSystem.existsPathInFileSystem(root))){guard();await status('ready');}return;
    }
    workerObserved=true; // A seen slot, including malformed input, is never automatically consumed twice.
    const raw=await workerBounded(async()=>fileBytes(await eda.sys_FileSystem.readFileFromFileSystem(JOB_PATH),8192));
    pinnedJobSha=await workerBounded(()=>digest(raw));guard();
    const job=parseBackgroundJob(decode(raw),root);
    parsedJobId=job.job_id;
    await status('busy');guard();
    const current=await workerBounded(async()=>fileBytes(await eda.sys_FileSystem.readFileFromFileSystem(JOB_PATH),8192));
    if(!sameBytes(raw,current))fail('后台 job 在观察后变化，禁止派发');guard();
    const core=await runIntake({background:true,requestPath:job.request_path,expectedRequestSha256:job.exact_request_sha256,
      expectedRunId:job.job_id,guard,workerOwned:true});
    mayHaveSideEffects=object(core)&&object(core.receipt)&&(core.receipt.import_attempted===true||core.receipt.state==='unknown');
    guard();
    // A timeout or interrupted operation may still be running. Do not write a success-shaped result.
    if(outcomeUnknown)fail('摄取结果未知，后台停止且不重试');
    const unknown=object(core)&&object(core.receipt)&&core.receipt.state==='unknown';
    if(unknown)outcomeUnknown=true;
    resultAttempted=true;await writeWorkerJson(RESULT_PATH,{schema_version:1,kind:'eda-source-intake-job-result',job_id:job.job_id,
      job_sha256:pinnedJobSha,exact_request_sha256:job.exact_request_sha256,worker_session_id:workerSession,
      extension_version:VERSION,slot_root:root,core_result:core,engineering_verified:false},true,262144);
    guard();await status(unknown?'unknown':'result-saved');stopWorker();
  }catch(error){
    if(generation!==workerGeneration)return; // A stopped generation cannot diagnose or stop a later session.
    if(mayHaveSideEffects||resultAttempted)outcomeUnknown=true;
    stopWorker();
    // At most one diagnostic status attempt; a failed/late status operation is never replayed.
    if(workerRoot!==undefined&&!workerTimedOut&&!workerStatusFailed){
      try{await status('failed-or-unknown',{error:(error instanceof Error?error.message:String(error)).slice(0,1024),
        job_sha256:pinnedJobSha??null,job_id:parsedJobId,outcome_unknown:outcomeUnknown});}catch{/* retain raw job and intent; no recursion */}
    }
  }
  finally{workerBusy=false;}
}
export function startBackgroundWorker():void{
  if(workerStarted||workerBusy||workerObserved||outcomeUnknown)return;
  if(typeof eda==='undefined'||typeof eda.sys_Timer?.setIntervalTimer!=='function'||typeof eda.sys_Timer.clearIntervalTimer!=='function')return;
  if(typeof crypto==='undefined'||typeof crypto.randomUUID!=='function')return;
  workerSession=crypto.randomUUID();workerStartedAt=new Date().toISOString();workerStatus='';readyWrittenAt=Number.NEGATIVE_INFINITY;
  workerStarted=true;workerGeneration++;
  try{if(eda.sys_Timer.setIntervalTimer(TIMER_ID,1000,()=>{void workerTick();})!==true)stopWorker();}
  catch{stopWorker();}
}
export function activate():void{startBackgroundWorker();}
export function deactivate():void{readbackGeneration++;stopWorker();}
if(typeof eda!=='undefined'&&eda.sys_Timer)startBackgroundWorker();
