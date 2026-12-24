/** Fixed, browser-only source readback. API observations are candidate evidence. */
export interface SourceReadbackRequest {
  schema_version:1;kind:'eda-source-readback-request';operation:'capture'|'save-close';
  run_id:string;readback_id:string;project_path:string;project_uuid:string;page_uuid:string;manifest_sha256:string;
}
export interface SourceReadbackFileItem {name:string;isDirectory:boolean;fullPath:string;subFiles?:SourceReadbackFileItem[]}
export interface SourceReadbackHelpers {
  lexicalDPath(value:unknown):string;
  parseFlat(text:string):Record<string,unknown>;
  digest(bytes:Uint8Array):Promise<string>;
  fileBytes(file:File|undefined,maximum:number,label?:string):Promise<Uint8Array<ArrayBuffer>>;
  checkedListing(value:unknown,root:string):SourceReadbackFileItem[];
  guard?():void;
}
export interface SourceReadbackApi {
  sys_Environment:{isClient():boolean;isOfflineMode():boolean};
  sys_FileSystem:{readFileFromFileSystem(path:string):Promise<File|undefined>;existsPathInFileSystem(path:string):Promise<boolean>;
    listFilesOfFileSystem(path:string,recursive?:boolean):Promise<unknown>;saveFileToFileSystem(path:string,file:Blob):Promise<boolean>};
  dmt_Project:{getCurrentProjectInfo():Promise<unknown>};
  dmt_EditorControl?:{closeDocument?(tab:string):Promise<unknown>;getSplitScreenTree?():Promise<unknown>};
  dmt_SelectControl:{getCurrentDocumentInfo():Promise<unknown>};
  sch_Document:{waitForAllDocsConsistent(options:{timeoutMs:number}):Promise<unknown>;save?():Promise<unknown>};
  sch_SourceDocument?:{waitForPersistReady(options:{projectId:string;timeoutMs:number}):Promise<unknown>;getPersistState(options:{projectId:string}):Promise<unknown>};
  sch_Netlist:{getNetlist(format:'JLCEDA'):Promise<unknown>};
  sys_FileManager:{getDocumentSource():Promise<unknown>;getProjectFileByProjectUuid(uuid:string,name:string,unused:undefined,format:'epro2'):Promise<File|undefined>};
}
const rbObject=(value:unknown):value is Record<string,unknown>=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const rbUuid=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}(?![\s\S])/u.test(value);
const rbSha=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{64}(?![\s\S])/u.test(value);
function rbFail(message:string):never {throw Error(message);}
const rbSame=(left:Uint8Array,right:Uint8Array)=>left.length===right.length&&left.every((byte,index)=>byte===right[index]);
const rbDecode=(bytes:Uint8Array)=>new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);

export function parseSourceReadbackRequest(text:string,slotRoot:string,helpers:SourceReadbackHelpers):Readonly<SourceReadbackRequest>{
  helpers.lexicalDPath(slotRoot);
  const value=helpers.parseFlat(text),keys=['schema_version','kind','operation','run_id','readback_id','project_path','project_uuid','page_uuid','manifest_sha256'];
  if(Object.keys(value).length!==keys.length||keys.some(key=>!Object.hasOwn(value,key))||value.schema_version!==1||
    value.kind!=='eda-source-readback-request'||!['capture','save-close'].includes(String(value.operation))||
    !rbUuid(value.run_id)||!rbUuid(value.readback_id)||value.readback_id===value.run_id||!rbSha(value.project_uuid)||!rbSha(value.manifest_sha256)||
    typeof value.page_uuid!=='string'||!/^[a-f0-9]{32}(?![\s\S])/u.test(value.page_uuid))rbFail('回读请求不符合固定九字段合同');
  const project=helpers.lexicalDPath(value.project_path),output=slotRoot+'\\jobs\\'+value.run_id+'\\import-output';
  if(!project.startsWith(output+'\\')||!project.toLowerCase().endsWith('.eprj3'))rbFail('回读工程必须位于原摄取运行的 import-output');
  helpers.lexicalDPath(slotRoot+'\\readbacks\\'+value.readback_id+'\\readback-receipt.json');
  return Object.freeze({...value,project_path:project}) as unknown as Readonly<SourceReadbackRequest>;
}

