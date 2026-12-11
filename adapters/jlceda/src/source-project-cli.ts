import { open,lstat,readdir,realpath } from 'node:fs/promises';
import { basename,dirname,join,relative,resolve,sep } from 'node:path';
import { requireDPath } from './probe.js';
import { within } from './source-preflight.js';
import { observeProject } from './source-project.js';
import { observeCorrespondence } from './source-correspondence.js';

async function readExport(requested:string) {
  requireDPath(requested);
  if((await lstat(requested)).isSymbolicLink()) throw new Error('ENET symlink unsupported');
  const path=requireDPath(await realpath(requested)),handle=await open(path,'r');
  try {
    const before=await handle.stat();
    if(!before.isFile()||before.size<1||before.size>4*1024*1024) throw new Error('ENET source must be 1..4 MiB');
    const chunks:Buffer[]=[];let length=0;
    while(length<=before.size) {
      const chunk=Buffer.alloc(Math.min(65536,before.size+1-length));
      const {bytesRead}=await handle.read(chunk,0,chunk.length,null);
      if(!bytesRead) break;
      chunks.push(chunk.subarray(0,bytesRead));length+=bytesRead;
    }
    const after=await handle.stat();
    if(length!==before.size||after.size!==before.size||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs) throw new Error('ENET changed during read');
    return {path,bytes:Buffer.concat(chunks,length)};
  } finally {await handle.close();}
}

async function inventory(root:string) {
  const files=new Map<string,Buffer>();let total=0,entries=0;
  async function visit(directory:string):Promise<void> {
    for(const entry of await readdir(directory,{withFileTypes:true})) {
      if(++entries>1024) throw new Error('Project entry limit exceeded');
      const path=join(directory,entry.name),stat=await lstat(path);
      if(stat.isSymbolicLink()) throw new Error('Project symlink/junction unsupported');
      const actual=requireDPath(await realpath(path));
      if(!within(root,actual)) throw new Error('Project entry escaped root');
      if(stat.isDirectory()) {await visit(path);continue;}
      if(!stat.isFile()||stat.size>16*1024*1024||files.size>=512||(total+=stat.size)>128*1024*1024) throw new Error('Project file/byte limit exceeded');
      const handle=await open(path,'r');
      try {
        const before=await handle.stat();
        if(!before.isFile()||before.size!==stat.size) throw new Error('Project file changed before read');
        const bytes=Buffer.alloc(before.size+1);let offset=0;
        while(offset<bytes.length) {
          const result=await handle.read(bytes,offset,bytes.length-offset,offset);
          if(result.bytesRead===0) break;offset+=result.bytesRead;
        }
        const after=await handle.stat();
        if(offset!==before.size||before.size!==after.size||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs) throw new Error('Project file changed during read');
        files.set(relative(root,path).split(sep).join('/'),bytes.subarray(0,offset));
      } finally {await handle.close();}
    }
  }
  await visit(root);return files;
}
async function main() {
  const args=process.argv.slice(2),options=new Map<string,string>();
  if(args.length===1&&args[0]==='--help') {console.log('node build/source-project-cli.js --manifest D:/project/name.eprj3 --output D:/reports/new.json [--analysis correspondence | --analysis netlist --enet D:/export.enet --board exact-board-uuid]');return;}
  for(let i=0;i<args.length;i+=2) {
    const k=args[i],v=args[i+1];
    if(!k||!['--manifest','--output','--analysis','--enet','--board'].includes(k)||!v||options.has(k)) throw new Error('Invalid/duplicate option');options.set(k,v);
  }
  const analysis=options.get('--analysis');
  if(analysis!==undefined&&!['correspondence','netlist'].includes(analysis)) throw new Error('Unsupported analysis');
  if(analysis==='netlist'?(!options.has('--enet')||!options.has('--board')):(options.has('--enet')||options.has('--board'))) throw new Error('ENET and board required only for netlist analysis');
  requireDPath(await realpath(process.cwd()));
  for(const k of ['TEMP','TMP']) requireDPath(await realpath(requireDPath(process.env[k]??'')));
  const requested=requireDPath(options.get('--manifest')??'');
  if((await lstat(requested)).isSymbolicLink()) throw new Error('Manifest symlink unsupported');
  const manifest=requireDPath(await realpath(requested)),root=dirname(manifest);
  const target=requireDPath(options.get('--output')??'');
  const output=requireDPath(resolve(requireDPath(await realpath(dirname(target))),basename(target)));
  if(within(root,output)) throw new Error('Output must be outside project root');
  const files=await inventory(root),project=observeProject(basename(manifest),files);
  const exported=analysis==='netlist'?await readExport(options.get('--enet')!):null;
  const report=exported?(await import('./source-netlist.js')).observeNetlistBinding(project,exported.bytes,options.get('--board')!):
    analysis==='correspondence'?observeCorrespondence(project):project;
  const after=await inventory(root);
  if(files.size!==after.size||[...files].some(([p,b])=>!after.get(p)?.equals(b))) throw new Error('Project inventory changed during observation');
  if(exported) {
    const checked=await readExport(options.get('--enet')!);
    if(checked.path!==exported.path||!checked.bytes.equals(exported.bytes)) throw new Error('ENET changed during observation');
  }
  const handle=await open(output,'wx');
  try {await handle.writeFile(JSON.stringify(report,null,2)+'\n');} finally {await handle.close();}
  console.log(JSON.stringify({output,summary:report.summary}));
}
main().catch((e:unknown)=>{console.error(JSON.stringify({error:e instanceof Error?e.message:String(e)}));process.exitCode=1;});
