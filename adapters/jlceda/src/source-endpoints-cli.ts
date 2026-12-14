import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {open,realpath,lstat,readdir} from 'node:fs/promises';
import {basename,dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {requireDPath,parseEnvelope} from './probe.js';
import {within} from './source-preflight.js';
import {readSourceInput,recheckSourceInput} from './source-input.js';
import {observeBundle} from './source-bundle.js';
import {observeProject} from './source-project.js';
import {inventory} from './project-inventory.js';
import {prepareSourceEndpoints} from './source-endpoints.js';
import {validateEndpointResult} from './endpoint-result.js';
import {observeSourceContacts} from './source-contacts.js';
import {discoverSourceModuleCandidates} from './source-module-candidates.js';
import {reviewDiscoveredModuleNetlists} from './source-module-discovery-netlist.js';
import {extractSourceModule} from './source-module.js';
import {bindSourceModuleNetlist} from './source-module-netlist.js';
import {prepareModulePorts} from './source-module-ports.js';
import {compileModuleConnectivity} from './module-connectivity.js';
import type {BoundProject} from './source-context.js';
import type {PackageWitnessInput} from './source-package-witness.js';

async function main(){
 const args=process.argv.slice(2),options=new Map<string,string>();
 if(args.length===1&&args[0]==='--help'){console.log('node build/source-endpoints-cli.js --input D:/sources/source.epru|D:/project-folder --page exact-page-uuid --kernel D:/build/eda_endpoint_cli.exe --output D:/reports/new.json [--components JSON-array-of-source-instance-IDs] [--discover-modules source-contact-v1] [--package-witnesses D:/inputs/original-import-evidence.json] [--enet D:/exports/source.enet --enet-profile strict-v1|observed-v2 [--target-bindings D:/inputs/targets.json]] [--knowledge-root D:/eda-agent/knowledge --intake D:/receipts/project-intake.json --binding D:/receipts/project-observation.binding.json]; folder input requires exactly one root .eprj3 manifest');return;}
 for(let i=0;i<args.length;i+=2){const k=args[i],v=args[i+1];if(!k||!['--input','--page','--kernel','--output','--components','--discover-modules','--enet','--enet-profile','--target-bindings','--package-witnesses','--knowledge-root','--intake','--binding'].includes(k)||!v||options.has(k))throw new Error('Invalid option');options.set(k,v);}
 if(!['--input','--page','--kernel','--output'].every(k=>options.has(k)))throw new Error('Four explicit options required');
 if(options.has('--discover-modules')&&options.get('--discover-modules')!=='source-contact-v1')throw new Error('Unsupported module discovery profile');
 if(options.has('--enet')!==options.has('--enet-profile')||(options.has('--enet')&&!options.has('--components')&&!options.has('--discover-modules')))throw new Error('ENET requires explicit profile and component selection or discovery');
 if(options.has('--target-bindings')&&(!options.has('--enet')||!options.has('--components')))throw new Error('Target bindings require ENET and explicit component selection');
 if(options.has('--package-witnesses')&&(!options.has('--components')||options.has('--discover-modules')))throw new Error('Package witnesses require explicit selection without discovery');
 const provenanceOptions=['--knowledge-root','--intake','--binding'];
 const provenanceCount=provenanceOptions.filter(k=>options.has(k)).length;
 if(provenanceCount!==0&&provenanceCount!==provenanceOptions.length)throw new Error('Snapshot provenance requires knowledge root, intake and binding');
 const profile=options.get('--enet-profile');
 if(profile!==undefined&&profile!=='strict-v1'&&profile!=='observed-v2')throw new Error('Unsupported ENET profile');
 requireDPath(await realpath(process.cwd()));
 for(const k of ['TEMP','TMP'])requireDPath(await realpath(requireDPath(process.env[k]??'')));
 const requestedInput=requireDPath(options.get('--input')!);
 const inputInfo=await lstat(requestedInput);
 let project:BoundProject, sourceFile:Awaited<ReturnType<typeof readSourceInput>>|null=null;
 let projectRoot:string|null=null, projectInventory:Map<string,Buffer>|null=null;
 if(inputInfo.isSymbolicLink())throw new Error('Source symlink/junction unsupported');
 if(inputInfo.isDirectory()){
  projectRoot=requireDPath(await realpath(requestedInput));
  const entries=await readdir(projectRoot,{withFileTypes:true});
  const manifests=entries.filter(e=>e.isFile()&&e.name.endsWith('.eprj3'));
  if(manifests.length!==1)throw new Error('Project folder must contain exactly one root .eprj3 manifest');
  projectInventory=await inventory(projectRoot);
  project=observeProject(manifests[0]!.name,projectInventory);
 }else{
  sourceFile=await readSourceInput(requestedInput,16*1024*1024);
  project=observeBundle(basename(sourceFile.path),sourceFile.bytes);
 }
 let snapshotProvenance:null|Record<string,unknown>=null;
 if(provenanceCount===provenanceOptions.length){
  if(!projectRoot||!projectInventory)throw new Error('Snapshot provenance requires a complete EPRJ3 folder input');
  const knowledgeRoot=requireDPath(options.get('--knowledge-root')!);
  const intake=requireDPath(options.get('--intake')!);
  const binding=requireDPath(options.get('--binding')!);
  const verifier=requireDPath(resolve(dirname(fileURLToPath(import.meta.url)),'../../../scripts/bind_project_observation.py'));
  const call=spawnSync('python',[verifier,'--knowledge-root',knowledgeRoot,'--intake',intake,'--binding',binding,'--project',projectRoot],{encoding:'utf8',timeout:15000,maxBuffer:4*1024*1024,windowsHide:true});
  if(call.error||call.status!==0)throw new Error(`Snapshot provenance verification failed: ${(call.stderr||call.stdout||call.error?.message||'unknown').trim()}`);
  try { const parsed=JSON.parse(call.stdout); if(!parsed||parsed.ok!==true)throw new Error('verifier returned non-success'); snapshotProvenance=parsed; }
  catch(e){throw new Error(`Snapshot provenance verifier returned invalid JSON: ${e instanceof Error?e.message:String(e)}`);}
 }
 const enet=options.has('--enet')?await readSourceInput(options.get('--enet')!,4*1024*1024):null;
 const targets=options.has('--target-bindings')?await readSourceInput(options.get('--target-bindings')!,4*1024*1024):null;
 const witnessFile=options.has('--package-witnesses')?await readSourceInput(options.get('--package-witnesses')!,16*1024*1024):null;
 let packageWitnesses:PackageWitnessInput[]=[];
 if(witnessFile){
  const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(witnessFile.bytes));
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!=='kind,schema_version,witnesses'||
     value.schema_version!==1||value.kind!=='jlceda-import-package-witness-inputs'||!Array.isArray(value.witnesses)||
     !value.witnesses.length||value.witnesses.length>32)throw new Error('Explicit original import package witnesses required');
  packageWitnesses=value.witnesses;
 }
 const kernelRequested=requireDPath(options.get('--kernel')!);
 if((await lstat(kernelRequested)).isSymbolicLink())throw new Error('Kernel symlink unsupported');
 const kernel=requireDPath(await realpath(kernelRequested));
 const binary=await readSourceInput(kernel,16*1024*1024);
 const target=requireDPath(options.get('--output')!);
 const output=requireDPath(resolve(requireDPath(await realpath(dirname(target))),basename(target)));
 if((sourceFile&&within(dirname(sourceFile.path),output))||(projectRoot&&within(projectRoot,output))||output===kernel||(enet&&output===enet.path)||(targets&&output===targets.path)||(witnessFile&&output===witnessFile.path))throw new Error('Output overlaps source or kernel');
 const preparation=prepareSourceEndpoints(project,options.get('--page')!);
 const run=spawnSync(kernel,[],{input:JSON.stringify(preparation.request),encoding:'utf8',timeout:15000,maxBuffer:16*1024*1024,windowsHide:true});
 if(run.error||run.status!==0||run.stderr)throw new Error('Endpoint kernel failed');
 const result=parseEnvelope('{"ok":true,"value":'+run.stdout+'}');
 const hits=validateEndpointResult(result,preparation.request);
 const contacts=observeSourceContacts(preparation,result);
 const moduleCandidates=options.has('--discover-modules')?discoverSourceModuleCandidates(project,options.get('--page')!,result):null;
 const ids=options.has('--components')?JSON.parse(options.get('--components')!):null;
 const discoveryReview=enet&&moduleCandidates?reviewDiscoveredModuleNetlists(project,options.get('--page')!,result,enet.bytes,profile!):null;
 const moduleNetlist=enet&&options.has('--components')?bindSourceModuleNetlist(project,options.get('--page')!,result,ids,enet.bytes,profile!,packageWitnesses):null;
 const module=moduleNetlist?.module??(options.has('--components')?extractSourceModule(project,options.get('--page')!,result,ids,packageWitnesses):null);
 let moduleConnectivity=null;
 if(targets){
  const value:unknown=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(targets.bytes));
  if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('Invalid target binding document');
  const t=value as Record<string,unknown>;
  if(t.schema_version!==1||Object.keys(t).length!==4||!['schema_version','projectId','documentId','bindings'].every(k=>Object.hasOwn(t,k)))throw new Error('Invalid target binding document');
  moduleConnectivity={...compileModuleConnectivity(moduleNetlist!,t.bindings,{projectId:t.projectId,documentId:t.documentId}),
   binding_source:{path:targets.path,sha256:createHash('sha256').update(targets.bytes).digest('hex')}};
 }
 if(sourceFile)await recheckSourceInput(sourceFile);
 if(projectRoot&&projectInventory){
  const after=await inventory(projectRoot);
  if(projectInventory.size!==after.size||[...projectInventory].some(([path,bytes])=>!after.get(path)?.equals(bytes)))throw new Error('Project changed during module extraction');
 }
 await recheckSourceInput(binary);
 if(enet)await recheckSourceInput(enet);
 if(targets)await recheckSourceInput(targets);
 if(witnessFile)await recheckSourceInput(witnessFile);
 const report={schema_version:1,kind:'jlceda-source-endpoint-observation',preparation,result,contacts,...(snapshotProvenance?{snapshot_provenance:snapshotProvenance}:{}),...(module?{module}:{}),...(moduleNetlist?{module_netlist:moduleNetlist,module_ports:prepareModulePorts(moduleNetlist)}:{}),
  ...(moduleCandidates?{module_candidates:moduleCandidates}:{}),...(discoveryReview?{discovery_export_review:discoveryReview}:{}),...(moduleConnectivity?{module_connectivity:moduleConnectivity}:{}),kernel:{path:kernel,sha256:createHash('sha256').update(binary.bytes).digest('hex')},
  summary:{...preparation.summary,geometric_hits:hits},pin_origin_interpretation:'candidate-unverified',electrical_connectivity:'not-verified',host_verification:'not-run'};
 const handle=await open(output,'wx');try{await handle.writeFile(JSON.stringify(report)+'\n');}finally{await handle.close();}
 console.log(JSON.stringify({output,summary:report.summary}));
}
main().catch((e:unknown)=>{console.error(JSON.stringify({error:e instanceof Error?e.message:String(e)}));process.exitCode=1;});
