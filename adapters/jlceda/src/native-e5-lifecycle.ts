import {spawn} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {parseStrictJson,requireDPath} from './probe.js';

const MAX_FRAME_BYTES=1024*1024;
const PHASE_TIMEOUT_MS=30_000;
const STOP_TIMEOUT_MS=5_000;
const PYTHON_CHECK=`
import json
import sys
from pathlib import Path
from build_e5_candidate_receipt import build_v2

root = Path(sys.argv[1])
for phase in ('before', 'after'):
    if sys.stdin.buffer.readline(16) != (phase + '\\n').encode('ascii'):
        raise SystemExit(2)
    receipt = build_v2(root/'writer'/'supervisor-result.json', root/'reader'/'supervisor-result.json',
                       root/'saved-snapshot'/'snapshot-seal.json', root/'writer'/'final-project-inventory.json')
    print(phase + ' ' + json.dumps(receipt, ensure_ascii=True, separators=(',', ':')), flush=True)
if sys.stdin.buffer.read(1):
    raise SystemExit(2)
`;

type Phase='before'|'after';
const rejectReadback=(reason:string)=>Error('Native E5 readback rejected: '+reason);
const object=(value:unknown):value is Record<string,unknown>=>value!==null&&typeof value==='object'&&!Array.isArray(value);

function lifecycleReceipt(frame:Buffer,phase:Phase) {
  const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(frame);
  if(!text.startsWith(phase+' '))throw rejectReadback('unexpected lifecycle response phase');
  const value=parseStrictJson(text.slice(phase.length+1));
  if(!object(value)||value.schema_version!==2||
    value.kind!=='m41-e5-candidate-lifecycle-receipt'||value.state!=='candidate'||
    value.engineering_verified!==false||value.producer_authenticated!==false||value.process_exit_authority!=='unverified'||
    value.revision_authority!=='unknown'||!Array.isArray(value.blockers)||value.blockers.length)
    throw rejectReadback('existing lifecycle input is blocked');
  return value;
}

/** Reuse imports within one readback. Each request independently rebuilds the receipt from disk. */
export async function verifyNativeE5Lifecycle<T>(run:string,observe:()=>Promise<T>) {
  if(process.env.PYTHONDONTWRITEBYTECODE!=='1')throw rejectReadback('load project environment before Python subprocess');
  for(const name of ['TEMP','TMP','TMPDIR'])requireDPath(process.env[name]??'');
  const scripts=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../../scripts');
  const child=spawn('python',['-B','-c',PYTHON_CHECK,run],{cwd:scripts,env:process.env,windowsHide:true});
  let pending:{phase:Phase;chunks:Buffer[];bytes:number;resolve:(frame:Buffer)=>void}|undefined;
  let finalResponse=false, didClose=false, failed=false;
  let rejectFailure!:(error:Error)=>void;
  const failure=new Promise<never>((_resolve,reject)=>{rejectFailure=reject;});
  failure.catch(()=>{});
  const fail=(reason:string)=>{
    if(failed)return;
    failed=true;
    rejectFailure(rejectReadback(reason));
    if(!didClose)child.kill();
  };
  const closed=new Promise<void>(resolve=>{
    child.once('close',(code,signal)=>{
      didClose=true;
      if(code!==0||signal!==null||!finalResponse)fail('existing lifecycle verifier failed or exited early');
      resolve();
    });
  });
  child.on('error',()=>fail('existing lifecycle verifier failed to start or stop'));
  child.stdin.on('error',()=>fail('lifecycle request pipe failed'));
  child.stdout.on('error',()=>fail('lifecycle response pipe failed'));
  child.stderr.on('error',()=>fail('lifecycle error pipe failed'));
  child.stderr.on('data',()=>fail('existing lifecycle verifier wrote to stderr'));
  child.stdout.on('data',(chunk:Buffer)=>{
    if(!pending){fail('unsolicited lifecycle response');return;}
    const end=chunk.indexOf(10);
    pending.bytes+=chunk.length;
    if(pending.bytes>MAX_FRAME_BYTES||end>=0&&end!==chunk.length-1){
      fail('lifecycle response exceeds limit or contains extra output');
      return;
    }
    pending.chunks.push(chunk);
    if(end>=0){
      const frame=Buffer.concat(pending.chunks,pending.bytes);
      const {phase,resolve}=pending;
      pending=undefined;
      finalResponse=phase==='after';
      resolve(frame.subarray(0,-1));
    }
  });
  const verify=async(phase:Phase)=>{
    if(failed)return await failure;
    const timer=setTimeout(()=>fail(`lifecycle ${phase} phase timed out`),PHASE_TIMEOUT_MS);
    try {
      const answer=new Promise<Buffer>(resolve=>{
        pending={phase,chunks:[],bytes:0,resolve};
        if(phase==='after')child.stdin.end(phase+'\n');
        else child.stdin.write(phase+'\n');
      });
      const frame=await Promise.race([failure,answer]);
      const receipt=lifecycleReceipt(frame,phase);
      if(phase==='after')await Promise.race([failure,closed]);
      return receipt;
    } finally {
      clearTimeout(timer);
    }
  };
  try {
    const lifecycle=await verify('before');
    if(failed)await failure;
    const observation=await observe();
    if(!isDeepStrictEqual(await verify('after'),lifecycle))throw rejectReadback('lifecycle evidence changed during observation');
    return {observation,lifecycle};
  } finally {
    if(!didClose){
      if(!failed)child.kill();
      let timer:ReturnType<typeof setTimeout>|undefined;
      try {
        await Promise.race([closed,new Promise<never>((_resolve,reject)=>{
          timer=setTimeout(()=>reject(rejectReadback('lifecycle verifier shutdown unconfirmed')),STOP_TIMEOUT_MS);
        })]);
      } catch(error) {
        child.stdin.destroy();
        child.stdout.destroy();
        child.stderr.destroy();
        child.unref();
        throw error;
      } finally {
        clearTimeout(timer);
      }
    }
  }
}
