/** Store-backed orchestration. Python holds source freshness; existing TS emits and inspects EDA. */
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp,open,realpath,rm} from 'node:fs/promises';
import {win32} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseEnvelope,requireDPath,runProcess} from './probe.js';
import {inspectSchematicProjectDirectory} from './schematic-project-files.js';

type Obj=Record<string,unknown>;
const MAX=4*1024*1024;
const MAX_PROTOCOL=20*1024*1024;
const paths=['GeneratedSchematic.eprj3','sch/Schematic1/Schematic1.ecfg','sch/Schematic1/P1.esch2'];
function object(value:unknown):Obj{
  if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('Protocol object required');
  return value as Obj;
}
function decode(bytes:Buffer):Obj{
  const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
  JSON.parse(text); // Validate the isolated payload before wrapping it.
  return object(parseEnvelope('{"ok":true,"value":'+text+'}'));
}
function envelope(value:Obj,kind:string,keys:string[]):void{
  if(value.schema_version!==1||value.kind!==kind||Object.keys(value).length!==keys.length||keys.some(k=>!Object.hasOwn(value,k)))throw new Error('Unexpected evidence worker envelope');
}
const sha=(data:string|Buffer)=>createHash('sha256').update(data).digest('hex');
async function artifactBytes(path:string):Promise<Buffer>{
  const file=await open(path,'r');
  try{
    const stat=await file.stat();if(!stat.isFile()||stat.size>MAX)throw new Error('Generated artifact exceeds byte budget');
    const bytes=Buffer.alloc(MAX+1);let length=0;
    while(length<bytes.length){const read=await file.read(bytes,length,bytes.length-length,null);if(!read.bytesRead)break;length+=read.bytesRead;}
    if(length>MAX)throw new Error('Generated artifact grew beyond byte budget');
    return bytes.subarray(0,length);
  }finally{await file.close();}
}

