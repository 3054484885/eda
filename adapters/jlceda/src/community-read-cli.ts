import {mkdir,open,realpath} from 'node:fs/promises';
import {win32} from 'node:path';
import {requireDPath} from './probe.js';
import {checkPublicReadRequest,readPublicProject} from './community-read.js';

async function main():Promise<void>{
  const args=process.argv.slice(2),opts=new Map<string,string>();
  if(args.length===1&&args[0]==='--help'){console.log('node build/community-read-cli.js --project-uuid UUID --document-uuid UUID --output-dir D:/new-directory');return;}
  for(let i=0;i<args.length;i+=2){const k=args[i],v=args[i+1];if(!k||!['--project-uuid','--document-uuid','--output-dir'].includes(k)||!v||opts.has(k))throw new Error('Explicit unique project-uuid/document-uuid/output-dir required');opts.set(k,v);}
  if(opts.size!==3)throw new Error('Explicit project-uuid/document-uuid/output-dir required');
  const request={project_uuid:opts.get('--project-uuid')!,document_uuid:opts.get('--document-uuid')!};checkPublicReadRequest(request);
  requireDPath(await realpath(process.cwd()));
  for(const key of ['TEMP','TMP']){const value=process.env[key];if(!value)throw new Error('Load scripts/project-env.ps1 first');requireDPath(await realpath(value));}
  const output=requireDPath(opts.get('--output-dir')!),parent=requireDPath(await realpath(win32.dirname(output)));
  const destination=win32.join(parent,win32.basename(output));
  await mkdir(destination); // Exclusive reservation before requests; no overwrite or retry.
  requireDPath(await realpath(destination));
  const report=await readPublicProject(request),path=win32.join(destination,'report.json');
  const f=await open(path,'wx');try{await f.writeFile(JSON.stringify(report,null,2)+'\n','utf8');await f.sync();}finally{await f.close();}
  console.log(JSON.stringify({output:path,state:report.state,error:report.error,manifest_counts:report.manifest_counts,native_content_verified:false,complete_project_verified:false}));
  if(report.state!=='document-response-candidate')process.exitCode=1;
}
main().catch((e:unknown)=>{console.error(JSON.stringify({error:e instanceof Error?e.message:String(e),partial_output_policy:'Inspect any reserved output directory; no overwrite, retry or cleanup'}));process.exitCode=1;});
