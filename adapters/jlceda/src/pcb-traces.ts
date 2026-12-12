import {pcbCoordinateTicks} from './source-pcb-centers.js';
import type {SourceDocument} from './source-snapshot.js';
import type {ClearanceRequest,Shape} from './pcb-relative.js';

type Line={id:string;start:number[];end:number[];width:number};
export type TraceRequest=Omit<ClearanceRequest,'schema_version'>&{schema_version:3;lines:Line[]};

export function inspectTraces(doc:SourceDocument,mode:'move'|'copy',shapes:Shape[],nets:Map<string,string>,
 bounds:number[],gap:number,run:(request:TraceRequest)=>unknown){
 const sources:Array<{id:string;line:number;layer:number;net:string|null;locked:boolean|null}>=[];
 const lines:Line[]=[],missing=[],excluded=[];
 for(const atom of doc.atoms){
  if(atom.deleted||atom.type!=='LINE')continue;
  const d=atom.data??{},source={id:atom.id,line:atom.line,layer:d.layerId??null};
  if(d.layerId!==1){
   if(typeof d.layerId==='number'&&Number.isSafeInteger(d.layerId)&&d.layerId>1&&d.layerId<=4096)excluded.push(source);
   else missing.push({...source,issue:'unknown-layer'});
   continue;
  }
  const x=pcbCoordinateTicks(d.startX),y=pcbCoordinateTicks(d.startY),u=pcbCoordinateTicks(d.endX),v=pcbCoordinateTicks(d.endY);
  const width=pcbCoordinateTicks(d.width);
  if(x===null||y===null||u===null||v===null||!width||width<0||width>1e8||
     Math.max(Math.abs(x-u),Math.abs(y-v))>4e8||(x-u)**2+(y-v)**2<1000000||d.parentId!=null||
     (d.partitionId!=null&&d.partitionId!=='')){
   missing.push({...source,issue:'unsupported-trace-geometry'});continue;
  }
  lines.push({id:JSON.stringify(['line',atom.id]),start:[x,y],end:[u,v],width});
  sources.push({...source,layer:1,net:typeof d.netName==='string'?d.netName:null,locked:typeof d.locked==='boolean'?d.locked:null});
 }
 const result=run({schema_version:3,unit:'pcb-mil-1e-4',bounds,gap,shapes,lines}) as Record<string,unknown>;
 if(result?.kind!=='pcb-trace-clearance'||result.pads!==shapes.length||result.lines!==lines.length||
    !Array.isArray(result.pairs)||result.pairs.length>65536)throw new Error('Invalid trace result');
 const seen=new Set<number>();
 const hits=result.pairs.map(pair=>{
  if(!Array.isArray(pair)||pair.length!==3)throw new Error('Invalid trace pair');
  const [i,j,reason]=pair;
  if(!Number.isSafeInteger(i)||!Number.isSafeInteger(j)||!shapes[i]||!sources[j]||
    !['contact','below-gap'].includes(reason)||seen.has(j*shapes.length+i))throw new Error('Invalid trace reference');
  seen.add(j*shapes.length+i);
  const pad=shapes[i]!.id,line=sources[j]!,net=nets.get(pad);
  const relation=mode==='copy'?'unmapped-copy':!net||!line.net?'unknown':net===line.net?'same-name':'different-name';
  return {module_pad:pad,line_id:line.id,source_net:net,target_net:line.net,relation,reason,locked:line.locked};
 });
 return {lines,sources,excluded,missing,hits,model:'top-line-round-ends',connectivity:'not-verified'};
}
