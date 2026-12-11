import { open, realpath } from 'node:fs/promises';
import { basename,dirname,resolve } from 'node:path';
import { requireDPath } from './probe.js';
import { normalizeEnetV2, ENET_V2_MAX_BYTES } from './enet-v2.js';
import { readSourceInput,recheckSourceInput } from './source-input.js';

async function main():Promise<void> {
  const args=process.argv.slice(2),options=new Map<string,string>();
  if(args.length===1&&args[0]==='--help'){console.log('node build/enet-v2-cli.js --input D:/source.enet --output D:/new-observed-v2-report.json');return;}
  for(let i=0;i<args.length;i+=2) {
    const key=args[i],value=args[i+1];
    if(!key||!['--input','--output'].includes(key)||!value||options.has(key))throw new Error('Unknown, duplicate or missing option');
    options.set(key,value);
  }
  if(options.size!==2)throw new Error('Explicit input and output are required');
  requireDPath(await realpath(process.cwd()));
  for(const key of ['TEMP','TMP'])requireDPath(await realpath(requireDPath(process.env[key]??'')));
  const source=await readSourceInput(options.get('--input')!,ENET_V2_MAX_BYTES);
  const requested=requireDPath(options.get('--output')!);
  const output=requireDPath(resolve(requireDPath(await realpath(dirname(requested))),basename(requested)));
  const sourceText=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(source.bytes);
  const report=normalizeEnetV2(sourceText);
  await recheckSourceInput(source);
  const target=await open(output,'wx');
  try{await target.writeFile(JSON.stringify(report,null,2)+'\n','utf8');}finally{await target.close();}
  console.log(JSON.stringify({output,state:report.state,error:report.error,summary:report.graph?.summary??null}));
  if(report.state!=='normalized')process.exitCode=1;
}
main().catch((e:unknown)=>{console.error(JSON.stringify({error:e instanceof Error?e.message:String(e)}));process.exitCode=1;});
