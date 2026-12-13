/** Offline source -> bounded native center transform, with private evidence only. */
import {open,realpath} from 'node:fs/promises';
import {basename,dirname,resolve} from 'node:path';
import {inventory} from './project-inventory.js';
import {observeProject} from './source-project.js';
import {within} from './source-preflight.js';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {parseEnvelope,requireDPath} from './probe.js';
import {observeBundle} from './source-bundle.js';
import {readSourceInput,recheckSourceInput} from './source-input.js';
import {preparePcbCenters} from './source-pcb-centers.js';
import type {TraceRequest} from './pcb-traces.js';
import {inspectBoardObstacles} from './pcb-obstacles.js';
import {planRoutes} from './pcb-route-plan.js';
import {applyPcbNetMapping,observeTargetPcbNets,parsePcbNetMapping} from './pcb-net-mapping.js';
import {validatePcbCenterResult} from './pcb-center-result.js';
import {planRelativePlacement,type ClearanceRequest} from './pcb-relative.js';
async function readBoard(path:string,output:string){
 const input=await readSourceInput(path,16*1024*1024),root=dirname(input.path),name=basename(input.path);
 if(within(root,output))throw new Error('Output overlaps board input');
 if(!name.endsWith('.eprj3'))return {project:observeBundle(name,input.bytes),recheck:()=>recheckSourceInput(input)};
 const files=await inventory(root);
 if(!files.get(name)?.equals(input.bytes))throw new Error('Manifest changed before inventory');
 return {project:observeProject(name,files),recheck:async()=>{
  const after=await inventory(root);
  if(files.size!==after.size||[...files].some(([key,b])=>!after.get(key)?.equals(b)))throw new Error('Project changed during observation');
  await recheckSourceInput(input);
 }};
}
async function main(){
 const args=process.argv.slice(2),allowed=['--input','--pcb','--components','--profile','--kernel','--output','--placement','--obstacles','--target-input','--target-pcb','--net-map'];
 const opts=new Map<string,string>();for(let i=0;i<args.length;i+=2){const k=args[i]!,v=args[i+1]!;
  if(!allowed.includes(k)||opts.has(k)||!v)throw new Error('Invalid PCB centers CLI option');opts.set(k,v);}
 const mode=opts.get('--obstacles');
 if(allowed.slice(0,6).some(k=>!opts.has(k))||(mode&&(!opts.has('--placement')||!['move','copy'].includes(mode)))||
    opts.has('--target-input')!==opts.has('--target-pcb')||(mode==='copy'&&!opts.has('--target-input'))||
    (opts.has('--net-map')&&(!opts.has('--placement')||!opts.has('--target-input')||!opts.has('--target-pcb'))))throw new Error('Invalid PCB input or obstacle mode');
 requireDPath(await realpath(process.cwd()));for(const k of ['TEMP','TMP'])requireDPath(await realpath(requireDPath(process.env[k]??'')));
 const profile=await readSourceInput(opts.get('--profile')!,65536);
 const kernel=await readSourceInput(opts.get('--kernel')!,16*1024*1024);
 const target=requireDPath(opts.get('--output')!),output=requireDPath(resolve(requireDPath(await realpath(dirname(target))),basename(target)));
 if(within(dirname(kernel.path),output)||output.toLowerCase()===profile.path.toLowerCase())throw new Error('Output overlaps input');
 const decoded=new TextDecoder('utf-8',{fatal:true}).decode(profile.bytes);JSON.parse(decoded);
 const convention=parseEnvelope('{"ok":true,"value":'+decoded+'}');
 const source=await readBoard(opts.get('--input')!,output),project=source.project;
 const preparation=preparePcbCenters(project,opts.get('--pcb')!,JSON.parse(opts.get('--components')!),convention);
 function execute(request:typeof preparation.request|ClearanceRequest|TraceRequest){
 const payload=JSON.stringify(request);
 if(Buffer.byteLength(payload)>4*1024*1024)throw new Error('PCB centers request byte budget exceeded');
 const run=spawnSync(kernel.path,[],{input:payload,encoding:'utf8',timeout:15000,maxBuffer:16*1024*1024,windowsHide:true,cwd:dirname(kernel.path)});
 if(run.error||run.status!==0||run.stderr)throw new Error('PCB center kernel failed');
 JSON.parse(run.stdout);const result=parseEnvelope('{"ok":true,"value":'+run.stdout+'}');
 return {payload,result,stdout:run.stdout};
 }
 const {payload,result,stdout}=execute(preparation.request);
 const validation=validatePcbCenterResult(result,preparation.request);
 const placementFile=opts.has('--placement')?await readSourceInput(opts.get('--placement')!,65536):null;
 let placement,obstacles,route_plan,net_mapping,mappingFile;
 if(placementFile){
  const text=new TextDecoder('utf-8',{fatal:true}).decode(placementFile.bytes);JSON.parse(text);
  placement=planRelativePlacement(preparation,parseEnvelope('{"ok":true,"value":'+text+'}'),r=>execute(r).result);
  route_plan=planRoutes(preparation,placement,result,r=>execute(r).result);
  const dest=opts.has('--target-input')?await readBoard(opts.get('--target-input')!,output):null;
  if(opts.has('--net-map')){
   mappingFile=await readSourceInput(opts.get('--net-map')!,65536);
   const mappingText=new TextDecoder('utf-8',{fatal:true}).decode(mappingFile.bytes);JSON.parse(mappingText);
   const targetNets=observeTargetPcbNets(dest!.project,opts.get('--target-pcb')!);
   net_mapping=applyPcbNetMapping(route_plan,parsePcbNetMapping(parseEnvelope('{"ok":true,"value":'+mappingText+'}')),targetNets);
   await recheckSourceInput(mappingFile);
  }else net_mapping=applyPcbNetMapping(route_plan,null);
  if(mode==='move'||mode==='copy'){
   obstacles=inspectBoardObstacles(dest?.project??project,
    opts.get('--target-pcb')??opts.get('--pcb')!,mode,preparation,placement,r=>execute(r).result);
  }
  await dest?.recheck();
  await recheckSourceInput(placementFile);
 }
 await source.recheck();
 for(const input of [profile,kernel])await recheckSourceInput(input);
 const sha=(bytes:Buffer|string)=>createHash('sha256').update(bytes).digest('hex');
 const report={schema_version:1,kind:'jlceda-source-pcb-center-observation',preparation,result,validation,
  placement,obstacles,route_plan,net_mapping,execution:{kernel_path:kernel.path,kernel_sha256:sha(kernel.bytes),profile_path:profile.path,profile_sha256:sha(profile.bytes),
   placement_sha256:placementFile?sha(placementFile.bytes):undefined,
   mapping_path:mappingFile?.path,
   mapping_sha256:mappingFile?sha(mappingFile.bytes):undefined,
   request_sha256:sha(payload),response_sha256:sha(stdout)},host_write:'not-run',engineering_verified:false};
 const handle=await open(output,'wx');try{await handle.writeFile(JSON.stringify(report)+'\n');}finally{await handle.close();}
 console.log(JSON.stringify({output,summary:preparation.summary,validation}));
}
main().catch((e:unknown)=>{console.error(JSON.stringify({error:e instanceof Error?e.message:String(e)}));process.exitCode=1;});
