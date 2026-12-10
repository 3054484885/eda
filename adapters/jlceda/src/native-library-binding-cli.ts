import {open,realpath} from 'node:fs/promises';
import {requireDPath} from './probe.js';
import {inspectNativeLibraryBinding} from './native-library-binding.js';

async function main(){
  const args=process.argv.slice(2),opts=new Map<string,string>();
  if(args.length===1&&args[0]==='--help'){console.log('node build/native-library-binding-cli.js --input D:/source.epru --page-uuid PAGE --component-id COMPONENT [--scalar-context flat-base-local-library-assumption-v1]');return;}
  for(let i=0;i<args.length;i+=2){const key=args[i],value=args[i+1];if(!key||!['--input','--page-uuid','--component-id','--scalar-context'].includes(key)||!value||opts.has(key))throw new Error('Unknown, duplicate or missing option');opts.set(key,value);}
  if(!['--input','--page-uuid','--component-id'].every(key=>opts.has(key)))throw new Error('Explicit input, page and component required');
  requireDPath(process.cwd());
  for(const key of ['TEMP','TMP'])requireDPath(await realpath(process.env[key]??''));
  const file=await open(requireDPath(await realpath(requireDPath(opts.get('--input')!))),'r'),max=4*1024*1024;
  let source:string;
  try{
    const stat=await file.stat();if(!stat.isFile()||stat.size>max)throw new Error('Regular source within 4 MiB required');
    const bytes=Buffer.alloc(max+1);let length=0;
    while(length<bytes.length){const read=await file.read(bytes,length,bytes.length-length,null);if(!read.bytesRead)break;length+=read.bytesRead;}
    if(length>max)throw new Error('Source grew beyond 4 MiB');
    source=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes.subarray(0,length));
  }finally{await file.close();}
  console.log(JSON.stringify(inspectNativeLibraryBinding(source,opts.get('--page-uuid')!,opts.get('--component-id')!,opts.get('--scalar-context'))));
}
main().catch((error:unknown)=>{console.error(JSON.stringify({error:error instanceof Error?error.message:String(error)}));process.exitCode=1;});
