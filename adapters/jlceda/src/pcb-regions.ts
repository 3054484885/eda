import type {SourceDocument,SourceAtom} from './source-snapshot.js';
import {pcbCoordinateTicks} from './source-pcb-centers.js';
import {inspectShapes,type Shape,type ClearanceRequest} from './pcb-relative.js';

function rectangle(atom:SourceAtom){
 const d=atom.data,p=d?.path;
 if(atom.type!=='POLY'||d?.layerId!==11||d.polyType!=='BOARD_OUTLINE'||d.parentId!=null||
    (d.partitionId!=null&&d.partitionId!=='')||!Array.isArray(p)||p.length!==7||p[0]!=='R'||p[5]!==0||p[6]!==0)return null;
 const x=pcbCoordinateTicks(p[1]),y=pcbCoordinateTicks(p[2]),w=pcbCoordinateTicks(p[3]),h=pcbCoordinateTicks(p[4]);
 if(x===null||y===null||!w||!h||w<0||h<0||x+w>1e9||y-h< -1e9)return null;
 return [x,y-h,x+w,y];
}

function envelope(a:SourceAtom):Shape|null{
 const d=a.data,rings=d?.path;
 if(!d||d.parentId!=null||(d.partitionId!=null&&d.partitionId!=='')||!Array.isArray(rings)||rings.length!==1)return null;
 const p=rings[0];
 if(!Array.isArray(p)||p.length<9||p.length%2!==1||p[2]!=='L'||p[0]!==p.at(-2)||p[1]!==p.at(-1))return null;
 let left=Infinity,bottom=Infinity,right=-Infinity,top=-Infinity;
 for(let i=0;i<p.length;i+=2){
  if(i===2)i++;
  const x=pcbCoordinateTicks(p[i]),y=pcbCoordinateTicks(p[i+1]);
  if(x===null||y===null)return null;
  left=Math.min(left,x);right=Math.max(right,x);bottom=Math.min(bottom,y);top=Math.max(top,y);
 }
 if(left===right||bottom===top)return null;
 // Expand by one tick when an odd span has a half-tick midpoint.
 const x=Math.floor((left+right)/2),y=Math.floor((bottom+top)/2),size=[2*(right-x),2*(top-y)];
 if(size.some(v=>v>1e8))return null;
 return {id:JSON.stringify(['pour-envelope',a.id]),center:[x,y],size,type:'RECT',angle:0};
}

export function inspectRegions(doc:SourceDocument,shapes:Shape[],gap:number,run:(r:ClearanceRequest)=>unknown){
 const active=doc.atoms.filter(a=>!a.deleted);
 const edges=active.filter(a=>a.type!=='LAYER'&&(a.data?.layerId===11||a.data?.polyType==='BOARD_OUTLINE'));
 const layers=active.filter(a=>a.type==='LAYER'&&(a.data?.layerId===11||a.data?.layerType==='OUTLINE'));
 const layer=layers[0]?.data;
 const bounds=layers.length===1&&layer?.layerId===11&&layer.layerType==='OUTLINE'&&layer.use===true&&edges.length===1?
  rectangle(edges[0]!):null;
 const ref=(a:SourceAtom)=>({id:a.id,line:a.line});
 const outline={sources:edges.map(ref),layers:layers.map(ref),bounds,
  outside:bounds?inspectShapes(shapes,bounds,0,run).outside:null,
  model:bounds?'rectangle-centerline':'unresolved',edge_clearance:'not-checked'};
 const parents=active.filter(a=>a.type==='POUR'),ids=new Set(parents.map(a=>a.id));
 const results=new Map<string,SourceAtom[]>(),issues=[];
 for(const a of active){
  if(a.type!=='POURED')continue;
  let key:unknown;
  try{key=JSON.parse(a.id);}catch{key=null;}
  if(!Array.isArray(key)||key.length!==2||key[0]!=='POURED'||typeof key[1]!=='string'||!ids.has(key[1])){
   issues.push({...ref(a),issue:'invalid-or-orphan-result'});continue;
  }
  const group=results.get(key[1])??[];group.push(a);results.set(key[1],group);
 }
 const boxes:Shape[]=[];
 const definitions=parents.map(a=>{
  const box=a.data?.layerId===1?envelope(a):null;
  if(box)boxes.push(box);
  const group=results.get(a.id)??[],fills=group[0]?.data?.pourFill;
  const status=!group.length?'missing':group.length!==1?'ambiguous':!Array.isArray(fills)?'invalid':
   !fills.length?'empty':'present';
  return {...ref(a),layer:a.data?.layerId??null,net:a.data?.netName??null,results:group.map(ref),status,
   envelope_id:box?.id??null,fill_count:group.length===1&&Array.isArray(fills)?fills.length:null};
 });
 const pads=new Set(shapes.map(s=>s.id)),regions=new Set(boxes.map(s=>s.id));
 const candidates=boxes.length?inspectShapes([...shapes,...boxes],bounds??[-1e9,-1e9,1e9,1e9],gap,run).pairs
  .filter(p=>pads.has(p.a)&&regions.has(p.b)).map(p=>({module_pad:p.a,envelope_id:p.b,envelope_reason:p.reason})):[];
 const pours={definitions,issues,boxes,candidates,geometry:'definition-envelope-only',freshness:'not-verified'};
 return {outline,pours,incomplete:!bounds||issues.length>0||definitions.some(d=>d.layer!==2||d.status!=='present')};
}
