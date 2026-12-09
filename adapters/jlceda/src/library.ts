import { createHash } from 'node:crypto';
import { checkRequest, observeProjectTree, stableJson, validateTree, type TreeRequest } from './project-tree.js';
import { hashFile, parseEnvelope, runProcess, type Runner, type RawResult } from './probe.js';

declare const eda: any;
export interface LibraryRequest extends TreeRequest { device_uuid: string; library_uuid: string; }
export function checkLibraryRequest(r: LibraryRequest): void {
  checkRequest(r);
  if (![r.device_uuid,r.library_uuid].every(v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v))) throw new Error('Explicit device and library identities required');
}

/** Standalone fixed read template. Failed/undefined calls remain distinct in the trace. */
export async function readLibraryHost(request: {project_uuid:string;device_uuid:string;library_uuid:string}) {
  const reads: {operation:string;args:unknown[];state:string;value:unknown;error:string|null}[]=[];
  const result={schema_version:1,...request,reads,state:'incomplete',error:null as string|null};
  const object=(v:any):v is Record<string,any>=>v!==null&&typeof v==='object'&&!Array.isArray(v);
  const canonical=(v:any):string=>Array.isArray(v)?'['+v.map(canonical).join(',')+']':object(v)?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}':JSON.stringify(v);
  const read=async(operation:string,target:any,method:string,args:unknown[])=>{
    const row={operation,args,state:'error',value:null as unknown,error:null as string|null};reads.push(row);
    try {
      if(typeof target?.[method]!=='function')throw new Error('Required API unavailable: '+method);
      const raw=await target[method](...args);
      if(raw===undefined){row.state='undefined';throw new Error('Read returned undefined: '+operation);}
      row.value=JSON.parse(JSON.stringify(raw,(_k,v:unknown)=>{
        if(typeof v==='number'&&(!Number.isFinite(v)||(Number.isInteger(v)&&!Number.isSafeInteger(v))))throw new Error('Invalid numeric read');
        return v;
      }));row.state='captured';return row.value as any;
    }catch(e){row.error=e instanceof Error?e.message:String(e);throw e;}
  };
  try {
    if(!request||![request.project_uuid,request.device_uuid,request.library_uuid].every(v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v)))throw new Error('Invalid request');
    const project=await read('project-before',eda.dmt_Project,'getCurrentProjectInfo',[]);
    if(!object(project)||project.uuid!==request.project_uuid)throw new Error('Wrong project');
    if(await read('ready-before',eda.dmt_Project,'getReadyState',[request.project_uuid])!=='ready')throw new Error('Project not ready');
    const device=await read('device-before',eda.lib_Device,'get',[request.device_uuid,request.library_uuid]);
    if(!object(device)||device.uuid!==request.device_uuid||device.libraryUuid!==request.library_uuid)throw new Error('Wrong device identity');
    const a=device.association;
    if(!object(a)||!object(a.symbol)||!object(a.footprint))throw new Error('Missing symbol or footprint association');
    for(const link of [a.symbol,a.footprint])if(![link.uuid,link.libraryUuid].every(v=>typeof v==='string'&&v.length>0))throw new Error('Invalid asset association');
    if(('symbolUuid'in a&&a.symbolUuid!==a.symbol.uuid)||('footprintUuid'in a&&a.footprintUuid!==a.footprint.uuid)||('symbolType'in a&&a.symbolType!==a.symbol.type))throw new Error('Conflicting deprecated association');
    if(a.symbol.type!==2)throw new Error('Unsupported symbol type');
    if(!Array.isArray(device.subPartNames)||device.subPartNames.length>128||!device.subPartNames.every((s:any)=>typeof s==='string'&&s.length>0)||new Set(device.subPartNames).size!==device.subPartNames.length)throw new Error('Invalid subpart inventory');
    const symbol=await read('symbol',eda.lib_Symbol,'get',[a.symbol.uuid,a.symbol.libraryUuid]);
    if(!object(symbol)||symbol.uuid!==a.symbol.uuid||symbol.libraryUuid!==a.symbol.libraryUuid)throw new Error('Wrong symbol identity');
    for(const part of device.subPartNames.length?device.subPartNames:[null]) {
      const args=part===null?[a.symbol.uuid,a.symbol.libraryUuid]:[a.symbol.uuid,a.symbol.libraryUuid,part];
      const g=await read('symbol-geometry',eda.lib_Symbol,'getGeometry',args);
      if(!object(g)||g.uuid!==a.symbol.uuid||!Array.isArray(g.pins)||(part!==null&&g.subPartName!==part))throw new Error('Wrong symbol geometry identity');
    }
    const footprint=await read('footprint',eda.lib_Footprint,'get',[a.footprint.uuid,a.footprint.libraryUuid]);
    if(!object(footprint)||footprint.uuid!==a.footprint.uuid||footprint.libraryUuid!==a.footprint.libraryUuid)throw new Error('Wrong footprint identity');
    const geometry=await read('footprint-geometry',eda.lib_Footprint,'getGeometry',[a.footprint.uuid,a.footprint.libraryUuid]);
    if(!object(geometry)||geometry.uuid!==a.footprint.uuid||!Array.isArray(geometry.pads))throw new Error('Wrong footprint geometry identity');
    const end=await read('device-after',eda.lib_Device,'get',[request.device_uuid,request.library_uuid]);
    if(canonical(end)!==canonical(device))throw new Error('Device changed during capture');
    if(canonical(await read('project-after',eda.dmt_Project,'getCurrentProjectInfo',[]))!==canonical(project))throw new Error('Project changed during capture');
    if(await read('ready-after',eda.dmt_Project,'getReadyState',[request.project_uuid])!=='ready')throw new Error('Project not ready after capture');
    result.state='captured';
  }catch(e){result.error=e instanceof Error?e.message:String(e);}
  return result;
}
export const LIBRARY_SOURCE=`return await (${readLibraryHost.toString()})(__CLI__.args);`;
export const LIBRARY_DOCS=[['LIB_Device','get','ILIB_DeviceItem'],['LIB_Symbol','get','ILIB_SymbolItem'],['LIB_Symbol','getGeometry','ILIB_SymbolGeometry'],['LIB_Footprint','get','ILIB_FootprintItem'],['LIB_Footprint','getGeometry','ILIB_FootprintGeometry']];

