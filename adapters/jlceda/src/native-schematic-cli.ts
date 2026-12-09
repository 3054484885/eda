/** Offline source observation only. No host launch, path traversal from source, or project write. */
import {open,realpath} from 'node:fs/promises';
import {requireDPath} from './probe.js';
import {inspectNativeSchematic} from './native-schematic-inventory.js';

async function main():Promise<void> {
  const args=process.argv.slice(2);
  if(args.length!==2||args[0]!=='--input'||!args[1])throw new Error('Explicit --input required');
  requireDPath(process.cwd());
  for(const name of ['TEMP','TMP']){
    if(!process.env[name])throw new Error('Load scripts/project-env.ps1 first');
    requireDPath(await realpath(process.env[name]!));
  }
  const input=requireDPath(await realpath(requireDPath(args[1]))),limit=4*1024*1024;
  const file=await open(input,'r');let source:string;
  try {
    const stat=await file.stat();
    if(!stat.isFile()||stat.size>limit)throw new Error('Source must be a regular file within 4 MiB');
    const bytes=Buffer.alloc(limit+1);let length=0;
    while(length<bytes.length){const read=await file.read(bytes,length,bytes.length-length,null);if(!read.bytesRead)break;length+=read.bytesRead;}
    if(length>limit)throw new Error('Source grew beyond 4 MiB');
    // Preserve BOM in the source identity; malformed UTF8 must never be replaced silently.
    source=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes.subarray(0,length));
  }finally{await file.close();}
  console.log(JSON.stringify(inspectNativeSchematic(source)));
}
main().catch((error:unknown)=>{console.error(JSON.stringify({error:error instanceof Error?error.message:String(error)}));process.exitCode=1;});
