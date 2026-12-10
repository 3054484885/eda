import {open,realpath,lstat} from 'node:fs/promises';
import {win32} from 'node:path';
import {requireDPath} from './probe.js';
import {compareNativeSchPcb} from './native-sch-pcb-correspondence.js';
import {compareNativeWirePcb} from './native-wire-endpoints.js';
async function readSource(path:string){
 const handle=await open(requireDPath(await realpath(requireDPath(path))),'r'),max=4*1024*1024;
 try{
  const info=await handle.stat();if(!info.isFile()||info.size>max)throw new Error('Regular input at most 4 MiB required');
  const bytes=Buffer.alloc(max+1);let length=0;
  while(length<bytes.length){const r=await handle.read(bytes,length,bytes.length-length,null);if(!r.bytesRead)break;length+=r.bytesRead;}
  if(length>max)throw new Error('Input grew beyond budget');
  return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes.subarray(0,length));
 }finally{await handle.close();}
}
async function main(){
 const args=process.argv.slice(2),opts=new Map<string,string>();
 if(args.length===1&&args[0]==='--help'){console.log('--schematic D:/source.esch2 --pcb D:/source.epcb2 --page-uuid <exact-id> --pcb-uuid <exact-id> --output D:/new-report.json [--endpoint-kernel D:/eda_endpoint_cli.exe]');return;}
 for(let i=0;i<args.length;i+=2){const key=args[i],value=args[i+1];if(!key||!['--schematic','--pcb','--page-uuid','--pcb-uuid','--output','--endpoint-kernel'].includes(key)||!value||opts.has(key))throw new Error('Unknown, duplicate or missing option');opts.set(key,value);}
 if(!['--schematic','--pcb','--page-uuid','--pcb-uuid','--output'].every(k=>opts.has(k)))throw new Error('Explicit source paths and document identities required');
 const output=requireDPath(opts.get('--output')!);requireDPath(await realpath(win32.dirname(output)));
 try{await lstat(output);throw new Error('Output already exists');}catch(e){if(!(e instanceof Error)||!('code'in e)||e.code!=='ENOENT')throw e;}
 const sch=await readSource(opts.get('--schematic')!),pcb=await readSource(opts.get('--pcb')!);
 const report=opts.has('--endpoint-kernel')?compareNativeWirePcb(sch,pcb,opts.get('--page-uuid')!,opts.get('--pcb-uuid')!,opts.get('--endpoint-kernel')!):compareNativeSchPcb(sch,pcb,opts.get('--page-uuid')!,opts.get('--pcb-uuid')!);
 const serialized=JSON.stringify(report,null,2)+'\n';if(Buffer.byteLength(serialized)>64*1024*1024)throw new Error('Report exceeds 64 MiB');
 const target=await open(output,'wx');try{await target.writeFile(serialized,'utf8');}finally{await target.close();}
 console.log(JSON.stringify({output,counts:report.counts,project_synchronization:report.project_synchronization,design_use:report.design_use}));
}
main().catch((e:unknown)=>{console.error(JSON.stringify({error:e instanceof Error?e.message:String(e)}));process.exitCode=1;});
