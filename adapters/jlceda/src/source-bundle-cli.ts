import { open,realpath } from 'node:fs/promises';
import { basename,dirname,resolve } from 'node:path';
import { requireDPath } from './probe.js';
import { within } from './source-preflight.js';
import { observeBundle } from './source-bundle.js';
import { observeCorrespondence } from './source-correspondence.js';
import { readSourceInput,recheckSourceInput } from './source-input.js';
import type { SourceEnetProfile } from './source-netlist.js';

async function main() {
  const args=process.argv.slice(2),options=new Map<string,string>();
  if(args.length===1&&args[0]==='--help') {console.log('node build/source-bundle-cli.js --input D:/sources/project.epru --output D:/reports/new.json [--analysis correspondence | --analysis devices | --analysis netlist --enet D:/export.enet --board exact-board-uuid [--enet-profile strict-v1|observed-v2]]');return;}
  for(let i=0;i<args.length;i+=2) {
    const k=args[i],v=args[i+1];
    if(!k||!['--input','--output','--analysis','--enet','--board','--enet-profile'].includes(k)||!v||options.has(k)) throw new Error('Invalid/duplicate option');
    options.set(k,v);
  }
  const analysis=options.get('--analysis');
  const profile=options.get('--enet-profile')??'strict-v1';
  if(!['strict-v1','observed-v2'].includes(profile)||(options.has('--enet-profile')&&analysis!=='netlist')) throw new Error('Explicit ENET profile allowed only for netlist analysis');
  if(analysis!==undefined&&!['correspondence','netlist','devices'].includes(analysis)) throw new Error('Unsupported analysis');
  if(analysis==='netlist'?(!options.has('--enet')||!options.has('--board')):(options.has('--enet')||options.has('--board'))) throw new Error('ENET and board required only for netlist analysis');
  requireDPath(await realpath(process.cwd()));
  for(const k of ['TEMP','TMP']) requireDPath(await realpath(requireDPath(process.env[k]??'')));
  const source=await readSourceInput(options.get('--input')??'',16*1024*1024);
  const target=requireDPath(options.get('--output')??'');
  const output=requireDPath(resolve(requireDPath(await realpath(dirname(target))),basename(target)));
  if(within(dirname(source.path),output)) throw new Error('Output must be outside source directory');
  const project=observeBundle(basename(source.path),source.bytes);
  const exported=analysis==='netlist'?await readSourceInput(options.get('--enet')!,4*1024*1024):null;
  const report=exported?(await import('./source-netlist.js')).observeNetlistBinding(project,exported.bytes,options.get('--board')!,profile as SourceEnetProfile):
    analysis==='devices'?(await import('./source-device.js')).observeDevices(project):analysis==='correspondence'?observeCorrespondence(project):project;
  await recheckSourceInput(source);
  if(exported) await recheckSourceInput(exported);
  const handle=await open(output,'wx');
  try {await handle.writeFile(JSON.stringify(report)+'\n');} finally {await handle.close();}
  console.log(JSON.stringify({output,summary:report.summary}));
}
main().catch((e:unknown)=>{console.error(JSON.stringify({error:e instanceof Error?e.message:String(e)}));process.exitCode=1;});
