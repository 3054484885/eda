import {inspectTraces,type TraceRequest} from './pcb-traces.js';
import {inspectRegions} from './pcb-regions.js';
import {sourceBindings,type BoundProject} from './source-context.js';
import {pcbCoordinateTicks,prepareFixedCenters,type preparePcbCenters} from './source-pcb-centers.js';
import {validatePcbCenterResult} from './pcb-center-result.js';
import {copperShape,inspectShapes,type ClearanceRequest,type Shape,type planRelativePlacement} from './pcb-relative.js';

type Prep=ReturnType<typeof preparePcbCenters>;
type Placement=ReturnType<typeof planRelativePlacement>;
// Use a filled outer envelope: even a pad entirely inside a drill is an obstruction.
function throughEnvelope(pad:Prep['request']['pads'][number],point:number[],data:Record<string,unknown>){
 const h=data.hole as Record<string,unknown>|null,angle=data.relativeAngle;
 const w=pcbCoordinateTicks(h?.width),t=pcbCoordinateTicks(h?.height);
 const dx=pcbCoordinateTicks(data.padOffsetX),dy=pcbCoordinateTicks(data.padOffsetY);
 if(data.plated!==true||!h||!w||!t||w<0||t<0||dx===null||dy===null||
    Object.keys(h).some(k=>!['holeType','width','height'].includes(k))||
    !(h.holeType==='ROUND'&&w===t||h.holeType==='SLOT'&&w!==t)||
    typeof angle!=='number'||!Number.isSafeInteger(angle)||angle%90!==0)return null;
 const shape=copperShape(pad,point,{...data,hole:null});
 const [a,b]=angle%180===0?[w,t]:[t,w];
 // A capsule is a line segment expanded by a disk. Check both segment ends
 // against the outer shape eroded by the drill radius, in doubled units.
 const width=shape.size[0]!,height=shape.size[1]!;
 const radius=shape.type==='RECT'?0:Math.min(width,height),drill=Math.min(a,b);
 const margin=2*(Math.abs(dx)+Math.abs(dy));
 const x=Math.max(0,a-drill-(width-radius)),y=Math.max(0,b-drill-(height-radius));
 if(radius===0?a+margin>=width||b+margin>=height:
    radius<=drill+margin||BigInt(x)**2n+BigInt(y)**2n>=BigInt(radius-drill-margin)**2n)return null;
 // Bound either offset convention without guessing its direction.
 if(width+margin>1e9||height+margin>1e9)return null;
 return {shape:{...shape,size:[width+margin,height+margin]},hole:h,relative_angle:angle,offset_ticks:[dx,dy],expansion_ticks:margin/2};
}
export function inspectBoardObstacles(project:BoundProject,uuid:string,mode:'move'|'copy',prep:Prep,
 placement:Placement,run:(r:Prep['request']|ClearanceRequest|TraceRequest)=>unknown){
 if(mode!=='move'&&mode!=='copy')throw new Error('Invalid obstacle mode');
 const selected=prep.module.selection,local=placement.clearance;
 if(typeof local==='string')throw new Error('Board obstacles require explicit gap');
 const matches=sourceBindings(project).filter(b=>b.uuid===uuid&&b.doc_type==='PCB');
 if(matches.length!==1)throw new Error('Unique target PCB required');
 const binding=matches[0]!,sha256=binding.observation.source.sha256;
 if(mode==='move'&&(uuid!==selected.pcb_uuid||sha256!==selected.sha256||binding.path!==selected.path))
  throw new Error('Move requires the same source PCB');
 const doc=binding.observation.documents.find(d=>d.uuid===uuid)!;
 const ids=doc.atoms.filter(a=>!a.deleted&&a.type==='COMPONENT'&&
  (mode==='copy'||!selected.component_ids.includes(a.id))).map(a=>a.id);
 const fixed:Shape[]=[],missing:Array<{id:string;issues:string[]}>=[];
 const inventory=[],through_holes=[];
 if(ids.length){
  const board=prepareFixedCenters(project,uuid,ids,prep.profile);
  const request={...board.request,endpoints:[]},result=run(request);
  validatePcbCenterResult(result,request);
  const rows=(result as {rows:{id:string;point:number[]}[]}).rows;
  const centers=new Map(rows.map((r,i)=>[r.id,{point:r.point,pad:request.pads[i]!}]));
  const problems=new Map(board.unsupported.map(p=>[p.id,p.issues]));
  for(const c of board.module.components){
   const id=c.component.id,d=c.component.data!;
   inventory.push({id,source:c.source,locked:typeof d.locked==='boolean'?d.locked:null,designator:c.identifiers.designator.value,pads:c.pads.length});
   if(!c.pads.length)missing.push({id,issues:['no-template-pads']});
   for(const p of c.pads){
    const key=JSON.stringify([id,p.atom.id]),entry=centers.get(key);
    if(!entry||(d.footprintPrimitives!=null&&d.footprintPrimitives!==true)){missing.push({id:key,issues:problems.get(key)??['unknown-instance-geometry']});continue;}
    if(entry.point.some(v=>Math.abs(v)>1e9)){missing.push({id:key,issues:['outside-kernel-range']});continue;}
    try{
     const fixedId=JSON.stringify(['fixed',id,p.atom.id]);
     if(p.atom.data?.layerId===12){
      const envelope=throughEnvelope(entry.pad,entry.point,p.atom.data);
      if(!envelope){missing.push({id:key,issues:['unsupported-through-hole']});continue;}
      const {shape,...details}=envelope;
      through_holes.push({id:fixedId,source:p.source,layer:12,projection:1,...details});
      fixed.push({...shape,id:fixedId});
     }else{
      const data=p.atom.data,h=data?.hole as Record<string,unknown>|null;
      const zero=h?.holeType==='ROUND'&&h.width===0&&h.height===0&&Object.keys(h).length===3;
      fixed.push({...copperShape(entry.pad,entry.point,zero?{...data,hole:null}:data),id:fixedId});
     }
    }catch(e){
     if(!(e instanceof Error)||!e.message.startsWith('Unsupported PCB copper shape:'))throw e;
     missing.push({id:key,issues:['unsupported-copper-shape']});
    }
   }
  }
 }
 const moving=new Set(local.shapes.map(s=>s.id));
 const sources=[],viaShapes:Shape[]=[],viaMissing=[];
 for(const atom of doc.atoms){
  if(atom.deleted||atom.type!=='VIA')continue;
  const d=atom.data??{},source={id:atom.id,line:atom.line,rule:d.ruleName??null,type:d.viaType??null,
   net:typeof d.netName==='string'?d.netName:null,locked:typeof d.locked==='boolean'?d.locked:null};
  const x=pcbCoordinateTicks(d.centerX),y=pcbCoordinateTicks(d.centerY);
  const hole=pcbCoordinateTicks(d.holeDiameter),outer=pcbCoordinateTicks(d.viaDiameter);
  if(d.viaType!=='NORMAL'||d.ruleName!==''||d.layerId!=null||d.parentId!=null||
     (d.partitionId!=null&&d.partitionId!=='')||d.unusedInnerLayers!==undefined&&
     (!Array.isArray(d.unusedInnerLayers)||d.unusedInnerLayers.length)){
   viaMissing.push({...source,issue:'unresolved-via-span'});continue;
  }
  if(x===null||y===null||!hole||hole<0||!outer||outer<=hole||outer>1e8){
   viaMissing.push({...source,issue:'unsupported-via-geometry'});continue;
  }
  const id=JSON.stringify(['via',atom.id]);
  sources.push({...source,shape_id:id,hole_ticks:hole});
  viaShapes.push({id,center:[x,y],size:[outer,outer],angle:0,type:'ELLIPSE'});
 }
 const viaIds=new Map(sources.map(s=>[s.shape_id,s]));
 const combined=inspectShapes([...local.shapes,...fixed,...viaShapes],placement.target.bounds,local.gap,run);
 const projected=new Set(through_holes.map(p=>p.id));
 const hits=combined.pairs.filter(p=>moving.has(p.a)&&viaIds.has(p.b)).map(p=>{
  const via=viaIds.get(p.b)!;
  return {module_pad:p.a,via_id:via.id,reason:p.reason,locked:via.locked,target_net:via.net};
 });
 const vias={sources,shapes:viaShapes,missing:viaMissing,hits,model:'filled-normal-via-top-envelope'};
 const conflicts=combined.pairs.filter(p=>moving.has(p.a)&&!moving.has(p.b)&&!viaIds.has(p.b))
  .map(p=>({module_pad:p.a,fixed_pad:p.b,reason:p.reason,basis:projected.has(p.b)?'filled-through-envelope':'top-pad'}));
 const traces=inspectTraces(doc,mode,local.shapes,new Map(placement.pads.map(p=>[p.id,p.source_net])),placement.target.bounds,local.gap,run);
 const {outline,pours,incomplete:regionGap}=inspectRegions(doc,local.shapes,local.gap,run);
 const incomplete=missing.length||traces.missing.length||viaMissing.length||regionGap;
 return {mode,board:binding.board,pcb_uuid:uuid,path:binding.path,sha256,inventory,fixed,through_holes,missing,conflicts,traces,vias,
  folder_inventory:'manifest' in project?project.inventory:undefined,
  outline,pours,
  state:outline.outside?.length||conflicts.length||hits.length||traces.hits.some(h=>h.relation==='different-name')?'conflicts':incomplete?'incomplete':
   traces.hits.length?'trace-review':'no-observed-conflicts',
  coverage:incomplete?'partial':'observed-component-pads-top-lines-and-normal-vias',scope:'module-vs-fixed-template-pads-top-lines-and-normal-vias',drc:'not-run'};
}
