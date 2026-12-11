/** Reconcile a captured export with the generated plan. No host calls or design edits. */
import {open,realpath,lstat} from 'node:fs/promises';
import {win32} from 'node:path';
import {createHash} from 'node:crypto';
import {parseEnvelope,requireDPath} from './probe.js';
import {compareExportedSchematicToPlan} from './schematic-readback.js';

async function readBounded(path:string):Promise<string>{
 const h=await open(path,'r');
 try{
  const max=4*1024*1024,st=await h.stat();
  if(!st.isFile()||st.size>max)throw new Error('Input must be a regular file of at most 4 MiB');
  const bytes=Buffer.alloc(max+1);let n=0;
  while(n<bytes.length){const r=await h.read(bytes,n,bytes.length-n,null);if(!r.bytesRead)break;n+=r.bytesRead;}
  if(n>max)throw new Error('Input grew beyond limit');
  return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes.subarray(0,n));
 }finally{await h.close();}
}
async function main():Promise<void>{
 const args=process.argv.slice(2),opts=new Map<string,string>();
 if(args.length===1&&args[0]==='--help'){console.log('node build/schematic-export-check-cli.js --plan D:/plan.json --enet D:/captured.enet --output D:/new-report.json');return;}
 for(let i=0;i<args.length;i+=2){const k=args[i],v=args[i+1];if(!k||!['--plan','--enet','--output'].includes(k)||!v||opts.has(k))throw new Error('Explicit unique plan/enet/output required');opts.set(k,v);}
 if(opts.size!==3)throw new Error('Explicit plan/enet/output required');
 requireDPath(process.cwd());
 for(const key of ['TEMP','TMP']){if(!process.env[key])throw new Error('Load scripts/project-env.ps1 first');requireDPath(await realpath(process.env[key]!));}
 const planPath=requireDPath(await realpath(requireDPath(opts.get('--plan')!))),enetPath=requireDPath(await realpath(requireDPath(opts.get('--enet')!)));
 const output=requireDPath(opts.get('--output')!);requireDPath(await realpath(win32.dirname(output)));
 try{await lstat(output);throw new Error('Output already exists');}catch(e){if(!(e instanceof Error)||!('code'in e)||e.code!=='ENOENT')throw e;}
 const planText=await readBounded(planPath),enetText=await readBounded(enetPath);
 JSON.parse(planText);
 const comparison=compareExportedSchematicToPlan(enetText,parseEnvelope('{"ok":true,"value":'+planText+'}'));
 const report={schema_version:1,kind:'jlceda-schematic-export-check',inputs:{plan:{path:planPath,sha256:createHash('sha256').update(planText).digest('hex')},enet:{path:enetPath,sha256:createHash('sha256').update(enetText).digest('hex')}},comparison};
 const h=await open(output,'wx');try{await h.writeFile(JSON.stringify(report,null,2)+'\n','utf8');await h.sync();}finally{await h.close();}
 console.log(JSON.stringify({output,state:comparison.state}));
 if(comparison.state!=='matching-candidate')process.exitCode=1;
}
main().catch((e:unknown)=>{console.error(JSON.stringify({error:e instanceof Error?e.message:String(e)}));process.exitCode=1;});
