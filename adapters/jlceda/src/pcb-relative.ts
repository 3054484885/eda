import type {preparePcbCenters} from './source-pcb-centers.js';
import {validatePcbCenterResult} from './pcb-center-result.js';

type Prep=ReturnType<typeof preparePcbCenters>;
type Request=Prep['request'];
type Target={anchor:string;origin:number[];turn:number;bounds:number[]};
function coords(v:unknown,n:number):v is number[]{
 return Array.isArray(v)&&v.length===n&&Array.from(v).every(x=>Number.isSafeInteger(x)&&Math.abs(x)<=1e9);
}
function checkTarget(v:unknown):asserts v is Target{
 const t=v as Target;
 if(!t||typeof t!=='object'||Object.keys(t).sort().join(',')!=='anchor,bounds,origin,turn'||
    typeof t.anchor!=='string'||!t.anchor||!coords(t.origin,2)||!coords(t.bounds,4)||
    ![0,90,180,270].includes(t.turn)||t.bounds[0]!>=t.bounds[2]!||t.bounds[1]!>=t.bounds[3]!)
  throw new Error('Invalid PCB target in integer ticks');
}

/** A placement proposal only. No source tracks or target net assignments are transferred. */
export function planRelativePlacement(prep:Prep,target:unknown,run:(r:Request)=>unknown){
 checkTarget(target);
 const {components,unresolved}=prep.module;
 if(unresolved.length||prep.unsupported.length||!components.length)throw new Error('Incomplete source module');
 const instances=components.map(c=>{
  const d=c.component.data!;
  if(d.locked!==false||d.pinSwap===true||d.footprintPrimitives!=null||
     (d.groupId!=null&&d.groupId!==0)||(d.partitionId!=null&&d.partitionId!==''))
   throw new Error('Locked, grouped or overridden PCB instance');
  const pad=prep.request.pads.find(p=>p.id===JSON.stringify([c.component.id,c.pads[0]!.atom.id]));
  if(!pad)throw new Error('Missing placement origin');
  return {id:c.component.id,source:c.source,footprint:c.footprint.reference.value,
   designator:c.identifiers.designator,unique_id:c.identifiers.unique_id,origin:pad.origin,rotation:pad.rotation};
 });
 const anchor=instances.find(i=>i.id===target.anchor);
 if(!anchor)throw new Error('Anchor not selected');
 const {bounds,origin,turn}=target;
 function transform(pads:Request['pads']){
  const req={...prep.request,pads,endpoints:[]},result=run(req);
  validatePcbCenterResult(result,req);
  return (result as {rows:{point:number[]}[]}).rows.map(({point:[x,y]})=>{
   if(x!<bounds[0]!||x!>bounds[2]!||y!<bounds[1]!||y!>bounds[3]!)throw new Error('Placement outside target bounds');
   return [x!,y!];
  });
 }
 const points=transform(instances.map(i=>{
  const local=i.origin.map((x,k)=>x-anchor.origin[k]!);
  if(!coords(local,2))throw new Error('Relative offset exceeds kernel range');
  return {id:i.id,origin,local,rotation:turn,mirror_x:false,net:'',layer:1};
 }));
 const placements=instances.map((i,k)=>({...i,target_origin:points[k]!,target_rotation:(i.rotation+turn)%360,layer:1}));
 const byId=new Map(placements.map(i=>[i.id,i]));
 const pads=prep.request.pads.map(p=>{
  const instance=byId.get(JSON.parse(p.id)[0])!;
  return {...p,origin:instance.target_origin,rotation:instance.target_rotation};
 });
 const centers=transform(pads);
 if(new Set(centers.map(p=>JSON.stringify(p))).size!==centers.length)throw new Error('Coincident target pad centers');
 return {kind:'pcb-relative-placement-candidate',schema_version:1,unit:prep.request.unit,target,placements,
  pads:pads.map((p,k)=>({id:p.id,source_net:p.net,target_center:centers[k]})),
  scope:'top-origin-and-pad-centers-only',clearance:'not-checked',routing:'not-transferred',host_write:'not-run'};
}
