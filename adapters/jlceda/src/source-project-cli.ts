import { open,lstat,realpath } from 'node:fs/promises';
import { basename,dirname,resolve } from 'node:path';
import { inventory } from './project-inventory.js';
import { requireDPath } from './probe.js';
import { within } from './source-preflight.js';
import { observeProject,observeProjectReadOnly } from './source-project.js';
import { observeCorrespondence } from './source-correspondence.js';
import { observePcbEnetProjection } from './pcb-enet-projection.js';
import { readSourceInput,recheckSourceInput } from './source-input.js';
import type { SourceEnetProfile } from './source-netlist.js';

async function main() {
  const args=process.argv.slice(2),options=new Map<string,string>();
  if(args.length===1&&args[0]==='--help') {console.log('node build/source-project-cli.js --manifest D:/project/name.eprj3 --output D:/reports/new.json [--analysis scoped-readonly | --analysis correspondence | --analysis devices | --analysis netlist --enet D:/export.enet --board exact-board-uuid [--enet-profile strict-v1|observed-v2] | --analysis scoped-netlist --enet D:/export.enet --board exact-board-uuid --source-document exact-sch-page-uuid | --analysis pcb-enet-projection --enet D:/pcb.enet --board exact-board-uuid --source-document exact-pcb-uuid --expected-project-id host-project-id]');return;}
  for(let i=0;i<args.length;i+=2) {
    const k=args[i],v=args[i+1];
    if(!k||!['--manifest','--output','--analysis','--enet','--board','--source-document','--enet-profile','--expected-project-id'].includes(k)||!v||options.has(k)) throw new Error('Invalid/duplicate option');options.set(k,v);
  }
  const analysis=options.get('--analysis');
  const profile=options.get('--enet-profile')??'strict-v1';
  const pcbProjection=analysis==='pcb-enet-projection';
  const readsEnet=pcbProjection||analysis==='scoped-netlist'||analysis==='netlist';
  const needsDocument=pcbProjection||analysis==='scoped-netlist';
  if(!['strict-v1','observed-v2'].includes(profile)||(options.has('--enet-profile')&&!['netlist','scoped-netlist'].includes(analysis??''))) throw new Error('Explicit ENET profile allowed only for netlist analysis');
  if(analysis!==undefined&&!['scoped-readonly','correspondence','netlist','scoped-netlist','pcb-enet-projection','devices'].includes(analysis)) throw new Error('Unsupported analysis');
  if(readsEnet?(!options.has('--enet')||!options.has('--board')):(options.has('--enet')||options.has('--board'))) throw new Error('ENET and board required only for netlist analyses');
  if(needsDocument!==options.has('--source-document')) throw new Error('Explicit source document required only for scoped ENET analysis');
  if(pcbProjection!==options.has('--expected-project-id')) throw new Error('Explicit expected project ID required only for PCB ENET projection');
  requireDPath(await realpath(process.cwd()));
  for(const k of ['TEMP','TMP']) requireDPath(await realpath(requireDPath(process.env[k]??'')));
  const requested=requireDPath(options.get('--manifest')??'');
  if((await lstat(requested)).isSymbolicLink()) throw new Error('Manifest symlink unsupported');
  const manifest=requireDPath(await realpath(requested)),root=dirname(manifest);
  const target=requireDPath(options.get('--output')??'');
  const output=requireDPath(resolve(requireDPath(await realpath(dirname(target))),basename(target)));
  if(within(root,output)) throw new Error('Output must be outside project root');
  const files=await inventory(root),project=analysis==='scoped-readonly'||needsDocument?null:observeProject(basename(manifest),files),scopedProject=needsDocument?observeProjectReadOnly(basename(manifest),files):null;
  const exported=readsEnet?await readSourceInput(options.get('--enet')!,4*1024*1024):null;
  const report=scopedProject&&exported&&pcbProjection?observePcbEnetProjection(scopedProject,exported.bytes,{
    board_uuid:options.get('--board')!,pcb_document_uuid:options.get('--source-document')!,project_uuid:options.get('--expected-project-id')!,
  }):scopedProject&&exported?(await import('./source-netlist.js')).observeScopedNetlistBinding(scopedProject,exported.bytes,options.get('--board')!,options.get('--source-document')!,profile as SourceEnetProfile):project===null?observeProjectReadOnly(basename(manifest),files):exported?(await import('./source-netlist.js')).observeNetlistBinding(project,exported.bytes,options.get('--board')!,profile as SourceEnetProfile):
    analysis==='devices'?(await import('./source-device.js')).observeDevices(project):analysis==='correspondence'?observeCorrespondence(project):project;
  const after=await inventory(root);
  if(files.size!==after.size||[...files].some(([p,b])=>!after.get(p)?.equals(b))) throw new Error('Project inventory changed during observation');
  if(exported) await recheckSourceInput(exported);
  const handle=await open(output,'wx');
  try {await handle.writeFile(JSON.stringify(report,null,2)+'\n');} finally {await handle.close();}
  console.log(JSON.stringify({output,summary:report.summary}));
}
main().catch((e:unknown)=>{console.error(JSON.stringify({error:e instanceof Error?e.message:String(e)}));process.exitCode=1;});