/** Same decoded-key rejection as the existing scoped ENET export contract. */
function rbUniqueJson(source:string):unknown {
  let index=0;
  const whitespace=()=>{while(index<source.length&&/[ \t\r\n]/u.test(source[index]!))index++;};
  const invalid=():never=>rbFail('回读 JSON 无效或层级超限');
  const string=():string=>{const start=index++;let escaped=false;while(index<source.length){const ch=source[index++]!;
    if(escaped){escaped=false;continue;}if(ch==='\\'){escaped=true;continue;}if(ch==='"')return JSON.parse(source.slice(start,index)) as string;}return invalid();};
  const value=(depth:number):void=>{
    if(depth>256)invalid();whitespace();const ch=source[index];
    if(ch==='{'){index++;whitespace();const keys=new Set<string>();if(source[index]==='}'){index++;return;}
      while(index<source.length){whitespace();if(source[index]!=='"')invalid();const key=string();if(keys.has(key))rbFail('回读 JSON 含重复字段');keys.add(key);
        whitespace();if(source[index++]!==':')invalid();value(depth+1);whitespace();const end=source[index++];if(end==='}')return;if(end!==',')invalid();}invalid();}
    if(ch==='['){index++;whitespace();if(source[index]===']'){index++;return;}while(index<source.length){value(depth+1);whitespace();const end=source[index++];if(end===']')return;if(end!==',')invalid();}invalid();}
    if(ch==='"'){string();return;}const start=index;while(index<source.length&&!/[\s,\]}]/u.test(source[index]!))index++;if(index===start)invalid();
  };
  value(0);whitespace();if(index!==source.length)invalid();return JSON.parse(source);
}

/** 0.3.1 stores flattened rows while retaining each directory's subFiles.
 * Validate both representations before dropping only the redundant nesting. */
function rbIntakeInventory(value:unknown,root:string,helpers:SourceReadbackHelpers):SourceReadbackFileItem[]{
  if(!Array.isArray(value)||value.length>512)rbFail('摄取清单平级行无效或超限');
  const rows=new Map<string,Record<string,unknown>>();
  const canonical=(item:unknown):string=>Array.isArray(item)?'['+item.map(canonical).join(',')+']':rbObject(item)?
    '{'+Object.keys(item).sort().map(key=>JSON.stringify(key)+':'+canonical(item[key])).join(',')+'}':JSON.stringify(item);
  const metadata=(item:Record<string,unknown>)=>Object.fromEntries(Object.entries(item).filter(([key])=>key!=='subFiles'));
  for(const item of value){
    if(!rbObject(item)||typeof item.fullPath!=='string')rbFail('摄取清单平级行身份缺失');
    const key=helpers.lexicalDPath(item.fullPath).toLowerCase();if(rows.has(key))rbFail('摄取清单平级路径重复');rows.set(key,item);
  }
  let visited=0;
  const nesting=(item:Record<string,unknown>,depth:number):void=>{
    if(depth>16||++visited>8192)rbFail('摄取清单嵌套超限');
    if(item.subFiles===undefined)return;
    if(item.isDirectory!==true||!Array.isArray(item.subFiles))rbFail('摄取清单目录子项无效');
    const siblings=new Set<string>();
    for(const child of item.subFiles){
      if(!rbObject(child)||typeof child.fullPath!=='string')rbFail('摄取清单嵌套身份缺失');
      const path=helpers.lexicalDPath(child.fullPath),key=path.toLowerCase(),flat=rows.get(key);
      if(siblings.has(key)||path.slice(0,path.lastIndexOf('\\')).toLowerCase()!==String(item.fullPath).toLowerCase())rbFail('摄取清单子项重复或层级不符');siblings.add(key);
      if(!flat||canonical(metadata(child))!==canonical(metadata(flat)))rbFail('摄取清单嵌套子项缺平级行或元数据矛盾');
      nesting(child,depth+1);
    }
  };
  for(const item of rows.values())nesting(item,0);
  return helpers.checkedListing([...rows.values()].map(metadata),root);
}

