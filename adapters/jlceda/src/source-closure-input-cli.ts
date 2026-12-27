import {lstat,open,realpath} from 'node:fs/promises';
import {basename,dirname,resolve} from 'node:path';
import {inventory} from './project-inventory.js';
import {requireDPath} from './probe.js';
import {within} from './source-preflight.js';
import {readSourceInput,recheckSourceInput} from './source-input.js';
import {observeProjectReadOnly} from './source-project.js';
import {observeCorrespondence} from './source-correspondence.js';
import {observeScopedNetlistBinding} from './source-netlist.js';
import {compileObservedPageClosure,compileSourceClosureInput,validateSourceClosureInput} from './source-closure-input.js';

async function main(){
  const args=process.argv.slice(2),multi=new Map<string,string[]>();
  for(let i=0;i<args.length;i+=2){
    const k=args[i],v=args[i+1];
    if(!k||!v||!['--manifest','--output','--project-uuid','--board','--page','--enet','--unique-id','--snapshot-id','--revision','--enet-profile'].includes(k))
      throw Error('Invalid source-closure option');
    if(k!=='--unique-id'&&multi.has(k))throw Error('Duplicate option: '+k);
    const values=multi.get(k)??[];values.push(v);multi.set(k,values);
  }
  const one=(k:string)=>multi.get(k)?.[0];
  const manifestArg=one('--manifest'),outputArg=one('--output'),projectUuid=one('--project-uuid');
  const board=one('--board'),page=one('--page');
  if(!manifestArg||!outputArg||!projectUuid||!board||!page)throw Error('manifest, output, project UUID, board and page are required');
  requireDPath(await realpath(process.cwd()));
  const manifest=requireDPath(await realpath(manifestArg));
  if((await lstat(manifestArg)).isSymbolicLink()||!manifest.toLowerCase().endsWith('.eprj3'))throw Error('Manifest symlink or type unsupported');
  const root=requireDPath(dirname(manifest)),output=requireDPath(resolve(requireDPath(await realpath(dirname(outputArg))),basename(outputArg)));
  if(within(root,output))throw Error('Output must be outside project root');
  const profile=one('--enet-profile')??'strict-v1',enetPath=one('--enet');
  if(!['strict-v1','observed-v2','observed-v2-pcb'].includes(profile)||profile!=='strict-v1'&&!enetPath)
    throw Error('Use strict-v1, observed-v2 or observed-v2-pcb with an ENET file');
  const input=enetPath?await readSourceInput(enetPath,4*1024*1024):undefined;
  const files=await inventory(root);
  const project=observeProjectReadOnly(basename(manifest),files,{project_uuid:projectUuid,
    ...(input?{enet:{path:basename(dirname(input.path))+'/'+basename(input.path),bytes:input.bytes}}:{})});
  const ids=multi.get('--unique-id')??[];
  const result=profile!=='strict-v1'?compileObservedPageClosure(project,input!.bytes,board,page,ids,
    profile==='observed-v2-pcb'?'pcb-identity':'pages'):
    compileSourceClosureInput(project,observeCorrespondence(project,'scoped-readonly'),{
      selected_board_uuid:board,selected_page_uuid:page,selected_unique_ids:ids,evidence_refs:[manifest],
      ...(input?{enet:{sha256:observeScopedNetlistBinding(project,input.bytes,board,page).enet.source_sha256,
        bytes:input.bytes.length,project_uuid:projectUuid,page_uuid:page,snapshot_id:project.revision_witness.source_snapshot_id}}:{})
    });
  if(one('--snapshot-id')&&one('--snapshot-id')!==result.source_project.snapshot_id)throw Error('Source snapshot mismatch');
  if(one('--revision')&&one('--revision')!==result.source_project.revision)throw Error('Source revision mismatch');
  if(input)await recheckSourceInput(input);
  const after=await inventory(root);
  if(after.size!==files.size||[...files].some(([name,data])=>!after.get(name)?.equals(data)))
    throw Error('Source project changed during observation');
  validateSourceClosureInput(result);
  const handle=await open(output,'wx');
  try {
    await handle.writeFile(JSON.stringify(result,null,2)+String.fromCharCode(10),'utf8');
  } finally {
    await handle.close();
  }
  console.log(JSON.stringify({output,status:result.status,closure_id:result.closure_id,blockers:result.blockers.length}));
}
main().catch((error:unknown)=>{console.error(JSON.stringify({error:error instanceof Error?error.message:String(error)}));process.exitCode=1;});
