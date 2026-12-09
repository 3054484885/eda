import {open,realpath,lstat} from 'node:fs/promises';
import {win32} from 'node:path';
import {requireDPath} from './probe.js';
import {inspectNativeStaticArchiveV2,NATIVE_STATIC_V2_LIMITS} from './native-static-archive-v2.js';

async function main():Promise<void> {
  const args=process.argv.slice(2),options=new Map<string,string>();
  if(args.length===1&&args[0]==='--help'){console.log('node build/native-static-archive-v2-cli.js --input D:/source.epru --output D:/new-native-static-v2.json');return;}
  for(let i=0;i<args.length;i+=2){
    const key=args[i],value=args[i+1];
    if(!key||!['--input','--output'].includes(key)||!value||options.has(key))throw new Error('Unknown, duplicate or missing option');
    options.set(key,value);
  }
  if(options.size!==2)throw new Error('Explicit input and output are required');
  const input=requireDPath(await realpath(requireDPath(options.get('--input')!))),output=requireDPath(options.get('--output')!);
  requireDPath(await realpath(win32.dirname(output)));
  try{await lstat(output);throw new Error('Output already exists');}catch(e){if(!(e instanceof Error)||!('code'in e)||e.code!=='ENOENT')throw e;}
  const handle=await open(input,'r');let source:string;
  try{
    const info=await handle.stat(),max=NATIVE_STATIC_V2_LIMITS.max_source_bytes;
    if(!info.isFile()||info.size>max)throw new Error('Input must be a regular file of at most 4 MiB');
    const buffer=Buffer.alloc(max+1);let length=0;
    while(length<buffer.length){const {bytesRead}=await handle.read(buffer,length,buffer.length-length,null);if(!bytesRead)break;length+=bytesRead;}
    if(length>max)throw new Error('Input grew beyond 4 MiB');
    source=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(buffer.subarray(0,length));
  }finally{await handle.close();}
  const report=inspectNativeStaticArchiveV2(source),target=await open(output,'wx');
  try{await target.writeFile(JSON.stringify(report,null,2)+'\n','utf8');}finally{await target.close();}
  console.log(JSON.stringify({output,state:report.state,source_sha256:report.source_sha256,summary:report.summary}));
}
main().catch((e:unknown)=>{console.error(JSON.stringify({error:e instanceof Error?e.message:String(e)}));process.exitCode=1;});