/** Replay fixed read control flow against captured values; does not reconnect host. */
export async function validateLibrary(value:any,request:LibraryRequest) {
  checkLibraryRequest(request);
  if(!value||value.schema_version!==1||value.state!=='captured'||value.error!==null||!Array.isArray(value.reads)||
    ['project_uuid','device_uuid','library_uuid'].some(k=>value[k]!==request[k as keyof LibraryRequest]))throw new Error('Incomplete library capture');
  let index=0;
  const expected:any={dmt_Project:{},lib_Device:{},lib_Symbol:{},lib_Footprint:{}};
  const bind=(target:string,method:string)=>expected[target][method]=async(...args:unknown[])=>{
    const row=value.reads[index++];
    if(!row||row.state!=='captured'||row.error!==null||stableJson(row.args)!==stableJson(args))throw new Error('Read trace mismatch');
    return structuredClone(row.value);
  };
  for(const [t,ms]of [['dmt_Project',['getCurrentProjectInfo','getReadyState']],['lib_Device',['get']],['lib_Symbol',['get','getGeometry']],['lib_Footprint',['get','getGeometry']]] as [string,string[]][])for(const m of ms)bind(t,m);
  const replay=await new Function('eda','request',`return (${readLibraryHost.toString()})(request)`)(expected,{project_uuid:request.project_uuid,device_uuid:request.device_uuid,library_uuid:request.library_uuid});
  if(index!==value.reads.length||stableJson(replay)!==stableJson(value))throw new Error('Library capture failed full replay');
  const project=value.reads[0].value;
  validateTree({schema_version:1,project_uuid:request.project_uuid,ready_before:'ready',ready_after:'ready',before:project,after:project},request.project_uuid);
  const shortages:string[]=[];
  for(const row of value.reads){
    if(row.operation==='symbol-geometry'||row.operation==='footprint-geometry'){
      const symbol=row.operation==='symbol-geometry',items=row.value[symbol?'pins':'pads'];
      const ids=new Set<string>(),numbers=new Set<string>();
      if(items.length===0)shortages.push('empty-'+row.operation);
      for(const item of items){
        const id=item?.[symbol?'pinId':'padId'],number=item?.[symbol?'pinNumber':'padNumber'];
        if(typeof id!=='string'||!id||ids.has(id)||typeof number!=='string')throw new Error('Invalid geometry item identity');
        ids.add(id);
        if(!number||numbers.has(number))shortages.push('empty-or-duplicate-number');
        numbers.add(number);
        if(![item.x,item.y,item.rotation].every(v=>typeof v==='number'&&Number.isFinite(v)))throw new Error('Invalid geometry coordinates');
      }
    }
  }
  return {state:'captured',symbol_coordinate_unit:'10-mil',footprint_coordinate_unit:'mil',subpart_count:value.reads.filter((r:any)=>r.operation==='symbol-geometry').length,
    shortages,coverage:'returned-assets-only',physical_pin_correspondence:'not-proven',electrical_verification:'not-run',design_use:'not-authorized'};
}

