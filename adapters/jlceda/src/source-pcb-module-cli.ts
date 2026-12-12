/** Private offline EPRU -> explicit PCB module source selection. No EDA writes. */
import {open,realpath} from 'node:fs/promises';
import {basename,dirname,resolve} from 'node:path';
import {requireDPath} from './probe.js';
import {observeBundle} from './source-bundle.js';
import {readSourceInput,recheckSourceInput} from './source-input.js';
import {extractPcbModule} from './source-pcb-module.js';

async function main(){
 const options=new Map<string,string>();
 const allowed=['--input','--pcb','--components','--output'];
 const args=process.argv.slice(2);
 if(args.length!==8)throw new Error('Required: --input EPRU --pcb UUID --components JSON_ARRAY --output FRESH_JSON');
 for(let i=0;i<args.length;i+=2){
  const k=args[i]!,v=args[i+1]!;
  if(!allowed.includes(k)||options.has(k)||!v)throw new Error('Invalid PCB selection CLI option');
  options.set(k,v);
 }
 requireDPath(await realpath(process.cwd()));
 for(const k of ['TEMP','TMP'])requireDPath(await realpath(requireDPath(process.env[k]??'')));
 const source=await readSourceInput(options.get('--input')!,16*1024*1024);
 const requested=requireDPath(options.get('--output')!);
 const output=requireDPath(resolve(requireDPath(await realpath(dirname(requested))),basename(requested)));
 const relative=output.toLowerCase(),sourceDir=dirname(source.path).toLowerCase();
 if(relative===source.path.toLowerCase()||relative.startsWith(sourceDir+'\\')||relative.startsWith(sourceDir+'/'))
  throw new Error('Output overlaps source directory');
 const report=extractPcbModule(observeBundle(basename(source.path),source.bytes),options.get('--pcb')!,
  JSON.parse(options.get('--components')!));
 await recheckSourceInput(source);
 const handle=await open(output,'wx');try{await handle.writeFile(JSON.stringify(report)+'\n');}finally{await handle.close();}
 console.log(JSON.stringify({output,summary:report.summary,reuse:report.reuse}));
}
main().catch((e:unknown)=>{console.error(JSON.stringify({error:e instanceof Error?e.message:String(e)}));process.exitCode=1;});
