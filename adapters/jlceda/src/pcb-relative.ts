import {pcbCoordinateTicks,type preparePcbCenters} from './source-pcb-centers.js';
import {validatePcbCenterResult} from './pcb-center-result.js';

type Prep=ReturnType<typeof preparePcbCenters>;
type Request=Prep['request'];
type Target={anchor:string;origin:number[];turn:number;bounds:number[];gap?:number};
function coords(v:unknown,n:number):v is number[]{
 return Array.isArray(v)&&v.length===n&&Array.from(v).every(x=>Number.isSafeInteger(x)&&Math.abs(x)<=1e9);
}
function checkTarget(v:unknown):asserts v is Target{
 const t=v as Target;
 if(!t||typeof t!=='object'||!['anchor,bounds,origin,turn','anchor,bounds,gap,origin,turn'].includes(Object.keys(t).sort().join(','))||
    (Object.hasOwn(t,'gap')&&(!Number.isSafeInteger(t.gap)||t.gap!<0||t.gap!>1e8))||
    typeof t.anchor!=='string'||!t.anchor||!coords(t.origin,2)||!coords(t.bounds,4)||
    ![0,90,180,270].includes(t.turn)||t.bounds[0]!>=t.bounds[2]!||t.bounds[1]!>=t.bounds[3]!)
  throw new Error('Invalid PCB target in integer ticks');
}

/** A placement proposal only. No source tracks or target net assignments are transferred. */
export function planRelativePlacement(prep:Prep,target:unknown,run:(r:Request|ClearanceRequest)=>unknown){
 checkTarget(target);
 const {components,unresolved}=prep.module;
 if(prep.kind!=='jlceda-source-pcb-center-preparation'||unresolved.length||prep.unsupported.length||!components.length)throw new Error('Incomplete source module');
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
 const clearance=target.gap===undefined?'not-checked':checkCopper(prep,pads,centers,bounds,target.gap,run);
 return {kind:'pcb-relative-placement-candidate',schema_version:1,unit:prep.request.unit,target,placements,
  pads:pads.map((p,k)=>({id:p.id,source_net:p.net,target_center:centers[k]})),
  scope:target.gap===undefined?'top-origin-and-pad-centers-only':'selected-top-pads-only',clearance,routing:'not-transferred',host_write:'not-run'};
}

export type Shape={id:string;center:number[];size:number[];angle:number;type:string};
export type ClearanceRequest={schema_version:2;unit:string;bounds:number[];gap:number;shapes:Shape[]};
function checkCopper(prep:Prep,pads:Request['pads'],centers:number[][],bounds:number[],gap:number,run:(r:ClearanceRequest)=>unknown){
 const source=new Map(prep.module.components.flatMap(c=>c.pads.map(p=>[JSON.stringify([c.component.id,p.atom.id]),p.atom.data] as const)));
 const shapes=pads.map((p,i)=>copperShape(p,centers[i]!,source.get(p.id)));
 return inspectShapes(shapes,bounds,gap,run);
}
export function copperShape(p:Request['pads'][number],center:number[],d:Record<string,unknown>|null|undefined):Shape{
  const s=d?.defaultPad as Record<string,unknown>|undefined;
  const width=pcbCoordinateTicks(s?.width),height=pcbCoordinateTicks(s?.height),angle=d?.padAngle;
  if(!d||d.hole!==null||!Array.isArray(d.specialPad)||d.specialPad.length||d.padType!=='NORMAL'||
     typeof angle!=='number'||!Number.isSafeInteger(angle)||angle%90||!width||!height||width<0||height<0||
     !s||!(s.padType==='OVAL'||(s.padType==='RECT'&&s.radius===0)||(s.padType==='ELLIPSE'&&width===height))||
     Object.keys(s).some(k=>!['width','height','padType',...(s.padType==='RECT'?['radius']:[])].includes(k)))
   throw new Error('Unsupported PCB copper shape: '+p.id);
  return {id:p.id,center,size:[width,height],angle:(angle%360+360+p.rotation)%360,type:s.padType};
}
export function inspectShapes(shapes:Shape[],bounds:number[],gap:number,run:(r:ClearanceRequest)=>unknown){
 const result=run({schema_version:2,unit:'pcb-mil-1e-4',bounds,gap,shapes}) as Record<string,unknown>;
 const index=(i:unknown)=>typeof i==='number'&&Number.isInteger(i)&&i>=0&&i<shapes.length;
 if(result?.kind!=='pcb-pad-clearance'||!Array.isArray(result.extents_x2)||result.extents_x2.length!==shapes.length||
    result.extents_x2.some(v=>!Array.isArray(v)||v.length!==4||!v.every(Number.isSafeInteger))||
    !Array.isArray(result.outside)||!result.outside.every(index)||!Array.isArray(result.pairs)||
    result.pairs.some(v=>!Array.isArray(v)||v.length!==3||!index(v[0])||!index(v[1])||v[0]>=v[1]||!['contact','below-gap'].includes(v[2])))
  throw new Error('Invalid PCB clearance result');
 return {state:result.outside.length||result.pairs.length?'conflicts':'no-observed-conflicts',gap,shapes,
  extents_x2:result.extents_x2,outside:result.outside.map(i=>shapes[i]!.id),
  pairs:result.pairs.map(([i,j,reason])=>{
   const a=shapes[i]!.id,b=shapes[j]!.id;
   return {a,b,reason,scope:JSON.parse(a)[0]===JSON.parse(b)[0]?'within-footprint':'between-instances'};
  }),drc:'not-run'};
}
