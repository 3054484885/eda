import {open,lstat,readdir,realpath} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {join,relative,sep} from 'node:path';
import {requireDPath} from './probe.js';
import {within} from './source-preflight.js';
import {DIAGNOSTIC_PCB_MAX_BYTES} from './source-snapshot.js';

/** The path is independently bound to the manifest by the diagnostic observer. */
export interface DiagnosticPcbFile { path:string; sha256:string }
export function validateDiagnosticPcbFile(file:DiagnosticPcbFile):void {
  if(!/^pcb\/[^/\\]+\.epcb2(?![\s\S])/.test(file.path)||!/^[0-9a-f]{64}(?![\s\S])/.test(file.sha256))
    throw new Error('Explicit diagnostic PCB path and digest required');
}

export function inventory(root:string) { return readInventory(root); }

export async function diagnosticPcbInventory(root:string, file:DiagnosticPcbFile) {
  validateDiagnosticPcbFile(file);
  const files=await readInventory(root,file.path);
  const pcb=files.get(file.path);
  if(!pcb?.length||createHash('sha256').update(pcb).digest('hex')!==file.sha256)
    throw new Error('Missing or mismatched pinned PCB bytes');
  return files;
}

async function readInventory(root:string, diagnosticPcbPath?:string) {
  const files=new Map<string,Buffer>();let total=0,entries=0;
  async function visit(directory:string):Promise<void> {
    for(const entry of await readdir(directory,{withFileTypes:true})) {
      if(++entries>1024) throw new Error('Project entry limit exceeded');
      const path=join(directory,entry.name),stat=await lstat(path);
      if(stat.isSymbolicLink()) throw new Error('Project symlink/junction unsupported');
      const actual=requireDPath(await realpath(path));
      if(!within(root,actual)) throw new Error('Project entry escaped root');
      if(stat.isDirectory()) {await visit(path);continue;}
      const name=relative(root,path).split(sep).join('/');
      const limit=name===diagnosticPcbPath?DIAGNOSTIC_PCB_MAX_BYTES:16*1024*1024;
      if(!stat.isFile()||stat.size>limit||files.size>=512||(total+=stat.size)>128*1024*1024) throw new Error('Project file/byte limit exceeded');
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
        files.set(name,bytes.subarray(0,offset));
      } finally {await handle.close();}
    }
  }
  await visit(root);return files;
}