export async function observeLibrary(binary:string,request:LibraryRequest,timeoutMs=15000,runner:Runner=runProcess){
  checkLibraryRequest(request);
  const tree_report=await observeProjectTree(binary,{session:request.session,project_uuid:request.project_uuid,cli_version:request.cli_version},timeoutMs,runner);
  const report={schema_version:1,kind:'jlceda-library-capture',request:{...request},tree_report,
    documentation:[] as {arguments:string[];result:RawResult;value:unknown}[],host_template_sha256:createHash('sha256').update(LIBRARY_SOURCE).digest('hex'),
    invocation:null as null|{arguments:string[];result:RawResult;value:unknown},binary_sha256_after_invoke:null as string|null,
    summary:null as null|Awaited<ReturnType<typeof validateLibrary>>,state:'incomplete',error:null as string|null};
  try{
    if(tree_report.state!=='observed')throw new Error('Project preflight unavailable');
    for(const[c,m,type]of LIBRARY_DOCS){
      const args=['doc','api','--class-name',c!,'--method-name',m!],result=await runner(binary,args,timeoutMs);
      const item={arguments:args,result,value:null as any};report.documentation.push(item);
      if(result.transport!=='completed'||result.exit_code!==0)throw new Error('Documentation unavailable');
      item.value=parseEnvelope(result.stdout);
      if(item.value?.returns?.type!==type||item.value.isAsync!==true)throw new Error('Unknown API documentation');
    }
    if(await hashFile(binary)!==tree_report.preflight.binary.sha256_after)throw new Error('CLI changed before invocation');
    const args=['invoke','--session',request.session,'--code',LIBRARY_SOURCE,'--args',JSON.stringify({project_uuid:request.project_uuid,device_uuid:request.device_uuid,library_uuid:request.library_uuid}),'--timeout',String(timeoutMs)];
    const result=await runner(binary,args,timeoutMs);report.invocation={arguments:args,result,value:null};
    report.binary_sha256_after_invoke=await hashFile(binary);
    if(report.binary_sha256_after_invoke!==tree_report.preflight.binary.sha256_after)throw new Error('CLI changed during invocation');
    if(result.transport!=='completed'||result.exit_code!==0)throw new Error('Library read incomplete; no retry');
    report.invocation.value=parseEnvelope(result.stdout);report.summary=await validateLibrary(report.invocation.value,request);report.state='observed';
  }catch(e){report.error=e instanceof Error?e.message:String(e);}
  return report;
}
