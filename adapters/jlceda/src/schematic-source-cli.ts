import {open,realpath,lstat} from 'node:fs/promises';
import {win32} from 'node:path';
import {requireDPath,parseEnvelope} from './probe.js';
import {generateSchematicSource} from './schematic-source.js';

async function main():Promise<void>{
  const args=process.argv.slice(2),options=new Map<string,string>();
  if(args.length===1&&args[0]==='--help'){console.log('node build/schematic-source-cli.js --input D:/plan.json --output D:/new-source.esch2');return;}
  for(let i=0;i<args.length;i+=2){const key=args[i],value=args[i+1];if(!key||!['--input','--output'].includes(key)||!value||options.has(key))throw new Error('Unknown, duplicate or missing option');options.set(key,value);}
  if(options.size!==2)throw new Error('Explicit input and output required');
  const input=requireDPath(await realpath(requireDPath(options.get('--input')!))),output=requireDPath(options.get('--output')!);
  requireDPath(await realpath(win32.dirname(output)));
  try{await lstat(output);throw new Error('Output already exists');}catch(e){if(!(e instanceof Error)||!('code'in e)||e.code!=='ENOENT')throw e;}
  const handle=await open(input,'r');let source:string;
  try{const max=1024*1024,stat=await handle.stat();if(!stat.isFile()||stat.size>max)throw new Error('Input must be a regular file of at most 1 MiB');const bytes=Buffer.alloc(max+1);let length=0;while(length<bytes.length){const result=await handle.read(bytes,length,bytes.length-length,null);if(!result.bytesRead)break;length+=result.bytesRead;}if(length>max)throw new Error('Input grew beyond limit');source=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes.subarray(0,length));}finally{await handle.close();}
  JSON.parse(source); // Prevent sibling injection before wrapping for the shared duplicate-key parser.
  const value=parseEnvelope('{"ok":true,"value":'+source+'}');
  const result=generateSchematicSource(value),target=await open(output,'wx');
  try{await target.writeFile(result.source,'utf8');await target.sync();}finally{await target.close();}
  console.log(JSON.stringify({output,state:result.state,summary:result.summary,host_verification:result.host_verification,electrical_verification:result.electrical_verification,format_validation:'not-run'}));
}
main().catch((e:unknown)=>{console.error(JSON.stringify({error:e instanceof Error?e.message:String(e)}));process.exitCode=1;});
