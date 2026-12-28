/** Stable bounded D-drive file reads; no parser or host side effects. */
import { lstat,open,realpath } from 'node:fs/promises';
import { requireDPath } from './probe.js';

export async function readSourceInput(requested:string,maximum:number) {
  if(!Number.isSafeInteger(maximum)||maximum<1||maximum>16*1024*1024) throw new Error('Invalid source byte limit');
  requireDPath(requested);
  if((await lstat(requested)).isSymbolicLink()) throw new Error('Source symlink unsupported');
  const path=requireDPath(await realpath(requested)),handle=await open(path,'r');
  try {
    const before=await handle.stat();
    if(!before.isFile()||before.size<1||before.size>maximum) throw new Error('Source outside byte limit');
    const bytes=Buffer.alloc(before.size);let length=0;
    while(length<bytes.length) {
      const {bytesRead}=await handle.read(bytes,length,bytes.length-length,length);
      if(!bytesRead) break;
      length+=bytesRead;
    }
    const trailing=length===bytes.length && (await handle.read(Buffer.alloc(1),0,1,length)).bytesRead!==0;
    const after=await handle.stat();
    if(trailing||length!==before.size||after.size!==before.size||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs) throw new Error('Source changed during read');
    return {requested,path,maximum,bytes};
  } finally {await handle.close();}
}
export async function recheckSourceInput(previous:Awaited<ReturnType<typeof readSourceInput>>) {
  const current=await readSourceInput(previous.requested,previous.maximum);
  if(current.path!==previous.path||!current.bytes.equals(previous.bytes)) throw new Error('Source changed during observation');
}
