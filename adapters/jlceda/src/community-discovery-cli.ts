import {mkdir,open,realpath} from 'node:fs/promises';
import {win32} from 'node:path';
import {requireDPath} from './probe.js';
import {checkDiscoveryRequest,discoverCommunityProjects} from './community-discovery.js';

async function main():Promise<void>{
  const args=process.argv.slice(2),opts=new Map<string,string>();
  if(args.length===1&&args[0]==='--help'){console.log('node build/community-discovery-cli.js --keywords KEYWORDS --page 1 --page-size 10 --output-dir D:/new-directory');return;}
  for(let i=0;i<args.length;i+=2){const k=args[i],v=args[i+1];if(!k||!['--keywords','--page','--page-size','--output-dir'].includes(k)||!v||opts.has(k))throw new Error('Explicit unique keywords/page/page-size/output-dir required');opts.set(k,v);}
  if(opts.size!==4)throw new Error('Explicit keywords/page/page-size/output-dir required');
  const number=(name:string)=>{const value=opts.get(name)!;if(!/^[1-9][0-9]*$/.test(value))throw new Error('Canonical positive page/page-size integers required');return Number(value);};
  const request={keywords:opts.get('--keywords')!,page:number('--page'),pageSize:number('--page-size')};checkDiscoveryRequest(request);
  requireDPath(await realpath(process.cwd()));
  for(const key of ['TEMP','TMP']){const value=process.env[key];if(!value)throw new Error('Load scripts/project-env.ps1 first');requireDPath(await realpath(value));}
  const output=requireDPath(opts.get('--output-dir')!),parent=requireDPath(await realpath(win32.dirname(output))),destination=win32.join(parent,win32.basename(output));
  await mkdir(destination); // Reserve exclusively before any HTTP; no overwrite/retry/cleanup.
  requireDPath(await realpath(destination));
  const report=await discoverCommunityProjects(request),path=win32.join(destination,'report.json'),file=await open(path,'wx');
  try{await file.writeFile(JSON.stringify(report,null,2)+'\n','utf8');await file.sync();}finally{await file.close();}
  console.log(JSON.stringify({output:path,state:report.state,error:report.error,candidate_count:report.candidates.length,native_mapping:report.native_mapping}));
  if(!['search-results-candidate','no-results'].includes(report.state))process.exitCode=1;
}
main().catch((e:unknown)=>{console.error(JSON.stringify({error:(e instanceof Error?e.message:String(e)).slice(0,512),partial_output_policy:'Inspect any reserved output directory; no overwrite, retry or cleanup'}));process.exitCode=1;});
