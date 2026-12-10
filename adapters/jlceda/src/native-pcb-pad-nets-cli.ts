import {open,realpath,lstat} from 'node:fs/promises';
import {win32} from 'node:path';
import {requireDPath} from './probe.js';
import {inspectNativePcbPadNets} from './native-pcb-pad-nets.js';
import {inspectNativePcbPadCoverage} from './native-pcb-pad-coverage.js';

async function main(){
 const rawArgs=process.argv.slice(2),coverage=rawArgs.includes('--with-footprint-coverage');
 if(rawArgs.filter(a=>a==='--with-footprint-coverage').length>1)throw new Error('Duplicate coverage flag');
 const args=rawArgs.filter(a=>a!=='--with-footprint-coverage'),opts=new Map<string,string>();
 if(args.length===1&&args[0]==='--help'){console.log('--input D:/source.epcb2 --pcb-uuid <exact-id> --output D:/new-report.json [--with-footprint-coverage]');return;}
 for(let i=0;i<args.length;i+=2){const key=args[i],value=args[i+1];
  if(!key||!['--input','--output','--pcb-uuid'].includes(key)||!value||opts.has(key))throw new Error('Unknown, duplicate or missing option');opts.set(key,value);}
 if(opts.size!==3)throw new Error('Explicit input, output and PCB UUID required');
 const input=requireDPath(await realpath(requireDPath(opts.get('--input')!))),output=requireDPath(opts.get('--output')!);
 requireDPath(await realpath(win32.dirname(output)));
 try{await lstat(output);throw new Error('Output already exists');}catch(e){if(!(e instanceof Error)||!('code'in e)||e.code!=='ENOENT')throw e;}
 const handle=await open(input,'r');let source:string;
 try{
  const info=await handle.stat(),max=4*1024*1024;
  if(!info.isFile()||info.size>max)throw new Error('Regular input at most 4 MiB required');
  const bytes=Buffer.alloc(max+1);let length=0;
  while(length<bytes.length){const r=await handle.read(bytes,length,bytes.length-length,null);if(!r.bytesRead)break;length+=r.bytesRead;}
  if(length>max)throw new Error('Input grew beyond budget');
  source=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes.subarray(0,length));
 }finally{await handle.close();}
 const report=coverage?inspectNativePcbPadCoverage(source,opts.get('--pcb-uuid')!):inspectNativePcbPadNets(source,opts.get('--pcb-uuid')!),target=await open(output,'wx');
 try{await target.writeFile(JSON.stringify(report,null,2)+'\n','utf8');}finally{await target.close();}
 console.log(JSON.stringify({output,source_sha256:report.source_sha256,counts:report.counts}));
}
main().catch((e:unknown)=>{console.error(JSON.stringify({error:e instanceof Error?e.message:String(e)}));process.exitCode=1;});