/** A complete bounded host tree is needed to claim the captured tab absent. */
function rbTabState(tree:unknown,tabId:string):'present'|'absent'{
  const visited=new Set<object>(),nodes=new Set<string>(),tabs=new Set<string>();let count=0;
  const walk=(value:unknown,depth:number):void=>{
    if(!rbObject(value)||visited.has(value)||depth>32||++count>2048)rbFail('分屏树不完整、循环或超限');visited.add(value);
    if(typeof value.id!=='string'||!value.id||value.id.length>256||nodes.has(value.id))rbFail('分屏树节点身份无效');nodes.add(value.id);
    if(Array.isArray(value.tabs)){
      if(value.children!==undefined||value.tabs.length>2048)rbFail('分屏树覆盖无效');
      for(const tab of value.tabs){if(!rbObject(tab)||typeof tab.tabId!=='string'||!tab.tabId||tab.tabId.length>256||tabs.has(tab.tabId)||tabs.size>=2048)rbFail('分屏树标签身份无效');tabs.add(tab.tabId);}return;
    }
    if(value.tabs!==undefined||!Array.isArray(value.children)||!value.children.length)rbFail('分屏树覆盖不完整');for(const child of value.children)walk(child,depth+1);
  };walk(tree,0);return tabs.has(tabId)?'present':'absent';
}

