import { closeSync, openSync, writeFileSync } from 'node:fs';
import { open,realpath } from 'node:fs/promises';
import { win32 } from 'node:path';
import { parseEnvelope,requireDPath } from './probe.js';
import {validateSchematicSourcePlan} from './schematic-source.js';
import { checkSchematicRequest, observeSchematic,observeGeneratedSchematic } from './schematic.js';

async function main(): Promise<void> {
  const args=process.argv.slice(2),options=new Map<string,string>();
  if(args.length===1&&args[0]==='--help') {
    console.log('node build/schematic-cli.js --cli D:/path/lceda-pro.exe --output D:/new.json --session ID --project-uuid UUID --page-uuid UUID --cli-version EXACT [--timeout-ms 15000] [--plan D:/generated-plan.json]');return;
  }
  for(let i=0;i<args.length;i+=2) {
    const key=args[i],value=args[i+1];
    if(!key||!['--cli','--output','--session','--project-uuid','--page-uuid','--cli-version','--timeout-ms','--plan'].includes(key)||!value||options.has(key))throw new Error('Unknown, duplicate or missing option');
    options.set(key,value);
  }
  const request={session:options.get('--session')??'',project_uuid:options.get('--project-uuid')??'',page_uuid:options.get('--page-uuid')??'',cli_version:options.get('--cli-version')??''};
  checkSchematicRequest(request);
  const binary=requireDPath(await realpath(requireDPath(options.get('--cli')??''))),output=requireDPath(options.get('--output')??'');
  requireDPath(await realpath(win32.dirname(output)));
  const timeout=options.get('--timeout-ms')??'15000';
  if(!/^[0-9]+$/.test(timeout)||!Number.isSafeInteger(Number(timeout))||Number(timeout)<100||Number(timeout)>30000)throw new Error('Invalid timeout-ms');
  let plan:unknown;
  if(options.has('--plan')){
    requireDPath(process.cwd());
    for(const key of ['TEMP','TMP']){if(!process.env[key])throw new Error('Load scripts/project-env.ps1 first');requireDPath(await realpath(process.env[key]!));}
    const path=requireDPath(await realpath(requireDPath(options.get('--plan')!))),h=await open(path,'r');
    try{
      const max=4*1024*1024,st=await h.stat();if(!st.isFile()||st.size>max)throw new Error('Plan exceeds 4 MiB or is not regular');
      const bytes=Buffer.alloc(max+1);let n=0;while(n<bytes.length){const r=await h.read(bytes,n,bytes.length-n,null);if(!r.bytesRead)break;n+=r.bytesRead;}
      if(n>max)throw new Error('Plan grew beyond limit');
      const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes.subarray(0,n));
      JSON.parse(text);plan=validateSchematicSourcePlan(parseEnvelope('{"ok":true,"value":'+text+'}'));
    }finally{await h.close();}
  }
  const fd=openSync(output,'wx');
  try {
    const report=options.has('--plan')?await observeGeneratedSchematic(binary,request,plan,Number(timeout)):await observeSchematic(binary,request,Number(timeout));writeFileSync(fd,JSON.stringify(report,null,2)+'\n','utf8');
    console.log(JSON.stringify({output,state:report.state,error:report.error,summary:'summary' in report?report.summary:null}));if(report.state!=='observed'&&report.state!=='matching-candidate')process.exitCode=1;
  } finally {closeSync(fd);}
}
main().catch((e:unknown)=>{console.error(JSON.stringify({error:e instanceof Error?e.message:String(e)}));process.exitCode=1;});
