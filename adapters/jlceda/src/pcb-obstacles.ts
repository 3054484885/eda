import {sourceBindings,type BoundProject} from './source-context.js';
import {prepareFixedCenters,type preparePcbCenters} from './source-pcb-centers.js';
import {validatePcbCenterResult} from './pcb-center-result.js';
import {copperShape,inspectShapes,type ClearanceRequest,type Shape,type planRelativePlacement} from './pcb-relative.js';

type Prep=ReturnType<typeof preparePcbCenters>;
type Placement=ReturnType<typeof planRelativePlacement>;
export function inspectBoardObstacles(project:BoundProject,uuid:string,mode:'move'|'copy',prep:Prep,
 placement:Placement,run:(r:Prep['request']|ClearanceRequest)=>unknown){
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
 const inventory=[];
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
    if(!entry||d.footprintPrimitives!=null){missing.push({id:key,issues:problems.get(key)??['unknown-instance-geometry']});continue;}
    if(entry.point.some(v=>Math.abs(v)>1e9)){missing.push({id:key,issues:['outside-kernel-range']});continue;}
    try{
     const shape=copperShape(entry.pad,entry.point,p.atom.data);
     fixed.push({...shape,id:JSON.stringify(['fixed',id,p.atom.id])});
    }catch(e){
     if(!(e instanceof Error)||!e.message.startsWith('Unsupported PCB copper shape:'))throw e;
     missing.push({id:key,issues:['unsupported-copper-shape']});
    }
   }
  }
 }
 const moving=new Set(local.shapes.map(s=>s.id));
 const combined=inspectShapes([...local.shapes,...fixed],placement.target.bounds,local.gap,run);
 const conflicts=combined.pairs.filter(p=>moving.has(p.a)&&!moving.has(p.b))
  .map(p=>({module_pad:p.a,fixed_pad:p.b,reason:p.reason}));
 return {mode,board:binding.board,pcb_uuid:uuid,path:binding.path,sha256,inventory,fixed,missing,conflicts,
  state:conflicts.length?'conflicts':missing.length?'incomplete':'no-observed-conflicts',
  coverage:missing.length?'partial':'observed-component-pads',scope:'module-vs-fixed-template-pads-only',drc:'not-run'};
}