export async function runSourceReadback(api:SourceReadbackApi,slotRoot:string,helpers:SourceReadbackHelpers){
  const receipt:Record<string,unknown>={schema_version:1,kind:'eda-source-readback-receipt',extension_version:'0.4.2',state:'blocked',engineering_verified:false,
    fresh_process_verified:false,revision_authority:'unknown',raw_source_identity_verification:'unsupported',source_context_binding:'host-samples-before-and-after',canonical_path_verification:'unsupported',atomic_exclusive_create:false,
    overwrite_protection:'existence-precheck-only',path_scope:'lexical-D-only',steps:[],artifacts:[]};
  let request:Readonly<SourceReadbackRequest>|undefined,root:string|undefined,receiptPath:string|undefined;
  let unknown=false,stopped=false,intentAttempted=false,receiptAttempted=false,receiptSaved=false,hostActionAttempted=false;
  const deadline=performance.now()+180000;
  const guard=()=>{helpers.guard?.();if(stopped||unknown)rbFail('回读已停止，禁止迟到动作或自动重试');if(performance.now()>=deadline){unknown=true;stopped=true;rbFail('回读总时限已耗尽，结果未知，禁止自动重试');}};
  const call=async<T>(label:string,operation:()=>Promise<T>,timeoutMs=15000):Promise<T>=>{
    guard();const remaining=Math.min(timeoutMs,15000,Math.ceil(deadline-performance.now()));let timer:ReturnType<typeof setTimeout>|undefined;
    (receipt.steps as unknown[]).push({step:label,state:'started'});
    try{const value=await Promise.race([Promise.resolve().then(()=>{guard();return operation();}),new Promise<never>((_resolve,reject)=>{
      timer=setTimeout(()=>{unknown=true;stopped=true;reject(Error(label+' 超时，结果未知，禁止自动重试'));},remaining);
    })]);guard();(receipt.steps as unknown[]).push({step:label,state:'returned'});return value;}
    catch(error){(receipt.steps as unknown[]).push({step:label,state:unknown?'unknown':'rejected'});throw error;}
    finally{if(timer!==undefined)clearTimeout(timer);}
  };
  const read=async(path:string,maximum:number,label:string)=>call(label,async()=>helpers.fileBytes(await api.sys_FileSystem.readFileFromFileSystem(path),maximum,label));
  const hash=async(bytes:Uint8Array,label:string)=>{const value=await call(label,()=>helpers.digest(bytes));if(!rbSha(value))rbFail('摘要适配器输出无效');return value;};
  const persist=async(path:string,bytes:Uint8Array<ArrayBuffer>,label:string)=>{
    helpers.lexicalDPath(path);if(!root||!path.startsWith(root+'\\'))rbFail('回读写入路径越界');
    if(bytes.length<1||bytes.length>8*1024*1024)rbFail('回读写入字节超限');
    if(await call(label+'-exists',()=>api.sys_FileSystem.existsPathInFileSystem(path)))rbFail('回读文件已存在，禁止覆盖或重试');
    let accepted:boolean;
    try{accepted=await call(label+'-write',()=>api.sys_FileSystem.saveFileToFileSystem(path,new Blob([bytes],{type:'application/octet-stream'})));}
    catch(error){unknown=true;stopped=true;throw error;}
    if(accepted!==true){unknown=true;rbFail('回读写入未明确返回 true，结果未知');}
    try{
      const observed=await read(path,bytes.length,label+'-readback');if(!rbSame(bytes,observed))rbFail('回读写后字节不一致，结果未知');
      return {path,actual_bytes:observed.length,actual_sha256:await hash(observed,label+'-sha256'),readback_matched:true};
    }catch(error){unknown=true;stopped=true;throw error;}
  };
  const jsonBytes=(value:unknown)=>new TextEncoder().encode(JSON.stringify(value,null,2)+'\n');
  const receiptBytes=()=>{const bytes=jsonBytes(receipt);if(bytes.length>65536)rbFail('回读回执超过 65536 字节上限');return bytes;};
  const projectContext=async(label:string)=>{const project=await call(label+'-project',()=>api.dmt_Project.getCurrentProjectInfo());
    if(!rbObject(project)||project.uuid!==request!.project_uuid)rbFail('回读当前工程身份不符');return {uuid:project.uuid};};
  let tab:string|undefined;
  const context=async(label:string)=>{await projectContext(label);const document=await call(label+'-document',()=>api.dmt_SelectControl.getCurrentDocumentInfo());
    if(!rbObject(document)||document.uuid!==request!.page_uuid||document.parentProjectUuid!==request!.project_uuid||document.documentType!==1||
      typeof document.tabId!=='string'||!document.tabId||document.tabId.length>256||/[\x00-\x1f\x7f]/u.test(document.tabId)||
      (tab!==undefined&&document.tabId!==tab))rbFail('回读页面或标签身份变化');
    if(tab===undefined)tab=document.tabId;
    return {project_uuid:request!.project_uuid,page_uuid:document.uuid,tab_id:tab,document_type:document.documentType};};
  const scoped=async<T>(label:string,operation:()=>Promise<T>)=>{await context('before-'+label);const result=await call(label,operation);await context('after-'+label);return result;};
  const textBytes=(value:unknown,maximum:number,label:string)=>{if(typeof value!=='string'||!value.length||value.length>maximum)rbFail(label+' 为空、非文本或超限');
    const bytes=new TextEncoder().encode(value);if(bytes.length>maximum||rbDecode(bytes)!==value)rbFail(label+' UTF-8 超限或无法无损往返');return bytes;};
  try{
    helpers.lexicalDPath(slotRoot);
    if(api?.sys_Environment?.isClient?.()!==true||api.sys_Environment.isOfflineMode?.()!==true)rbFail('unsupported: 回读仅允许官方离线客户端');
    const required:[unknown,string][]=[[api.sys_FileSystem,'readFileFromFileSystem'],[api.sys_FileSystem,'existsPathInFileSystem'],[api.sys_FileSystem,'listFilesOfFileSystem'],[api.sys_FileSystem,'saveFileToFileSystem'],
      [api.dmt_Project,'getCurrentProjectInfo'],
      [api.dmt_SelectControl,'getCurrentDocumentInfo'],[api.sch_Document,'waitForAllDocsConsistent'],[api.sch_Netlist,'getNetlist'],[api.sys_FileManager,'getDocumentSource'],[api.sys_FileManager,'getProjectFileByProjectUuid']];
    for(const [owner,key] of required)if(!rbObject(owner)||typeof owner[key]!=='function')rbFail('unsupported: 回读官方接口缺失 '+key);
    const requestPath=helpers.lexicalDPath(slotRoot+'\\readback-request.json'),requestRaw=await read(requestPath,8192,'request-read');
    request=parseSourceReadbackRequest(rbDecode(requestRaw),slotRoot,helpers);root=slotRoot+'\\readbacks\\'+request.readback_id;receiptPath=root+'\\readback-receipt.json';
    Object.assign(receipt,{request,request_path:requestPath,request_sha256:await hash(requestRaw,'request-sha256'),readback_root:root});
    if(request.operation==='save-close')for(const [owner,key] of [[api.sch_Document,'save'],[api.sch_SourceDocument,'waitForPersistReady'],[api.sch_SourceDocument,'getPersistState'],[api.dmt_EditorControl,'closeDocument'],[api.dmt_EditorControl,'getSplitScreenTree']] as [unknown,string][])
      if(!rbObject(owner)||typeof owner[key]!=='function')rbFail('unsupported: 保存关闭官方接口缺失 '+key);
    if(await call('readback-root-exists',()=>api.sys_FileSystem.existsPathInFileSystem(root!))!==true)rbFail('回读输出根必须预先准备');
    if(helpers.checkedListing(await call('readback-root-empty',()=>api.sys_FileSystem.listFilesOfFileSystem(root!,true)),root).length)rbFail('回读输出根非空，禁止复用');
    const intakePath=slotRoot+'\\jobs\\'+request.run_id+'\\receipts\\intake-'+request.run_id+'.json',intakeRaw=await read(intakePath,32768,'intake-receipt-read');
    const intake=rbUniqueJson(rbDecode(intakeRaw));
    if(!rbObject(intake)||intake.schema_version!==1||intake.kind!=='eda-source-intake-receipt'||intake.state!=='api-returned-files-observed-candidate'||intake.run_id!==request.run_id||
      !rbObject(intake.api_result)||intake.api_result.uuid!==request.project_uuid)rbFail('原摄取候选回执身份不符');
    const output=slotRoot+'\\jobs\\'+request.run_id+'\\import-output',inventory=rbIntakeInventory(intake.output_inventory,output,helpers),projects=inventory.filter(item=>!item.isDirectory&&item.name.toLowerCase().endsWith('.eprj3'));
    if(projects.length!==1||projects[0]!.fullPath!==request.project_path)rbFail('工程路径不是原摄取清单的唯一 EPRJ3');
    receipt.intake_receipt={path:intakePath,actual_bytes:intakeRaw.length,actual_sha256:await hash(intakeRaw,'intake-receipt-sha256')};
    const manifest=await read(request.project_path,4*1024*1024,'manifest-read'),manifestSha=await hash(manifest,'manifest-sha256');
    receipt.manifest={path:request.project_path,actual_bytes:manifest.length,actual_sha256:manifestSha};if(manifestSha!==request.manifest_sha256)rbFail('工程清单实际摘要与请求不符');
    // The source page must already be active through the official UI. No
    // unverified offline open/reopen API is invoked by this module.
    receipt.context=await context('initial-active-context');
    const intent={schema_version:1,kind:'eda-source-readback-intent',request,request_sha256:receipt.request_sha256,intake_receipt:receipt.intake_receipt,
      manifest:receipt.manifest,context:receipt.context,state:'readback-may-run-outcome-unknown',engineering_verified:false,created_at:new Date().toISOString()};
    intentAttempted=true;await persist(root+'\\readback.intent.json',jsonBytes(intent),'intent');
    hostActionAttempted=true;await context('capture-context');
    if(request.operation==='save-close'){
      receipt.save=await scoped('save',()=>api.sch_Document.save!());if(receipt.save!==true)rbFail('保存未返回 true');
      const persisted=await scoped('persist-barrier',()=>api.sch_SourceDocument!.waitForPersistReady({projectId:request!.project_uuid,timeoutMs:5000}));
      if(!rbObject(persisted)||persisted.ok!==true||!rbObject(persisted.value)||!Array.isArray(persisted.value.pendingDocs)||persisted.value.pendingDocs.length||persisted.value.notApplicable===true)rbFail('持久化屏障未排空');
      receipt.persist={ok:true,pending_docs:[],not_applicable:typeof persisted.value.notApplicable==='boolean'?persisted.value.notApplicable:null};
      const persistState=await scoped('persist-state',()=>api.sch_SourceDocument!.getPersistState({projectId:request!.project_uuid}));
      if(!rbObject(persistState)||persistState.ok!==true||!rbObject(persistState.value)||persistState.value.isFolder!==true||persistState.value.pendingManifest!==false||
        !Array.isArray(persistState.value.pendingDocs)||persistState.value.pendingDocs.length)rbFail('文件夹工程持久化状态未排空');
      receipt.persist_state={ok:true,isFolder:true,pendingManifest:false,pendingDocs:[]};
    }
    const barrier=await scoped('canvas-barrier',()=>api.sch_Document.waitForAllDocsConsistent({timeoutMs:5000}));
    if(!rbObject(barrier)||barrier.ok!==true||barrier.timeout!==false)rbFail('画布一致性屏障未通过');receipt.canvas_barrier={ok:true,timeout:false};
    const source=textBytes(await scoped('page-source',()=>api.sys_FileManager.getDocumentSource()),8*1024*1024,'页面源码');
    const net=textBytes(await scoped('enet',()=>api.sch_Netlist.getNetlist('JLCEDA')),4*1024*1024,'ENET'),envelope=rbUniqueJson(rbDecode(net));
    const allowed=['components','designRule','differentialPair','differentialPairGroups','equalLengthNetGroup','netClass','projectId','version'];
    if(!rbObject(envelope)||Object.keys(envelope).some(key=>!allowed.includes(key))||envelope.projectId!==request.project_uuid||!rbObject(envelope.components))rbFail('ENET 工程身份或包络不符');
    receipt.enet={project_uuid:request.project_uuid,context_page_uuid:request.page_uuid,context_tab_id:tab,page_scope:'unknown',revision_authority:'unknown',component_count:Object.keys(envelope.components).length};
    const archive=await scoped('project-export',()=>api.sys_FileManager.getProjectFileByProjectUuid(request!.project_uuid,'source-readback',undefined,'epro2'));
    const archiveBytes=await call('project-export-bytes',()=>helpers.fileBytes(archive,4*1024*1024,'EPRO2 导出'));await context('after-export-bytes');
    receipt.export_file_metadata={api_file_name:typeof archive?.name==='string'?archive.name.slice(0,1024):null,api_file_name_truncated:typeof archive?.name==='string'&&archive.name.length>1024};
    for(const [name,bytes] of [['source-page.esch2',source],['source.enet',net],['project.epro2',archiveBytes]] as const){
      await context('before-artifact-'+name);const observed=await persist(root+'\\'+name,bytes,'artifact-'+name);(receipt.artifacts as unknown[]).push(observed);await context('after-artifact-'+name);
    }
    if(request.operation==='save-close'){
      const before=await scoped('tab-before-close',()=>api.dmt_EditorControl!.getSplitScreenTree!());if(rbTabState(before,tab!)!=='present')rbFail('关闭前完整分屏树未见目标标签');
      receipt.tab_before_close={state:'present',tab_id:tab,evidence_trust:'host-sample-candidate'};
      await context('before-close');receipt.close=await call('document-close',()=>api.dmt_EditorControl!.closeDocument!(tab!));if(receipt.close!==true)rbFail('关闭未返回 true');
      // Closing is a single host action; only complete read-only tree samples
      // may settle afterwards. A malformed sample must fail immediately.
      const settleStarted=performance.now(),settleDeadline=settleStarted+5000;let settled=false;
      for(let poll=1;poll<=26;poll++){
        guard();const remaining=settleDeadline-performance.now();
        if(remaining<=0)rbFail('关闭后目标标签在 5000 毫秒内未从完整分屏树消失');
        const after=await call('tab-after-close-'+poll,()=>api.dmt_EditorControl!.getSplitScreenTree!(),Math.ceil(remaining));
        const state=rbTabState(after,tab!),elapsed=performance.now()-settleStarted;
        receipt.tab_after_close={state,tab_id:tab,poll_count:poll,settled_after_ms:elapsed,evidence_trust:'host-sample-candidate'};
        if(elapsed>5000)rbFail('关闭后分屏树取样超过 5000 毫秒时限');
        if(state==='absent'){
          const treeRaw=jsonBytes(after);if(treeRaw.length>32768)rbFail('分屏树证据超限');
          receipt.tab_after_close={...(receipt.tab_after_close as Record<string,unknown>),tree:after,actual_sha256:await hash(treeRaw,'tab-tree-sha256')};
          settled=true;break;
        }
        const delay=Math.min(200,settleDeadline-performance.now());
        if(poll===26||delay<=0)break;
        await call('tab-after-close-wait-'+poll,()=>new Promise<void>(resolve=>setTimeout(resolve,delay)));
      }
      if(!settled)rbFail('关闭后目标标签在 5000 毫秒内未从完整分屏树消失');
    }
    receipt.state='source-readback-candidate';receipt.intent_write_attempted=intentAttempted;receipt.host_action_attempted=hostActionAttempted;
    receiptAttempted=true;await persist(receiptPath,receiptBytes(),'receipt');receiptSaved=true;
  }catch(error){
    receipt.state=unknown||intentAttempted||hostActionAttempted?'unknown':'blocked';receipt.error=(error instanceof Error?error.message:String(error)).slice(0,1024);
    receipt.intent_write_attempted=intentAttempted;receipt.host_action_attempted=hostActionAttempted;
    if(intentAttempted&&!unknown&&!receiptAttempted&&receiptPath){receiptAttempted=true;try{await persist(receiptPath,receiptBytes(),'failure-receipt');receiptSaved=true;}catch{unknown=true;receipt.state='unknown';}}
  }
  stopped=true;unknown=unknown||receipt.state==='unknown';
  return {state:receipt.state,receipt,receipt_saved:receiptSaved,receipt_path:receiptPath??null,outcome_unknown:unknown};
}
