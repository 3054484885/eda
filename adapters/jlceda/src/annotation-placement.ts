/** Adapter for contracts/annotation-placement-v1.schema.json. Bounds are estimates, not native font metrics. */
import {spawn} from 'node:child_process';
import {realpath} from 'node:fs/promises';
import {requireDPath,parseEnvelope} from './probe.js';
import {validateSchematicSourcePlan,type SchematicSourcePlan} from './schematic-source.js';
type Box=[number,number,number,number];
type Point=[number,number];
interface Candidate{id:string;box:Box;}
interface Label{id:string;candidates:Candidate[];}
export interface PlacementRequest{schema_version:1;kind:'annotation-placement-request';unit:'0.01inch';y_axis:'up';obstacles:Box[];labels:Label[];}
export interface PlacementResult{schema_version:1;kind:'annotation-placement-result';state:'placed'|'partial';placements:{id:string;candidate_id:string|null}[];}
interface Binding{component:number;offsets:{designator:Point;value:Point;align:{designator:'LEFT_MIDDLE'|'RIGHT_MIDDLE';value:'LEFT_MIDDLE'|'RIGHT_MIDDLE'}}[];}
export interface AnnotationTask{request:PlacementRequest;bindings:Binding[];plan:SchematicSourcePlan;}
const bounded=(v:number)=>Number.isSafeInteger(v)&&Math.abs(v)<=1000000;
const validBox=(b:Box)=>b.every(bounded)&&b[0]<=b[2]&&b[1]<=b[3];
const overlap=(a:Box,b:Box)=>a[0]<=b[2]&&b[0]<=a[2]&&a[1]<=b[3]&&b[1]<=a[3];
function textWidth(text:string):number{
 if(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(text))throw Error('Multiline/control annotation unsupported');
 return [...text].length*12+8;
}
function box(points:Point[],padding=3):Box{
 const b:Box=[Math.min(...points.map(p=>p[0]))-padding,Math.min(...points.map(p=>p[1]))-padding,Math.max(...points.map(p=>p[0]))+padding,Math.max(...points.map(p=>p[1]))+padding];
 if(!validBox(b))throw Error('Annotation geometry exceeds coordinate bounds');return b;
}
export function createAnnotationTask(input:unknown):AnnotationTask{
 const plan=validateSchematicSourcePlan(input),obstacles:Box[]=[],labels:Label[]=[],bindings:Binding[]=[];
 for(const c of plan.components){
  const s=plan.symbols.find(s=>s.id===c.symbol)!;
  // Conservatively reserve symbol envelope, including internal text/pins.
  const points=[...s.body,...(s.additional_paths??[]).flat(),...s.pins.flatMap(p=>{
   const dx=p.rotation===0?p.length:p.rotation===180?-p.length:0,dy=p.rotation===90?p.length:p.rotation===270?-p.length:0;
   return [[p.x,p.y],[p.x+dx,p.y+dy]] as Point[];
  })].map(([x,y])=>[x+c.x,y+c.y] as Point);
  obstacles.push(box(points,12));
 }
 // The source emitter displays pin numbers at the pin origin using the same font/alignment.
 // Add after component envelopes so envelope indices above remain component indices.
 for(const c of plan.components)for(const p of plan.symbols.find(s=>s.id===c.symbol)!.pins){
  const x=c.x+p.x,y=c.y+p.y,b:Box=[x-4,y-10,x+textWidth(p.number),y+10];
  if(!validBox(b))throw Error('Pin number text exceeds coordinate bounds');obstacles.push(b);
 }
 for(const n of plan.nets)for(const path of n.paths)for(let i=1;i<path.length;i++)obstacles.push(box([path[i-1]!,path[i]!],3));
 if(obstacles.length>8192)throw Error('Annotation obstacle budget exceeded');
 for(let ci=0;ci<plan.components.length;ci++){
  const c=plan.components[ci]!,body=obstacles[ci]!;
  // One atomic candidate contains both visible properties; the gap is also reserved.
  // The existing kernel contract selects rectangular groups without a second solver.
  const width=Math.max(textWidth(c.designator),textWidth(c.value)),offsets:Binding['offsets']=[],candidates:Candidate[]=[];
  const add=(x:number,y:number,rightAligned=false)=>{
   // Native RIGHT_MIDDLE keeps a common owner-facing anchor without estimating
   // per-string glyph width. The collision envelope below remains estimated.
   const anchor=rightAligned?x+width:x,align=rightAligned?'RIGHT_MIDDLE' as const:'LEFT_MIDDLE' as const;
   const b:Box=[x-4,y-36,x+width,y+10],pair={designator:[anchor-c.x,y-c.y] as Point,value:[anchor-c.x,y-26-c.y] as Point,align:{designator:align,value:align}};
   if(!validBox(b)||![...pair.designator,...pair.value].every(bounded)||offsets.some(q=>q.designator[0]===pair.designator[0]&&q.designator[1]===pair.designator[1]))return;
   candidates.push({id:`p${candidates.length}`,box:b});offsets.push(pair);
  };
  // Try every side at the same distance before moving farther from the owner.
  // Long values often cannot fit above/below a compact circuit, while a nearby
  // lateral group can. Keep the group intact and leave selection to the kernel.
  for(const gap of [16,40,80,160]){
   for(const y of [c.y+13,body[3]-10,body[1]+36]){
    add(body[2]+gap,y);add(body[0]-gap-width,y,true);
   }
   for(const x of [body[0],c.x-Math.ceil(width/2),body[2]-width]){add(x,body[3]+gap+36);add(x,body[1]-gap-10);}
  }
  if(!candidates.length)throw Error('No bounded annotation candidate');
  labels.push({id:`c${ci}.properties`,candidates});bindings.push({component:ci,offsets});
 }
 return {request:{schema_version:1,kind:'annotation-placement-request',unit:'0.01inch',y_axis:'up',obstacles,labels},bindings,plan};
}
function exact(v:unknown,names:string[]):Record<string,unknown>{if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).length!==names.length||names.some(k=>!Object.hasOwn(v,k)))throw Error('Invalid placement result fields');return v as Record<string,unknown>;}
export function applyAnnotationResult(task:AnnotationTask,value:unknown):{plan:SchematicSourcePlan;report:PlacementResult&{geometry:'estimated-font-bounds';native_graphics_verification:'not-run'}}{
 const r=exact(value,['schema_version','kind','state','placements']);
 if(r.schema_version!==1||r.kind!=='annotation-placement-result'||!['placed','partial'].includes(String(r.state))||!Array.isArray(r.placements)||r.placements.length!==task.request.labels.length)throw Error('Invalid placement result');
 const occupied=[...task.request.obstacles],plan=structuredClone(task.plan);let partial=false;
 for(let i=0;i<r.placements.length;i++){
  const p=exact(r.placements[i],['id','candidate_id']),label=task.request.labels[i]!,binding=task.bindings[i]!;
  if(p.id!==label.id)throw Error('Placement label identity/order mismatch');
  // Independent verification of first-fit, not a second producer or fallback solver.
  const first=label.candidates.findIndex(c=>!occupied.some(b=>overlap(c.box,b)));
  if(p.candidate_id!==(first<0?null:label.candidates[first]!.id))throw Error('Placement candidate inconsistent with collision/first-fit contract');
  if(first<0){partial=true;continue;}
  occupied.push(label.candidates[first]!.box);
  plan.components[binding.component]!.annotations=structuredClone(binding.offsets[first]!);
 }
 if(r.state!==(partial?'partial':'placed'))throw Error('Placement state mismatch');
 if(partial)throw Error('Annotation placement unresolved; no project emitted');
 return {plan:validateSchematicSourcePlan(plan),report:{...(r as unknown as PlacementResult),geometry:'estimated-font-bounds',native_graphics_verification:'not-run'}};
}
export async function runAnnotationKernel(binary:string,request:PlacementRequest):Promise<unknown>{
 const executable=requireDPath(await realpath(requireDPath(binary))),payload=JSON.stringify(request);
 if(Buffer.byteLength(payload)>4*1024*1024)throw Error('Placement request exceeds 4 MiB');
 return new Promise((resolve,reject)=>{
  const child=spawn(executable,[],{shell:false,windowsHide:true,stdio:['pipe','pipe','pipe']}),out:Buffer[]=[],err:Buffer[]=[];let size=0,failed=false;
  const fail=(e:Error)=>{if(!failed){failed=true;child.kill();reject(e);}};
  const timer=setTimeout(()=>fail(Error('Placement kernel timeout; no retry')),15000);
  child.on('error',fail);child.stdin.on('error',fail);
  for(const [stream,dest] of [[child.stdout,out],[child.stderr,err]] as const)stream.on('data',(b:Buffer)=>{size+=b.length;if(size>4*1024*1024)fail(Error('Placement kernel output limit'));else dest.push(b);});
  child.on('close',code=>{clearTimeout(timer);if(failed)return;try{if(code!==0)throw Error('Placement kernel failed: '+Buffer.concat(err).toString('utf8'));const s=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(out));resolve(parseEnvelope('{"ok":true,"value":'+s+'}'));}catch(e){reject(e);}});
  child.stdin.end(payload);
 });
}
