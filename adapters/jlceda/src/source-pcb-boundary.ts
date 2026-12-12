/** Rectangle is caller intent, never an automatically inferred functional boundary. */
import {extractPcbModule} from './source-pcb-module.js';
import {pcbCoordinateTicks} from './source-pcb-centers.js';
import type {BoundProject} from './source-context.js';
const object=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v);
export function preparePcbBoundary(project:BoundProject,pcbUuid:string,componentIds:unknown,region:unknown){
 if(!object(region)||Object.keys(region).length!==4||region.schema_version!==1||region.unit!=='mil'||
  typeof region.evidence!=='string'||!region.evidence.trim()||region.evidence.length>8192||!Array.isArray(region.bounds)||region.bounds.length!==2)
  throw new Error('Explicit PCB rectangular region, mil and evidence required');
 const bounds=region.bounds.map(p=>{
  if(!Array.isArray(p)||p.length!==2)throw new Error('Invalid PCB region point');
  const result=p.map(pcbCoordinateTicks);
  if(result.some(v=>v===null||Math.abs(v)>100000000))throw new Error('PCB region outside exact coordinate budget');
  return result as number[];
 });
 if(bounds[0]![0]!>=bounds[1]![0]!||bounds[0]![1]!>=bounds[1]![1]!)throw new Error('PCB region requires positive area');
 const module=extractPcbModule(project,pcbUuid,componentIds);
 const segments:Array<{id:string;net:string;layer:number;width:number;start:number[];end:number[]}>=[];
 const unsupported=[];
 const sources=[];
 for(const n of module.net_context)for(const a of n.atoms){
  if(a.atom.type!=='LINE'){unsupported.push({source:a.source,type:a.atom.type,reason:'non-line-copper-not-clipped'});continue;}
  const d=a.atom.data??{},values=[d.startX,d.startY,d.endX,d.endY,d.width].map(pcbCoordinateTicks);
  if(values.some(v=>v===null||Math.abs(v)>100000000)||values[4]!<=0||
   (values[0]===values[2]&&values[1]===values[3])||!Number.isSafeInteger(d.layerId)||Number(d.layerId)<1||Number(d.layerId)>4096){
   unsupported.push({source:a.source,type:a.atom.type,reason:'unsupported-line-geometry'});continue;
  }
  segments.push({id:a.atom.id,net:n.name,layer:d.layerId as number,width:values[4]!,start:[values[0]!,values[1]!],end:[values[2]!,values[3]!]});
  sources.push({id:a.atom.id,source:a.source,original:a.atom});
 }
 if(segments.length>8192)throw new Error('PCB boundary segment budget exceeded');
 return {schema_version:1,kind:'jlceda-source-pcb-boundary-preparation',module,region:structuredClone(region),
  request:{schema_version:1,unit:'pcb-mil-1e-4',bounds,segments},sources,unsupported,
  summary:{segments:segments.length,unclipped_net_atoms:unsupported.length},
  assessment:{region:'caller-declared-not-functional-module-proof',copy_ready:false,host_write:'not-run'},
  limits:['Only centerlines from touched nonempty source net names are clipped, on every reported layer; a rectangle does not establish functional ownership.',
   'Line width is retained but swept copper area, clearance, pads, vias, arcs and pours are not clipped or checked.',
   'Boundary intersections are geometric candidates, not electrical ports. Same-net disconnected islands remain possible.',
   'Exact rational coordinates must be resolved against target grid/constraints before any generation. No automatic rounding, host writing or DRC acceptance.']};
}