/** Only fixed repository executables run; neither stored documents nor plans supply commands. */
async function main():Promise<void>{
  const args=process.argv.slice(2),opts=new Map<string,string>();
  for(let i=0;i<args.length;i+=2){const k=args[i],v=args[i+1];if(!k||!['--input','--output-dir','--root','--python'].includes(k)||!v||opts.has(k))throw new Error('Explicit unique input/output-dir/root/python required');opts.set(k,v);}
  if(opts.size!==4)throw new Error('Explicit input/output-dir/root/python required');
  requireDPath(process.cwd());
  for(const key of ['TEMP','TMP']){if(!process.env[key])throw new Error('Load scripts/project-env.ps1 first');requireDPath(await realpath(process.env[key]!));}
  if(process.env.PYTHONDONTWRITEBYTECODE!=='1'||!process.env.PYTHONPYCACHEPREFIX)throw new Error('Load scripts/project-env.ps1 before starting Python');
  requireDPath(await realpath(process.env.PYTHONPYCACHEPREFIX));
  const repo=requireDPath(await realpath(fileURLToPath(new URL('../../../',import.meta.url))));
  const python=requireDPath(await realpath(requireDPath(opts.get('--python')!)));
  const input=requireDPath(await realpath(requireDPath(opts.get('--input')!)));
  const root=requireDPath(await realpath(requireDPath(opts.get('--root')!)));
  const destination=requireDPath(opts.get('--output-dir')!);
  if(win32.basename(destination)!=='GeneratedSchematic')throw new Error('Output directory must be named GeneratedSchematic');
  const output=win32.join(requireDPath(await realpath(win32.dirname(destination))),'GeneratedSchematic');
  const worker=requireDPath(await realpath(win32.join(repo,'scripts','schematic_evidence_store.py')));
  const generator=requireDPath(await realpath(fileURLToPath(new URL('./schematic-project-cli.js',import.meta.url))));
  const child=spawn(python,[worker,'--root',root,'--request',input,'--output-dir',output],{cwd:repo,shell:false,windowsHide:true,stdio:['pipe','pipe','pipe']});
  let failure:Error|null=null,pending:Buffer=Buffer.alloc(0),stderr:Buffer=Buffer.alloc(0),total=0,closed=false;
  let waiter:{resolve:(value:Obj)=>void;reject:(error:Error)=>void}|null=null;
  const queue:Obj[]=[];
  const fail=(error:Error):void=>{failure??=error;if(waiter){waiter.reject(failure);waiter=null;}};
  const exited=new Promise<number|null>(resolve=>{
    child.on('error',e=>fail(e));
    child.on('close',code=>{closed=true;if(pending.length)fail(new Error('Incomplete evidence worker line'));if(waiter)fail(new Error(`Evidence worker closed before reply (${code}): ${stderr.toString('utf8')}`));resolve(code);});
  });
  child.stdin.on('error',e=>fail(e));
  child.stderr.on('data',(chunk:Buffer)=>{if(stderr.length+chunk.length>MAX){fail(new Error('Worker stderr budget exceeded'));child.kill();}else stderr=Buffer.concat([stderr,chunk]);});
  child.stdout.on('data',(chunk:Buffer)=>{
    try{
      total+=chunk.length;if(total>2*MAX_PROTOCOL)throw new Error('Evidence protocol output budget exceeded');
      pending=Buffer.concat([pending,chunk]);
      while(pending.includes(10)){
        const index=pending.indexOf(10);if(index>MAX_PROTOCOL)throw new Error('Evidence protocol line budget exceeded');
        const value=decode(pending.subarray(0,index));pending=pending.subarray(index+1);
        if(waiter){const w=waiter;waiter=null;w.resolve(value);}else{if(queue.length>=2)throw new Error('Unexpected worker replies');queue.push(value);}
      }
      if(pending.length>MAX_PROTOCOL)throw new Error('Evidence protocol line budget exceeded');
    }catch(e){fail(e instanceof Error?e:new Error(String(e)));child.kill();}
  });
  const next=():Promise<Obj>=>{
    if(failure)return Promise.reject(failure);
    const value=queue.shift();if(value)return Promise.resolve(value);
    if(closed)return Promise.reject(new Error(`Evidence worker exited: ${stderr.toString('utf8')}`));
    return new Promise((resolve,reject)=>{waiter={resolve,reject};});
  };
  const timer=setTimeout(()=>{fail(new Error('Evidence transaction deadline exceeded; inspect output, no retry'));child.kill();},150_000);
  let temp:string|undefined;
  try{
    const ready=await next();
    envelope(ready,'jlceda-evidence-schematic-ready',['schema_version','kind','lease_id','plan','provenance']);
    if(typeof ready.lease_id!=='string'||! /^[a-f0-9]{32}$/.test(ready.lease_id))throw new Error('Invalid source lease identity');
    const plan=object(ready.plan),provenance=object(ready.provenance);
    if(!['jlceda-native-enet-schematic-plan','jlceda-schematic-composition-plan','jlceda-reference-schematic-plan','jlceda-hypothesis-schematic-plan'].includes(String(plan.kind)))throw new Error('Unsupported expanded source plan');
    // Python hashes canonical JSON; retain the returned plan verbatim semantically, not JS re-canonicalization.
    if(typeof provenance.expanded_plan_sha256!=='string'||! /^[a-f0-9]{64}$/.test(provenance.expanded_plan_sha256))throw new Error('Missing expanded source provenance');
    const text=JSON.stringify(plan);
    const sources=plan.kind==='jlceda-schematic-composition-plan'?(plan.modules as Obj[]).map(m=>object(m.source)):[plan];
    const inputLimit=plan.kind==='jlceda-hypothesis-schematic-plan'||sources.some(p=>p.schema_version===2)?16*1024*1024:1024*1024;
    if(Buffer.byteLength(text,'utf8')>inputLimit)throw new Error('Expanded generator input exceeds version byte budget');
    temp=requireDPath(await mkdtemp(win32.join(process.env.TEMP!,'schematic-evidence-')));
    const expanded=win32.join(temp,'input.json'),file=await open(expanded,'wx');
    try{await file.writeFile(text,'utf8');await file.sync();}finally{await file.close();}
    const generated=await runProcess(process.execPath,[generator,'--input',expanded,'--output-dir',output],60_000);
    if(generated.transport!=='completed'||generated.exit_code!==0)throw new Error(`Generation failed (${generated.transport}/${generated.exit_code}): ${generated.stderr}`);
    const receipt=decode(Buffer.from(generated.stdout,'utf8'));
    if(receipt.output!==output||receipt.state!=='candidate'||receipt.host_verification!=='not-run')throw new Error('Unexpected generation receipt');
    await inspectSchematicProjectDirectory(output);
    const files=[];
    for(const path of paths){const bytes=await artifactBytes(win32.join(output,path));files.push({path,sha256:sha(bytes),byte_length:bytes.length});}
    const finish={schema_version:1,kind:'jlceda-evidence-schematic-finish',lease_id:ready.lease_id,receipt,files};
    const finishText=JSON.stringify(finish)+'\n';if(Buffer.byteLength(finishText)>MAX)throw new Error('Evidence commit message budget exceeded');
    child.stdin.end(finishText,'utf8');
    const committed=await next();
    envelope(committed,'jlceda-evidence-schematic-committed',['schema_version','kind','lease_id','consumption_record_id','artifact_record_ids','receipt_record_id']);
    if(committed.lease_id!==ready.lease_id||![committed.consumption_record_id,committed.receipt_record_id].every(v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v))||!Array.isArray(committed.artifact_record_ids)||committed.artifact_record_ids.length!==3||!committed.artifact_record_ids.every(v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)))throw new Error('Invalid evidence commit receipt');
    if(await exited!==0||failure||queue.length)throw failure??new Error(`Evidence commit process failed: ${stderr.toString('utf8')}`);
    console.log(JSON.stringify({schema_version:1,kind:'jlceda-evidence-schematic-result',state:'candidate',output,generation:receipt,evidence:committed,provenance,source_freshness:'store-lock-held-through-archive',host_verification:'not-run',engineering_verification:'not-run'}));
  }finally{
    clearTimeout(timer);
    if(!closed){child.stdin.destroy();child.kill();await exited;}
    if(temp)await rm(temp,{recursive:true,force:true});
  }
}
main().catch((e:unknown)=>{console.error(JSON.stringify({error:e instanceof Error?e.message:String(e),partial_output_policy:'Inspect the new output directory and immutable records; no overwrite, retry or success claim'}));process.exitCode=1;});
