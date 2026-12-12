import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {open,realpath,lstat} from 'node:fs/promises';
import {basename,dirname,resolve} from 'node:path';
import {requireDPath,parseEnvelope} from './probe.js';
import {within} from './source-preflight.js';
import {readSourceInput,recheckSourceInput} from './source-input.js';
import {observeBundle} from './source-bundle.js';
import {prepareSourceEndpoints} from './source-endpoints.js';
import {validateEndpointResult} from './endpoint-result.js';
import {observeSourceContacts} from './source-contacts.js';
import {extractSourceModule} from './source-module.js';

async function main(){
 const args=process.argv.slice(2),options=new Map<string,string>();
 if(args.length===1&&args[0]==='--help'){console.log('node build/source-endpoints-cli.js --input D:/sources/source.epru --page exact-page-uuid --kernel D:/build/eda_endpoint_cli.exe --output D:/reports/new.json [--components JSON-array-of-source-instance-IDs]');return;}
 for(let i=0;i<args.length;i+=2){const k=args[i],v=args[i+1];if(!k||!['--input','--page','--kernel','--output','--components'].includes(k)||!v||options.has(k))throw new Error('Invalid option');options.set(k,v);}
 if(!['--input','--page','--kernel','--output'].every(k=>options.has(k)))throw new Error('Four explicit options required');
 requireDPath(await realpath(process.cwd()));
 for(const k of ['TEMP','TMP'])requireDPath(await realpath(requireDPath(process.env[k]??'')));
 const source=await readSourceInput(options.get('--input')!,16*1024*1024);
 const kernelRequested=requireDPath(options.get('--kernel')!);
 if((await lstat(kernelRequested)).isSymbolicLink())throw new Error('Kernel symlink unsupported');
 const kernel=requireDPath(await realpath(kernelRequested));
 const binary=await readSourceInput(kernel,16*1024*1024);
 const target=requireDPath(options.get('--output')!);
 const output=requireDPath(resolve(requireDPath(await realpath(dirname(target))),basename(target)));
 if(within(dirname(source.path),output)||output===kernel)throw new Error('Output overlaps source or kernel');
 const project=observeBundle(basename(source.path),source.bytes);
 const preparation=prepareSourceEndpoints(project,options.get('--page')!);
 const run=spawnSync(kernel,[],{input:JSON.stringify(preparation.request),encoding:'utf8',timeout:15000,maxBuffer:16*1024*1024,windowsHide:true});
 if(run.error||run.status!==0||run.stderr)throw new Error('Endpoint kernel failed');
 const result=parseEnvelope('{"ok":true,"value":'+run.stdout+'}');
 const hits=validateEndpointResult(result,preparation.request);
 const contacts=observeSourceContacts(preparation,result);
 const module=options.has('--components')?extractSourceModule(project,options.get('--page')!,result,JSON.parse(options.get('--components')!)):null;
 await recheckSourceInput(source);await recheckSourceInput(binary);
 const report={schema_version:1,kind:'jlceda-source-endpoint-observation',preparation,result,contacts,...(module?{module}:{}),
  kernel:{path:kernel,sha256:createHash('sha256').update(binary.bytes).digest('hex')},
  summary:{...preparation.summary,geometric_hits:hits},pin_origin_interpretation:'candidate-unverified',electrical_connectivity:'not-verified',host_verification:'not-run'};
 const handle=await open(output,'wx');try{await handle.writeFile(JSON.stringify(report)+'\n');}finally{await handle.close();}
 console.log(JSON.stringify({output,summary:report.summary}));
}
main().catch((e:unknown)=>{console.error(JSON.stringify({error:e instanceof Error?e.message:String(e)}));process.exitCode=1;});
