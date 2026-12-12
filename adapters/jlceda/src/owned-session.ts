/** Application-owned bridge lifecycle. No editor actions or automatic process takeover. */
import {spawn,type ChildProcess} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdir,open,realpath,lstat} from 'node:fs/promises';
import {basename,dirname,join} from 'node:path';
import {hashFile,requireDPath} from './probe.js';

export interface OwnedSessionOptions {
 binary:string; binarySha256:string; stateDirectory:string; port:number;
 startupTimeoutMs?:number; shutdownTimeoutMs?:number;
}
type Health={service:string;pid:number;version:string;windows:unknown[];
 lifecycle:{mode:string;ownerId:string;instanceId:string}};
async function health(port:number):Promise<Health>{
 const response=await fetch(`http://127.0.0.1:${port}/health`,{signal:AbortSignal.timeout(500),redirect:'error'});
 if(!response.ok||!response.body)throw new Error('Health unavailable');
 const reader=response.body.getReader();const chunks:Uint8Array[]=[];let total=0;
 try{for(;;){const {value,done}=await reader.read();if(done)break;
  total+=value.length;if(total>1024*1024)throw new Error('Health exceeds byte budget');chunks.push(value);}}
 finally{await reader.cancel();}
 const value:unknown=JSON.parse(Buffer.concat(chunks).toString('utf8'));
 if(typeof value!=='object'||value===null)throw new Error('Invalid health');
 return value as Health; // Identity and required fields are checked by the owner below.
}
const delay=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
async function within<T>(promise:Promise<T>,ms:number):Promise<T|null>{
 let timer:ReturnType<typeof setTimeout>|undefined;
 try{return await Promise.race([promise,new Promise<null>(resolve=>{timer=setTimeout(()=>resolve(null),ms);})]);}
 finally{if(timer)clearTimeout(timer);}
}
function deadline(value:number|undefined,fallback:number){
 const ms=value??fallback;if(!Number.isInteger(ms)||ms<100||ms>30000)throw new Error('Invalid lifecycle deadline');return ms;
}
export async function startOwnedSession(options:OwnedSessionOptions){
 const startupMs=deadline(options.startupTimeoutMs,5000),shutdownMs=deadline(options.shutdownTimeoutMs,5000);
 if(!Number.isInteger(options.port)||options.port<1024||options.port>65535)throw new Error('Invalid loopback port');
 if(!/^[a-f0-9]{64}$/.test(options.binarySha256))throw new Error('Explicit binary SHA256 required');
 const binary=requireDPath(await realpath(requireDPath(options.binary)));
 if((await lstat(options.binary)).isSymbolicLink()||await hashFile(binary)!==options.binarySha256)throw new Error('Binary identity mismatch');
 for(const key of ['TEMP','TMP','TMPDIR']){
  const path=process.env[key];if(!path)throw new Error('Load project-env before startup');
  requireDPath(await realpath(requireDPath(path)));
 }
 const requested=requireDPath(options.stateDirectory);
 const parent=requireDPath(await realpath(dirname(requested)));
 if(requested===dirname(requested))throw new Error('Fresh state directory must not be a drive root');
 const state=requireDPath(join(parent,basename(requested)));
 // Fresh state prevents overwriting another run. No shared home or configuration changes.
 await mkdir(state);
 const log=await open(join(state,'daemon.log'),'wx');
 const ownerId=randomUUID();let child:ChildProcess;
 try{child=spawn(binary,['daemon','serve-owned','--port',String(options.port),'--owner-id',ownerId,'--autosave-debounce','0'],{
  cwd:state,shell:false,windowsHide:true,stdio:['pipe',log.fd,log.fd],
  env:{...process.env,EASYEDA_NO_AUTOSTART:'1',EASYEDA_AUDIT_DIR:join(state,'audit'),EASYEDA_WORKFLOW_DIR:join(state,'workflow')}
 });}catch(error){await log.close();throw error;}
 let spawnError:Error|null=null;
 child.on('error',error=>{spawnError=error;});
 child.stdin?.on('error',()=>{});
 const exited=new Promise<{code:number|null;signal:NodeJS.Signals|null}>(resolve=>child.once('close',(code,signal)=>resolve({code,signal})));
 let stopping:Promise<{state:string;code:number|null;signal:NodeJS.Signals|null;forced:boolean}>|undefined;
 const stop=()=>stopping??=(async()=>{
  child.stdin?.end();
  let forced=false;
  let result=await within(exited,shutdownMs);
  if(result===null){forced=true;child.kill();result=await within(exited,2000);}
  await log.close();
  return {state:result?'exited':'exit-unconfirmed',code:result?.code??null,signal:result?.signal??null,forced};
 })();
 const readHealth=async()=>{
  if(stopping||spawnError||child.exitCode!==null||child.signalCode!==null)throw new Error('Owned session is not running');
  const candidate=await health(options.port);
  if(candidate.service!=='easyeda-agent'||candidate.pid!==child.pid||candidate.lifecycle?.mode!=='stdin'||
     candidate.lifecycle.ownerId!==ownerId||typeof candidate.lifecycle.instanceId!=='string'||!candidate.lifecycle.instanceId||
     typeof candidate.version!=='string'||!Array.isArray(candidate.windows))throw new Error('Listener is not this owned daemon');
  return candidate;
 };
 try{
  const until=Date.now()+startupMs;let observed:Health|undefined;
  while(Date.now()<until){
   if(spawnError||child.exitCode!==null||child.signalCode!==null)throw new Error('Owned daemon exited before readiness');
   try{
    const candidate=await readHealth();
    observed=candidate;break;
   }catch(error){
    if(error instanceof Error&&error.message==='Listener is not this owned daemon')throw error;
   }
   await delay(50);
  }
  if(!observed)throw new Error('Owned daemon readiness timeout');
  return {ownerId,pid:child.pid!,port:options.port,stateDirectory:state,binarySha256:options.binarySha256,
   health:observed,hostState:observed.windows.length?'connections-present-unverified':'no-editor-connection',readHealth,stop};
 }catch(error){const shutdown=await stop();throw new Error(`${error instanceof Error?error.message:String(error)}; child shutdown ${JSON.stringify(shutdown)}`);}
}
