import { open,lstat,realpath } from 'node:fs/promises';
import { basename,dirname,resolve } from 'node:path';
import { diagnosticPcbInventory,inventory } from './project-inventory.js';
import { requireDPath } from './probe.js';
import { within } from './source-preflight.js';
import { observeProject,observeProjectReadOnly } from './source-project.js';
import { observeCorrespondence } from './source-correspondence.js';
import { readSourceInput,recheckSourceInput } from './source-input.js';
import type { SourceEnetProfile } from './source-netlist.js';

async function main() {
  const args=process.argv.slice(2),options=new Map<string,string>();
  if(args.length===1&&args[0]==='--help') {console.log('node build/source-project-cli.js --manifest D:/project/name.eprj3 --output D:/reports/new.json [--analysis simulation-scope | --analysis scoped-readonly | --analysis correspondence | --analysis devices | --analysis netlist --enet D:/export.enet --board exact-board-uuid [--enet-profile strict-v1|observed-v2] | --analysis scoped-netlist --enet D:/export.enet --board exact-board-uuid --source-document exact-sch-page-uuid | --analysis pcb-pad-declarations --pcb-path pcb/Board.epcb2 --pcb-sha256 exact-sha256]');return;}
  for(let i=0;i<args.length;i+=2) {
    const k=args[i],v=args[i+1];
    if(!k||!['--manifest','--output','--analysis','--enet','--board','--source-document','--enet-profile','--pcb-path','--pcb-sha256'].includes(k)||!v||options.has(k)) throw new Error('Invalid/duplicate option');options.set(k,v);
  }
  const analysis=options.get('--analysis');
  const profile=options.get('--enet-profile')??'strict-v1';
  if(!['strict-v1','observed-v2'].includes(profile)||(options.has('--enet-profile')&&!['netlist','scoped-netlist'].includes(analysis??''))) throw new Error('Explicit ENET profile allowed only for netlist analysis');
  if(analysis!==undefined&&!['simulation-scope','scoped-readonly','correspondence','netlist','scoped-netlist','devices','pcb-pad-declarations'].includes(analysis)) throw new Error('Unsupported analysis');
  const pcbPath=options.get('--pcb-path'),pcbSha=options.get('--pcb-sha256');
  const pcb=analysis==='pcb-pad-declarations'&&pcbPath&&pcbSha?{path:pcbPath,sha256:pcbSha}:null;
  if(analysis==='pcb-pad-declarations'?!pcb:pcbPath||pcbSha) throw new Error('PCB path and digest required only for pcb-pad-declarations');
  if(['netlist','scoped-netlist'].includes(analysis??'')?(!options.has('--enet')||!options.has('--board')):(options.has('--enet')||options.has('--board')||options.has('--source-document'))) throw new Error('ENET and board required only for netlist analyses');
  if(analysis==='scoped-netlist'?!options.has('--source-document'):options.has('--source-document')) throw new Error('Explicit source document required only for scoped-netlist analysis');
  requireDPath(await realpath(process.cwd()));
  for(const k of ['TEMP','TMP']) requireDPath(await realpath(requireDPath(process.env[k]??'')));
  const requested=requireDPath(options.get('--manifest')??'');
  if((await lstat(requested)).isSymbolicLink()) throw new Error('Manifest symlink unsupported');
  const manifest=requireDPath(await realpath(requested)),root=dirname(manifest);
  const target=requireDPath(options.get('--output')??'');
  const output=requireDPath(resolve(requireDPath(await realpath(dirname(target))),basename(target)));
  if(within(root,output)) throw new Error('Output must be outside project root');
  const readInventory=()=>pcb?diagnosticPcbInventory(root,pcb):inventory(root);
  const files=await readInventory(),name=basename(manifest);
  const exported=['netlist','scoped-netlist'].includes(analysis??'')?await readSourceInput(options.get('--enet')!,4*1024*1024):null;
  const report=await (async()=>{
    if(pcb)return (await import('./source-pcb-pad-diagnostic.js')).diagnosePcbPadDeclarations(name,files,pcb);
    if(analysis==='simulation-scope')return (await import('./simulation-scope.js')).auditSimulationScope(name,files);
    if(analysis==='scoped-readonly')return observeProjectReadOnly(name,files);
    if(analysis==='scoped-netlist'&&exported)return (await import('./source-netlist.js')).observeScopedNetlistBinding(
      observeProjectReadOnly(name,files),exported.bytes,options.get('--board')!,options.get('--source-document')!,profile as SourceEnetProfile);
    const project=observeProject(name,files);
    if(exported)return (await import('./source-netlist.js')).observeNetlistBinding(project,exported.bytes,options.get('--board')!,profile as SourceEnetProfile);
    if(analysis==='devices')return (await import('./source-device.js')).observeDevices(project);
    return analysis==='correspondence'?observeCorrespondence(project):project;
  })();
  const after=await readInventory();
  if(files.size!==after.size||[...files].some(([p,b])=>!after.get(p)?.equals(b))) throw new Error('Project inventory changed during observation');
  if(exported) await recheckSourceInput(exported);
  const handle=await open(output,'wx');
  try {await handle.writeFile(JSON.stringify(report,null,2)+'\n');} finally {await handle.close();}
  console.log(JSON.stringify({output,summary:report.summary}));
}
main().catch((e:unknown)=>{console.error(JSON.stringify({error:e instanceof Error?e.message:String(e)}));process.exitCode=1;});
