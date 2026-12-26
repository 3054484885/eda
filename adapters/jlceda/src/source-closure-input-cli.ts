import {lstat,open,realpath} from 'node:fs/promises';
import {basename,dirname,resolve} from 'node:path';
import {inventory} from './project-inventory.js';
import {requireDPath} from './probe.js';
import {within} from './source-preflight.js';
import {readSourceInput,recheckSourceInput} from './source-input.js';
import {observeProjectReadOnly} from './source-project.js';
import {observeCorrespondence} from './source-correspondence.js';
import {observeScopedNetlistBinding} from './source-netlist.js';
import {compileSourceClosureInput,validateSourceClosureInput} from './source-closure-input.js';

async function main(){
  const args=process.argv.slice(2),multi=new Map<string,string[]>();
  for(let i=0;i<args.length;i+=2){
    const k=args[i],v=args[i+1];
    if(!k||!v||!['--manifest','--output','--project-uuid','--board','--page','--enet','--unique-id','--snapshot-id','--revision'].includes(k))
      throw Error('Invalid source-closure option');
    const values=multi.get(k)??[];values.push(v);multi.set(k,values);
  }
  const one=(k:string)=>multi.get(k)?.[0];
  const manifestArg=one('--manifest'),outputArg=one('--output'),projectUuid=one('--project-uuid');
  const board=one('--board'),page=one('--page');
  if(!manifestArg||!outputArg||!projectUuid||!board||!page)throw Error('manifest, output, project UUID, board and page are required');
  requireDPath(await realpath(process.cwd()));
  const manifest=requireDPath(await realpath(manifestArg));
  if((await lstat(manifest)).isSymbolicLink()||!manifest.toLowerCase().endsWith('.eprj3'))throw Error('Manifest symlink or type unsupported');
  const root=requireDPath(dirname(manifest)),output=requireDPath(resolve(requireDPath(await realpath(dirname(outputArg))),basename(outputArg)));
  if(within(root,output))throw Error('Output must be outside project root');
  const files=await inventory(root);
  const project=observeProjectReadOnly(basename(manifest),files,{project_uuid:projectUuid});
  const correspondence=observeCorrespondence(project,'scoped-readonly');
  const enetPath=one('--enet');
  let enet:any;
  if(enetPath){
    const input=await readSourceInput(enetPath,4*1024*1024);
    const report=observeScopedNetlistBinding(project,input.bytes,board,page);
    await recheckSourceInput(input);
    enet={path:input.path,sha256:report.enet.source_sha256,bytes:input.bytes.length,project_uuid:projectUuid,page_uuid:page,scope:'one-emitted-enet-export',
      snapshot_id:project.revision_witness.source_snapshot_id,revision:one('--revision')??null};
  }
  const closureOptions:any={selected_board_uuid:board,selected_page_uuid:page,
    selected_unique_ids:multi.get('--unique-id')??[],evidence_refs:[manifest]};
  if(one('--snapshot-id'))closureOptions.snapshot_id=one('--snapshot-id');
  if(one('--revision'))closureOptions.revision=one('--revision');
  if(enet)closureOptions.enet=enet;
  const result=compileSourceClosureInput(project,correspondence,closureOptions);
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
