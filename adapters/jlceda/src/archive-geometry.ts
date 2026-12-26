/** Match the source-supported subset by original identity, then read archive fields. */
import type {prepareScopedPageContacts} from './source-endpoints.js';
import {validateEndpointResult} from './endpoint-result.js';
import {isDeepStrictEqual} from 'node:util';

type Preparation=ReturnType<typeof prepareScopedPageContacts>['preparation'];
type Request=Preparation['request'];
type Locator={document_uuid:string;atom_id:string;line:number};
type RecordRow={uuid:string;id:string;type:string;source_line:number;archive_line:number;data:Record<string,unknown>};

function axis(row:RecordRow){
  const value=Object.hasOwn(row.data,'yAxisDirection')?row.data.yAxisDirection:'down';
  if(value!=='up'&&value!=='down')throw Error('Invalid archive axis');
  return value as 'up'|'down';
}
function point(x:unknown,y:unknown){
  if(![x,y].every(v=>typeof v==='number'&&Number.isSafeInteger(v)&&Math.abs(v)<=10000000))
    throw Error('Unsupported archive coordinate');
  return [x as number,y as number];
}

export function archiveRequest(prep:Preparation,geometry:RecordRow[]):Request{
  const index=new Map<string,RecordRow>();
  for(const row of geometry){
    const key=JSON.stringify([row.uuid,row.id]);
    if(index.has(key)||!Number.isSafeInteger(row.archive_line)||row.archive_line<1)throw Error('Ambiguous archive row');
    index.set(key,row);
  }
  function get(source:Locator,type:string){
    const row=index.get(JSON.stringify([source.document_uuid,source.atom_id]));
    if(!row||row.type!==type||row.source_line!==source.line)throw Error('Unbound archive geometry');
    return row;
  }
  const resolved=new Map(prep.components.flatMap(c=>c.pins.map(pin=>[pin.id,{component:c.source,pin:pin.source}] as const)));
  const lines=new Map(prep.lines.map(l=>[l.atom.id,l.source]));
  function line(id:string,group:string,zero:boolean){
    const source=lines.get(id);
    if(!source)throw Error('Missing line source');
    const row=get(source,'LINE'),p=row.data;
    if(p.lineGroup!==group||zero!==(p.startX===p.endX&&p.startY===p.endY)||
       (p.startX!==p.endX&&p.startY!==p.endY))throw Error('Archive line membership or shape differs');
    return {id:row.id,group:p.lineGroup,start:point(p.startX,p.startY),end:point(p.endX,p.endY),axis:axis(row)};
  }
  const request=prep.request;
  const pins=request.pins.map(({id})=>{
    const sources=resolved.get(id);
    if(!sources)throw Error('Missing instance source');
    const c=get(sources.component,'COMPONENT'),pin=get(sources.pin,'PIN'),rotation=c.data.rotation;
    if(c.data.isMirror!==false||typeof rotation!=='number'||![0,90,180,270].includes(rotation))
      throw Error('Unsupported archive transform');
    return {id,origin:point(c.data.x,c.data.y),local:point(pin.data.x,pin.data.y),
      origin_axis:axis(c),local_axis:axis(pin),rotation};
  });
  const segments=request.segments.map(s=>line(s.id,s.group,false));
  const points=request.points.map(p=>{
    const {id,group,start,axis}=line(p.id,p.group,true);
    return {id,group,point:start,axis};
  });
  return {...request,pins,segments,points};
}

type Result={rows:Array<{id:string}>;wire_geometry:{groups:unknown[];cross_group_intersections:unknown[]}};
export function compareGeometry(source:Request,archive:Request,left:unknown,right:unknown){
  const sourceHits=validateEndpointResult(left,source),archiveHits=validateEndpointResult(right,archive);
  const a=left as Result,b=right as Result;
  const peers=new Map(b.rows.map(row=>[row.id,row]));
  const differences=a.rows.filter(row=>!isDeepStrictEqual(row,peers.get(row.id))).map(row=>row.id);
  if(peers.size!==a.rows.length||a.rows.some(row=>!peers.has(row.id)))throw Error('Pin census differs');
  return {compared_pins:a.rows.length,source_hits:sourceHits,archive_hits:archiveHits,
    differing_pin_ids:differences,wire_groups:a.wire_geometry.groups.length,
    cross_group_intersections:a.wire_geometry.cross_group_intersections.length,
    wire_geometry_equal:isDeepStrictEqual(a.wire_geometry,b.wire_geometry),
    electrical_connectivity:'not-verified'};
}
