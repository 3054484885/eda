import { open, realpath, lstat } from 'node:fs/promises';
import { dirname, basename, resolve } from 'node:path';
import { requireDPath } from './probe.js';
import { within } from './source-preflight.js';
import { observeSource } from './source-snapshot.js';

async function main() {
  const args=process.argv.slice(2), options=new Map<string,string>();
  if (args.length===1&&args[0]==='--help') {
    console.log('node build/source-snapshot-cli.js --input D:/project/file.esch2 --output D:/reports/new.json'); return;
  }
  for(let i=0;i<args.length;i+=2) {
    const k=args[i],v=args[i+1];
    if(!k||!['--input','--output'].includes(k)||!v||options.has(k)) throw new Error('Invalid/duplicate option');
    options.set(k,v);
  }
  requireDPath(await realpath(process.cwd()));
  for(const k of ['TEMP','TMP']) requireDPath(await realpath(requireDPath(process.env[k]??'')));
  const inputPath=requireDPath(options.get('--input')??'');
  if((await lstat(inputPath)).isSymbolicLink()) throw new Error('Symlink input unsupported');
  const input=requireDPath(await realpath(inputPath));
  const requested=requireDPath(options.get('--output')??'');
  const output=requireDPath(resolve(requireDPath(await realpath(dirname(requested))),basename(requested)));
  if(within(dirname(input),output)) throw new Error('Output must be outside input directory');
  const file=await open(input,'r');
  let bytes: Buffer;
  try {
    const before=await file.stat();
    if(!before.isFile()||before.size<1||before.size>16*1024*1024) throw new Error('Bounded regular source required');
    bytes=Buffer.alloc(before.size+1);
    let offset=0;
    while(offset<bytes.length) {
      const read=await file.read(bytes,offset,bytes.length-offset,offset);
      if(read.bytesRead===0) break;
      offset+=read.bytesRead;
    }
    const after=await file.stat();
    if(offset!==before.size||before.size!==after.size||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs) throw new Error('Source changed during read');
    bytes=bytes.subarray(0,offset);
  } finally {await file.close();}
  const report=observeSource(bytes);
  const destination=await open(output,'wx');
  try {await destination.writeFile(JSON.stringify(report,null,2)+'\n');} finally {await destination.close();}
  console.log(JSON.stringify({output,source:report.source,summary:report.summary}));
}
main().catch((e:unknown)=>{console.error(JSON.stringify({error:e instanceof Error?e.message:String(e)}));process.exitCode=1;});
