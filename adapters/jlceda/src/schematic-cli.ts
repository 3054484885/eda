import { closeSync, openSync, writeFileSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { win32 } from 'node:path';
import { requireDPath } from './probe.js';
import { checkSchematicRequest, observeSchematic } from './schematic.js';

async function main(): Promise<void> {
  const args=process.argv.slice(2),options=new Map<string,string>();
  if(args.length===1&&args[0]==='--help') {
    console.log('node build/schematic-cli.js --cli D:/path/lceda-pro.exe --output D:/new.json --session ID --project-uuid UUID --page-uuid UUID --cli-version EXACT [--timeout-ms 15000]');return;
  }
  for(let i=0;i<args.length;i+=2) {
    const key=args[i],value=args[i+1];
    if(!key||!['--cli','--output','--session','--project-uuid','--page-uuid','--cli-version','--timeout-ms'].includes(key)||!value||options.has(key))throw new Error('Unknown, duplicate or missing option');
    options.set(key,value);
  }
  const request={session:options.get('--session')??'',project_uuid:options.get('--project-uuid')??'',page_uuid:options.get('--page-uuid')??'',cli_version:options.get('--cli-version')??''};
  checkSchematicRequest(request);
  const binary=requireDPath(await realpath(requireDPath(options.get('--cli')??''))),output=requireDPath(options.get('--output')??'');
  requireDPath(await realpath(win32.dirname(output)));
  const timeout=options.get('--timeout-ms')??'15000';
  if(!/^[0-9]+$/.test(timeout)||!Number.isSafeInteger(Number(timeout))||Number(timeout)<100||Number(timeout)>30000)throw new Error('Invalid timeout-ms');
  const fd=openSync(output,'wx');
  try {
    const report=await observeSchematic(binary,request,Number(timeout));writeFileSync(fd,JSON.stringify(report,null,2)+'\n','utf8');
    console.log(JSON.stringify({output,state:report.state,error:report.error,summary:report.summary}));if(report.state!=='observed')process.exitCode=1;
  } finally {closeSync(fd);}
}
main().catch((e:unknown)=>{console.error(JSON.stringify({error:e instanceof Error?e.message:String(e)}));process.exitCode=1;});
