import {open,realpath,lstat} from 'node:fs/promises';
import {win32} from 'node:path';
import {requireDPath} from './probe.js';
import {compareNativeEnet} from './native-enet-correspondence.js';

async function readSource(path:string):Promise<string>{
  const input=requireDPath(await realpath(requireDPath(path))),handle=await open(input,'r'),max=4*1024*1024;
  try{
    const info=await handle.stat();if(!info.isFile()||info.size>max)throw new Error('Input must be a regular file of at most 4 MiB');
    const buffer=Buffer.alloc(max+1);let length=0;
    while(length<buffer.length){const {bytesRead}=await handle.read(buffer,length,buffer.length-length,null);if(!bytesRead)break;length+=bytesRead;}
    if(length>max)throw new Error('Input grew beyond 4 MiB');
    return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(buffer.subarray(0,length));
  }finally{await handle.close();}
}
async function main():Promise<void>{
  const args=process.argv.slice(2),options=new Map<string,string>();
  if(args.length===1&&args[0]==='--help'){console.log('node build/native-enet-correspondence-cli.js --native D:/source.epru --enet D:/source.enet --output D:/new-comparison.json');return;}
  for(let i=0;i<args.length;i+=2){const key=args[i],value=args[i+1];if(!key||!['--native','--enet','--output'].includes(key)||!value||options.has(key))throw new Error('Unknown, duplicate or missing option');options.set(key,value);}
  if(options.size!==3)throw new Error('Explicit native, ENET and output paths required');
  const output=requireDPath(options.get('--output')!);requireDPath(await realpath(win32.dirname(output)));
  try{await lstat(output);throw new Error('Output already exists');}catch(e){if(!(e instanceof Error)||!('code'in e)||e.code!=='ENOENT')throw e;}
  const report=compareNativeEnet(await readSource(options.get('--native')!),await readSource(options.get('--enet')!)),target=await open(output,'wx');
  try{await target.writeFile(JSON.stringify(report,null,2)+'\n','utf8');}finally{await target.close();}
  console.log(JSON.stringify({output,summary:report.summary,project_synchronization:report.project_synchronization,design_use:report.design_use}));
}
main().catch((e:unknown)=>{console.error(JSON.stringify({error:e instanceof Error?e.message:String(e)}));process.exitCode=1;});
