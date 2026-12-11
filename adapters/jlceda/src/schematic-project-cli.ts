import {mkdir,open,readFile,realpath} from 'node:fs/promises';
import {win32} from 'node:path';
import {requireDPath,parseEnvelope} from './probe.js';
import {generateSchematicProject} from './schematic-project.js';
import {inspectSchematicProjectDirectory,writeProjectFiles} from './schematic-project-files.js';
import {compareNativeSchematicToPlan} from './schematic-readback.js';
import {resolveSchematicProjectInput} from './schematic-composition.js';
import {createAnnotationTask,runAnnotationKernel,applyAnnotationResult} from './annotation-placement.js';

async function main():Promise<void>{
  const args=process.argv.slice(2),opts=new Map<string,string>();
  for(let i=0;i<args.length;i+=2){const k=args[i],v=args[i+1];if(!k||!['--input','--output-dir','--annotation-kernel'].includes(k)||!v||opts.has(k))throw new Error('Explicit unique input/output-dir required');opts.set(k,v);}
  if(!opts.has('--input')||!opts.has('--output-dir'))throw new Error('Explicit input/output-dir required');
  requireDPath(process.cwd());
  for(const key of ['TEMP','TMP']){if(!process.env[key])throw new Error('Load scripts/project-env.ps1 first');requireDPath(await realpath(process.env[key]!));}
  const input=requireDPath(await realpath(requireDPath(opts.get('--input')!)));
  const destination=requireDPath(opts.get('--output-dir')!),parent=requireDPath(await realpath(win32.dirname(destination)));
  if(win32.basename(destination)!=='GeneratedSchematic')throw new Error('Output directory must be named GeneratedSchematic to match manifest');
  const output=win32.join(parent,'GeneratedSchematic');
  const h=await open(input,'r');let text:string;
  try{const limit=16*1024*1024,st=await h.stat();if(!st.isFile()||st.size>limit)throw new Error('Input file exceeds 16 MiB or not regular');const bytes=Buffer.alloc(limit+1);let len=0;while(len<bytes.length){const r=await h.read(bytes,len,bytes.length-len,null);if(!r.bytesRead)break;len+=r.bytesRead;}if(len>limit)throw new Error('Input grew beyond limit');text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes.subarray(0,len));}finally{await h.close();}
  JSON.parse(text);
  const {plan,composition,evidence,reference_evidence,hypothesis_evidence}=resolveSchematicProjectInput(parseEnvelope('{"ok":true,"value":'+text+'}'));
  let drawing=plan,annotationLayout:unknown;
  if(opts.has('--annotation-kernel')){
    const task=createAnnotationTask(plan),raw=await runAnnotationKernel(opts.get('--annotation-kernel')!,task.request),placed=applyAnnotationResult(task,raw);
    drawing=placed.plan;annotationLayout={...placed.report,request:task.request,resolved_plan:drawing};
  }
  const result=generateSchematicProject(drawing);
  // Exclusive root reservation: existing projects are never edited or retried.
  await mkdir(output);
  await mkdir(win32.join(output,'sch'));await mkdir(win32.join(output,'sch','Schematic1'));
  await writeProjectFiles(result.files,async(path,source)=>{const f=await open(win32.join(output,path),'wx');try{await f.writeFile(source,'utf8');await f.sync();}finally{await f.close();}});
  const disk=await inspectSchematicProjectDirectory(output);
  const pageBytes=await readFile(win32.join(output,'sch','Schematic1','P1.esch2'));
  const pinNet=compareNativeSchematicToPlan(new TextDecoder('utf-8',{fatal:true}).decode(pageBytes),drawing);
  console.log(JSON.stringify({output,state:result.state,identities:result.identities,files:Object.keys(result.files),disk_consistency:disk,native_pin_net_comparison:pinNet,host_verification:'not-run',format_validation:'not-run',...(annotationLayout?{annotation_layout:annotationLayout}:{}),...(evidence?{enet_source:evidence}:{}),...(reference_evidence?{reference_source:reference_evidence}:{}),...(hypothesis_evidence?{hypothesis_source:hypothesis_evidence}:{}),...(composition?{module_composition:{state:composition.state,bindings:composition.bindings,electrical_verification:'not-run'}}:{})}));
}
main().catch((e:unknown)=>{console.error(JSON.stringify({error:e instanceof Error?e.message:String(e),partial_output_policy:'Inspect a failed new directory; no automatic cleanup or overwrite'}));process.exitCode=1;});
