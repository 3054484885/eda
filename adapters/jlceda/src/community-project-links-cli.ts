import {mkdir,open,realpath} from 'node:fs/promises';
import {win32} from 'node:path';
import {requireDPath} from './probe.js';
import {checkProjectLinksRequest,observeProjectLinks} from './community-project-links.js';

async function main():Promise<void>{
  const args=process.argv.slice(2),opts=new Map<string,string>();
  if(args.length===1&&args[0]==='--help'){console.log('node build/community-project-links-cli.js --community-uuid UUID --path owner/project --output-dir D:/new-directory');return;}
  for(let i=0;i<args.length;i+=2){const k=args[i],v=args[i+1];if(!k||!['--community-uuid','--path','--output-dir'].includes(k)||!v||opts.has(k))throw new Error('Explicit unique community-uuid/path/output-dir required');opts.set(k,v);}
  if(opts.size!==3)throw new Error('Explicit community-uuid/path/output-dir required');
  const request={community_uuid:opts.get('--community-uuid')!,path:opts.get('--path')!};checkProjectLinksRequest(request);
  requireDPath(await realpath(process.cwd()));
  for(const key of ['TEMP','TMP']){const value=process.env[key];if(!value)throw new Error('Load scripts/project-env.ps1 first');requireDPath(await realpath(value));}
  const output=requireDPath(opts.get('--output-dir')!),parent=requireDPath(await realpath(win32.dirname(output)));
  const destination=win32.join(parent,win32.basename(output));await mkdir(destination);requireDPath(await realpath(destination));
  const report=await observeProjectLinks(request),path=win32.join(destination,'report.json');
  const f=await open(path,'wx');try{await f.writeFile(JSON.stringify(report,null,2)+'\n','utf8');await f.sync();}finally{await f.close();}
  console.log(JSON.stringify({output:path,state:report.state,link_count:report.links.length,error:report.error,native_content_verified:false}));
  if(report.state!=='link-candidates')process.exitCode=1;
}
main().catch((e:unknown)=>{console.error(JSON.stringify({error:e instanceof Error?e.message:String(e),partial_output_policy:'Inspect reserved output directory; no overwrite, retry or cleanup'}));process.exitCode=1;});
