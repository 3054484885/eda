import { closeSync, openSync, writeFileSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { checkedOutput, sourcePreflight, type ToolKind } from './source-preflight.js';
import { requireDPath } from './probe.js';

async function main(): Promise<void> {
  const args=process.argv.slice(2);
  if (args.length===1 && args[0]==='--help') {
    console.log('node build/source-preflight-cli.js --kind installed-cli|format-skill --tool D:/tool.js --input D:/source --output D:/new-report.json [--timeout-ms 15000]');return;
  }
  const options=new Map<string,string>();
  for(let i=0;i<args.length;i+=2) {
    const key=args[i],value=args[i+1];
    if(!key||!['--kind','--tool','--input','--output','--timeout-ms'].includes(key)||!value||options.has(key)) throw new Error('Unknown/duplicate/missing option');
    options.set(key,value);
  }
  const kind=options.get('--kind');
  if(kind!=='installed-cli'&&kind!=='format-skill') throw new Error('Explicit supported --kind required');
  const tool=requireDPath(await realpath(requireDPath(options.get('--tool')??'')));
  const input=requireDPath(await realpath(requireDPath(options.get('--input')??'')));
  for(const name of ['TEMP','TMP']) requireDPath(await realpath(requireDPath(process.env[name]??'')));
  requireDPath(await realpath(process.cwd()));
  const output=await checkedOutput(tool,input,options.get('--output')??'');
  const literal=options.get('--timeout-ms');
  if(literal!==undefined&&!/^[0-9]+$/.test(literal)) throw new Error('Invalid timeout-ms');
  const timeoutMs=literal===undefined?15000:Number(literal);
  if(!Number.isSafeInteger(timeoutMs)||timeoutMs<100||timeoutMs>30000) throw new Error('Invalid timeout-ms range');
  const fd=openSync(output,'wx');
  try {
    const report=await sourcePreflight({kind:kind as ToolKind,tool,input,timeoutMs,onlyD:true});
    writeFileSync(fd,JSON.stringify(report,null,2)+'\n','utf8');
    console.log(JSON.stringify({output,summary:report.summary}));
    if(report.summary.state!=='completed'||report.summary.format_result!=='passed') process.exitCode=1;
  } finally {closeSync(fd);}
}
main().catch((e:unknown)=>{console.error(JSON.stringify({error:e instanceof Error?e.message:String(e)}));process.exitCode=1;});
