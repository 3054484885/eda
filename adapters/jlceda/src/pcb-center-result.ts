/** Check complete transport and match inventories; not an independent geometry engine. */
import type {preparePcbCenters} from './source-pcb-centers.js';
type Request=ReturnType<typeof preparePcbCenters>['request'];
const object=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v);
function keys(v:unknown,names:string[]):asserts v is Record<string,unknown>{
 if(!object(v)||Object.keys(v).length!==names.length||names.some(n=>!Object.hasOwn(v,n)))throw new Error('Invalid PCB center result keys');
}
function point(v:unknown):asserts v is number[]{
 if(!Array.isArray(v)||v.length!==2||v.some(n=>!Number.isSafeInteger(n)||Math.abs(n)>2000000000))throw new Error('Invalid PCB center result point');
}
export function validatePcbCenterResult(value:unknown,request:Request){
 keys(value,['schema_version','kind','unit','frame','rows','electrical_connectivity','pad_shape']);
 if(value.schema_version!==1||value.kind!=='pcb-pad-center-transform'||value.unit!==request.unit||value.frame!==request.frame||
  value.electrical_connectivity!=='not-verified'||value.pad_shape!=='not-transformed'||!Array.isArray(value.rows)||value.rows.length!==request.pads.length)
  throw new Error('Invalid PCB center result envelope');
 let total=0;
 for(let i=0;i<value.rows.length;i++){
  const row:unknown=value.rows[i],pad=request.pads[i]!;
  keys(row,['id','point','same_net_exact','same_net_near','other_or_unknown_net']);point(row.point);
  if(row.id!==pad.id)throw new Error('PCB center row identity mismatch');
  const seen=new Set<string>();
  for(const category of ['same_net_exact','same_net_near','other_or_unknown_net']){
   const hits=row[category];if(!Array.isArray(hits))throw new Error('PCB center hit list required');
   for(const hit of hits){
    keys(hit,category==='other_or_unknown_net'?['endpoint_id','delta','distance_squared','net']:['endpoint_id','delta','distance_squared']);point(hit.delta);
    if(typeof hit.endpoint_id!=='string'||seen.has(hit.endpoint_id))throw new Error('Repeated PCB center hit');
    seen.add(hit.endpoint_id);if(++total>65536)throw new Error('PCB center match budget exceeded');
    const end=request.endpoints.find(e=>e.id===hit.endpoint_id);
    if(!end||end.layer!==pad.layer)throw new Error('Unknown PCB center hit endpoint or layer');
    const dx=end.point[0]!-row.point[0]!,dy=end.point[1]!-row.point[1]!;
    if(Math.abs(dx)>request.tolerance||Math.abs(dy)>request.tolerance)throw new Error('PCB center hit outside tolerance');
    const distance=dx*dx+dy*dy;
    if(distance>request.tolerance**2||hit.delta[0]!==dx||hit.delta[1]!==dy||hit.distance_squared!==distance)
     throw new Error('PCB center hit distance mismatch');
    const same=pad.net!==''&&end.net!==''&&pad.net===end.net;
    if(category==='other_or_unknown_net'?(same||hit.net!==end.net):(!same||(category==='same_net_exact')!==(distance===0)))
     throw new Error('PCB center hit net or exactness mismatch');
   }
  }
  for(const end of request.endpoints){
   if(end.layer!==pad.layer)continue;
   const dx=end.point[0]!-row.point[0]!,dy=end.point[1]!-row.point[1]!;
   if(Math.abs(dx)<=request.tolerance&&Math.abs(dy)<=request.tolerance&&dx*dx+dy*dy<=request.tolerance**2&&!seen.has(end.id))
    throw new Error('Incomplete PCB center hit inventory');
  }
 }
 return {pads:value.rows.length,hits:total,scope:'transport-and-hit-inventory-only',transform_semantics:'not-independently-verified'};
}
