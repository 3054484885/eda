/** Private source boundary experiment, never an import/Apply plan. */
import {open,realpath} from 'node:fs/promises';
import {basename,dirname,resolve,relative,isAbsolute} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {parseEnvelope,requireDPath} from './probe.js';
import {observeBundle} from './source-bundle.js';
import {readSourceInput,recheckSourceInput} from './source-input.js';
import {preparePcbBoundary} from './source-pcb-boundary.js';
const within=(parent:string,child:string)=>{const r=relative(parent,child);return r===''||(!r.startsWith('..')&&!isAbsolute(r));};
async function main(){
 const args=process.argv.slice(2),allowed=['--input','--pcb','--components','--region','--kernel','--output'];
 if(args.length!==12)throw new Error('Required: --input EPRU --pcb UUID --components JSON_ARRAY --region JSON --kernel EXE --output FRESH_JSON');
 const opts=new Map<string,string>();for(let i=0;i<args.length;i+=2){const k=args[i]!,v=args[i+1]!;
  if(!allowed.includes(k)||opts.has(k)||!v)throw new Error('Invalid PCB boundary CLI option');opts.set(k,v);}
 requireDPath(await realpath(process.cwd()));for(const k of ['TEMP','TMP'])requireDPath(await realpath(requireDPath(process.env[k]??'')));
 const source=await readSourceInput(opts.get('--input')!,16*1024*1024),region=await readSourceInput(opts.get('--region')!,65536);
 const kernel=await readSourceInput(opts.get('--kernel')!,16*1024*1024);
 const target=requireDPath(opts.get('--output')!),output=requireDPath(resolve(requireDPath(await realpath(dirname(target))),basename(target)));
 if(within(dirname(source.path),output)||within(dirname(kernel.path),output)||output.toLowerCase()===region.path.toLowerCase())throw new Error('Output overlaps input');
 const decoded=new TextDecoder('utf-8',{fatal:true}).decode(region.bytes);JSON.parse(decoded);
 const preparation=preparePcbBoundary(observeBundle(basename(source.path),source.bytes),opts.get('--pcb')!,JSON.parse(opts.get('--components')!),
  parseEnvelope('{"ok":true,"value":'+decoded+'}'));
 const payload=JSON.stringify(preparation.request);if(Buffer.byteLength(payload)>4*1024*1024)throw new Error('Boundary request too large');
 const run=spawnSync(kernel.path,[],{input:payload,encoding:'utf8',timeout:15000,maxBuffer:16*1024*1024,windowsHide:true,cwd:dirname(kernel.path)});
 if(run.error||run.status!==0||run.stderr)throw new Error('PCB boundary kernel failed');
 JSON.parse(run.stdout);const result=parseEnvelope('{"ok":true,"value":'+run.stdout+'}');
 validatePcbBoundaryTransport(result,preparation.request);
 for(const input of [source,region,kernel])await recheckSourceInput(input);
 const sha=(bytes:Buffer|string)=>createHash('sha256').update(bytes).digest('hex');
 const report={schema_version:1,kind:'jlceda-source-pcb-boundary-observation',preparation,result,
  execution:{kernel_path:kernel.path,kernel_sha256:sha(kernel.bytes),region_path:region.path,region_sha256:sha(region.bytes),
   request_sha256:sha(payload),response_sha256:sha(run.stdout)},validation:'transport-only-not-independent-geometry',host_write:'not-run',engineering_verified:false};
 const handle=await open(output,'wx');try{await handle.writeFile(JSON.stringify(report)+'\n');}finally{await handle.close();}
 console.log(JSON.stringify({output,summary:preparation.summary}));
}

const obj=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v);
function keys(v:unknown,names:string[]):asserts v is Record<string,unknown>{
 if(!obj(v)||Object.keys(v).length!==names.length||names.some(n=>!Object.hasOwn(v,n)))throw new Error('Invalid boundary result keys');
}
function rational(v:unknown){
 keys(v,['numerator','denominator']);
 if(typeof v.numerator!=='string'||! /^-?(0|[1-9]\d{0,17})$/.test(v.numerator)||
  typeof v.denominator!=='string'||! /^[1-9]\d{0,9}$/.test(v.denominator))throw new Error('Invalid exact rational');
}
function point(v:unknown){if(!Array.isArray(v)||v.length!==2)throw new Error('Invalid rational point');v.forEach(rational);}
export function validatePcbBoundaryTransport(value:unknown,request:ReturnType<typeof preparePcbBoundary>['request']){
 keys(value,['schema_version','kind','unit','rows','copper_envelope','module_ownership','host_write']);
 if(value.schema_version!==1||value.kind!=='pcb-rectangle-centerline-clip'||value.unit!==request.unit||
  value.copper_envelope!=='not-computed'||value.module_ownership!=='not-inferred'||value.host_write!=='not-run'||
  !Array.isArray(value.rows)||value.rows.length!==request.segments.length)throw new Error('Invalid boundary result envelope');
 for(let i=0;i<value.rows.length;i++){
  const r:unknown=value.rows[i],s=request.segments[i]!;
  keys(r,['id','net','layer','width','relation','interval','clipped_centerline','boundary_points']);
  if(r.id!==s.id||r.net!==s.net||r.layer!==s.layer||r.width!==s.width||!Array.isArray(r.boundary_points)||r.boundary_points.length>2)
   throw new Error('Invalid boundary result identity');
  if(r.relation==='outside'){if(r.interval!==null||r.clipped_centerline!==null||r.boundary_points.length)throw new Error('Invalid outside boundary row');}
  else{
   if(!['contained','clipped','point-touch'].includes(r.relation as string)||!Array.isArray(r.interval)||r.interval.length!==2||
    !Array.isArray(r.clipped_centerline)||r.clipped_centerline.length!==2)throw new Error('Invalid clipped boundary row');
   r.interval.forEach(rational);r.clipped_centerline.forEach(point);
  }
  for(const b of r.boundary_points){keys(b,['point','sides']);point(b.point);
   if(!Array.isArray(b.sides)||!b.sides.length||b.sides.length>2||new Set(b.sides).size!==b.sides.length||
    b.sides.some(s=>!['min-x','max-x','min-y','max-y'].includes(s)))throw new Error('Invalid boundary sides');}
 }
}
// Importing the validator has no CLI side effects.
import {fileURLToPath} from 'node:url';
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))
 main().catch((e:unknown)=>{console.error(JSON.stringify({error:e instanceof Error?e.message:String(e)}));process.exitCode=1;});
