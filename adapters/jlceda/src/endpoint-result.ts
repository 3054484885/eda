/** Transport validation only; the fingerprinted C++ kernel owns geometry. */
import {validateWireGeometry} from './wire-geometry-result.js';
export function validateEndpointResult(result:unknown,request:{schema_version?:number;pins:Array<{id:string}>;segments:Array<{id:string;group:string}>;points?:Array<{id:string;group:string}>}):number {
 const object=(v:unknown,keys:string[]):v is Record<string,any>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
 const v4=request.schema_version===4,v3=request.schema_version===3||v4;
 if(!object(result,['schema_version','kind','unit','axis','rows','electrical_connectivity',...(v4?['wire_geometry']:[])])||result.schema_version!==(v4?4:v3?3:2)||result.kind!=='exact-wire-endpoints'||result.unit!=='sch-raw-0.01inch'||result.axis!=='up'||result.electrical_connectivity!=='not-verified'||!Array.isArray(result.rows)||result.rows.length!==request.pins.length)throw new Error('Endpoint result contract differs');
 if(v4)validateWireGeometry(result.wire_geometry,request);
 const pins=new Set(request.pins.map(p=>p.id)),segments=new Map(request.segments.map(s=>[s.id,s.group]));
 const points=new Map((request.points??[]).map(p=>[p.id,p.group]));
 const seen=new Set<string>();let hits=0;
 for(const row of result.rows){
  if(!object(row,['id','point','endpoint_hits','interior_hits',...(v3?['point_hits']:[])])||typeof row.id!=='string'||seen.has(row.id)||!pins.has(row.id)||!Array.isArray(row.point)||row.point.length!==2||!row.point.every((v:unknown)=>typeof v==='number'&&Number.isSafeInteger(v)&&Math.abs(v)<=20000000))throw new Error('Invalid endpoint row');
  seen.add(row.id);const segmentIds=new Set<string>();
  for(const key of ['endpoint_hits','interior_hits']){
   if(!Array.isArray(row[key]))throw new Error('Invalid endpoint hits');
   for(const h of row[key]){
    if(!object(h,['segment_id','group'])||typeof h.segment_id!=='string'||typeof h.group!=='string'||segmentIds.has(h.segment_id)||segments.get(h.segment_id)!==h.group||++hits>65536)throw new Error('Invalid endpoint hit reference');
    segmentIds.add(h.segment_id);
   }
  }
  if(v3){
   if(!Array.isArray(row.point_hits))throw new Error('Invalid point hits');
   for(const h of row.point_hits){
    if(!object(h,['point_id','group'])||typeof h.point_id!=='string'||typeof h.group!=='string'||segmentIds.has(h.point_id)||points.get(h.point_id)!==h.group||++hits>65536)throw new Error('Invalid point hit reference');
    segmentIds.add(h.point_id);
   }
  }
 }
 return hits;
}
