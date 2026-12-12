import {open,lstat,readdir,realpath} from 'node:fs/promises';
import {join,relative,sep} from 'node:path';
import {requireDPath} from './probe.js';
import {within} from './source-preflight.js';
export async function inventory(root:string) {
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
