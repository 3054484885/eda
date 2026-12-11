/** Transport validation only; the fingerprinted C++ kernel owns geometry. */
export function validateEndpointResult(result:unknown,request:{pins:Array<{id:string}>;segments:Array<{id:string;group:string}>}):number {
 const object=(v:unknown,keys:string[]):v is Record<string,any>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
 if(!object(result,['schema_version','kind','unit','axis','rows','electrical_connectivity'])||result.schema_version!==2||result.kind!=='exact-wire-endpoints'||result.unit!=='sch-raw-0.01inch'||result.axis!=='up'||result.electrical_connectivity!=='not-verified'||!Array.isArray(result.rows)||result.rows.length!==request.pins.length)throw new Error('Endpoint result contract differs');
 const pins=new Set(request.pins.map(p=>p.id)),segments=new Map(request.segments.map(s=>[s.id,s.group]));
 const seen=new Set<string>();let hits=0;
 for(const row of result.rows){
  if(!object(row,['id','point','endpoint_hits','interior_hits'])||typeof row.id!=='string'||seen.has(row.id)||!pins.has(row.id)||!Array.isArray(row.point)||row.point.length!==2||!row.point.every((v:unknown)=>typeof v==='number'&&Number.isSafeInteger(v)&&Math.abs(v)<=20000000))throw new Error('Invalid endpoint row');
  seen.add(row.id);const segmentIds=new Set<string>();
  for(const key of ['endpoint_hits','interior_hits']){
   if(!Array.isArray(row[key]))throw new Error('Invalid endpoint hits');
   for(const h of row[key]){
    if(!object(h,['segment_id','group'])||typeof h.segment_id!=='string'||typeof h.group!=='string'||segmentIds.has(h.segment_id)||segments.get(h.segment_id)!==h.group||++hits>65536)throw new Error('Invalid endpoint hit reference');
    segmentIds.add(h.segment_id);
   }
  }
 }
 return hits;
}
