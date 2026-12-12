import {pcbCoordinateTicks,type preparePcbCenters} from './source-pcb-centers.js';
import {validatePcbCenterResult} from './pcb-center-result.js';
import type {planRelativePlacement} from './pcb-relative.js';

type Prep=ReturnType<typeof preparePcbCenters>;
type Placement=ReturnType<typeof planRelativePlacement>;
type Row={id:string;point:number[];same_net_exact:{endpoint_id:string}[];same_net_near:{endpoint_id:string}[]};

export function planRoutes(prep:Prep,placement:Placement,result:unknown,run:(r:Prep['request'])=>unknown){
 validatePcbCenterResult(result,prep.request);
 const anchor=placement.placements.find(p=>p.id===placement.target.anchor)!;
 const {origin,turn,bounds}=placement.target;
 const pads=new Map(placement.pads.map(p=>[p.id,p]));
 const matches=new Map<string,string[]>();
 for(const row of (result as {rows:Row[]}).rows){
  for(const h of [...row.same_net_exact,...row.same_net_near]){
   const group=matches.get(h.endpoint_id)??[];group.push(row.id);matches.set(h.endpoint_id,group);
  }
 }
 const ends=new Map(prep.request.endpoints.map(e=>[e.id,e]));
 const tasks:Prep['request']['pads']=[];
 const nets=prep.module.net_context.map(n=>{
  const deferred=(reason:string)=>({name:n.name,reason,segments:[],regenerate:[]});
  if(n.external_declarations.length)return deferred('external-pads');
  if(n.declarations.length!==2||n.declarations.some(d=>d.state!=='exact-template-reference'))return deferred('not-two-terminals');
  const lines=n.atoms.filter(a=>a.atom.type==='LINE');
  if(!lines.length||n.atoms.some(a=>!['LINE','TEARDROP'].includes(a.atom.type)))return deferred('unsupported-copper');
  const adjacent=new Map<string,string[]>(),points=new Map<string,number[]>(),segments=[];
  for(const a of n.atoms){
   const d=a.atom.data!;
   if(d.locked!==false||d.parentId!=null||(d.groupId!=null&&d.groupId!==0)||
      (d.partitionId!=null&&d.partitionId!==''))return deferred('locked-or-unresolved');
   if(a.atom.type==='TEARDROP')continue;
   const width=pcbCoordinateTicks(d.width);
   if(d.layerId!==1||!width||width<0||width>1e8)return deferred('unsupported-line');
   const ids=[0,1].map(k=>JSON.stringify([a.atom.id,k]));
   const [start,end]=ids.map(id=>ends.get(id)!.point) as [number[],number[]];
   if(Math.hypot(start[0]!-end[0]!,start[1]!-end[1]!)<1000)return deferred('short-line');
   for(const [i,p] of [start,end].entries()){
    const key=p.join(','),list=adjacent.get(key)??[];
    list.push(ids[i]!);adjacent.set(key,list);points.set(ids[i]!,p);
   }
   segments.push({source:a.source,width,layer:1,start,end,ids});
  }
  const leaves=[...adjacent.values()].filter(a=>a.length===1).map(a=>a[0]!);
  if(leaves.length!==2||[...adjacent.values()].some(a=>a.length>2))return deferred('branched-or-open');
  const terminalPads=new Set<string>(),visited=new Set<string>();
  let cursor:string|undefined=leaves[0];
  while(cursor){
   const [line,k]=JSON.parse(cursor),other=JSON.stringify([line,1-k]);
   if(visited.has(line))return deferred('cycle');
   visited.add(line);
   cursor=adjacent.get(points.get(other)!.join(','))!.find(id=>id!==other);
  }
  if(visited.size!==lines.length)return deferred('disconnected');
  for(const id of points.keys()){
   const hits=matches.get(id)??[];
   if(hits.length!==(leaves.includes(id)?1:0))return deferred('unresolved-terminal');
   for(const pad of hits)terminalPads.add(pad);
  }
  if(terminalPads.size!==2)return deferred('ambiguous-terminal');
  const offsets=[...points].map(([id,p])=>({id,origin,local:p.map((v,i)=>v-anchor.origin[i]!),rotation:turn,mirror_x:false,net:n.name,layer:1}));
  if(offsets.some(o=>o.local.some(v=>Math.abs(v)>1e9)))return deferred('offset-range');
  tasks.push(...offsets);
  return {name:n.name,reason:null,segments,regenerate:n.atoms.filter(a=>a.atom.type==='TEARDROP').map(a=>a.source)};
 });
 const mapped=new Map<string,number[]>();
 for(let i=0;i<tasks.length;i+=4096){
  const req={...prep.request,pads:tasks.slice(i,i+4096),endpoints:[]},out=run(req);
  validatePcbCenterResult(out,req);
  for(const row of (out as {rows:Row[]}).rows)mapped.set(row.id,row.point);
 }
 const proposals=nets.map(n=>{
  const segments=n.segments.map(({ids,...s})=>{
   const [start,end]=ids.map(id=>mapped.get(id)!) as [number[],number[]];
   const terminals=ids.map(id=>matches.get(id)?.[0]??null);
   for(const [i,p] of [start,end].entries()){
    const id=terminals[i];if(!id)continue;
    const center=pads.get(id)!.target_center!;
    if(Math.hypot(p[0]!-center[0]!,p[1]!-center[1]!)>prep.request.tolerance)throw new Error('Route terminal transform mismatch');
   }
   return {...s,terminals,target:{start,end}};
  });
  if(segments.some(s=>[s.target.start,s.target.end].some(p=>p.some((v,i)=>
    2*v-s.width<2*bounds[i]!||2*v+s.width>2*bounds[i+2]!))))return {...n,reason:'outside-placement',segments:[],regenerate:[]};
  return {...n,segments};
 });
 return {schema_version:1,unit:prep.request.unit,nets:proposals,scope:'two-terminal-top-line-candidates',
  target_net_mapping:'not-assigned',clearance:'not-checked',host_write:'not-run',connectivity:'not-verified'};
}
