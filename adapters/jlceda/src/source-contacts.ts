/** Source WIRE identities and geometric incidence; no inferred electrical nets. */
import type {prepareSourceEndpoints} from './source-endpoints.js';
import {validateEndpointResult} from './endpoint-result.js';

type Preparation=ReturnType<typeof prepareSourceEndpoints>;
type Hit={segment_id?:string;point_id?:string;group:string};
type Row={id:string;point:number[];endpoint_hits:Hit[];interior_hits:Hit[];point_hits:Hit[]};

export function observeSourceContacts(preparation:Preparation,result:unknown){
 validateEndpointResult(result,preparation.request);
 const rows=new Map((result as {rows:Row[]}).rows.map(r=>[r.id,r]));
 const geometry=(result as {wire_geometry?:{groups:Array<{group:string;components:string[][]}>;cross_group_intersections:Array<{a_id:string;a_group:string;b_id:string;b_group:string;kind:string;bounds:number[][]}>}}).wire_geometry;
 const lines=new Map(preparation.lines.map(l=>[l.atom.id,l]));
 const groupMap=new Map(preparation.groups.map(g=>[g.id,g]));
 const incidences=new Map<string,Array<{pin_id:string;hit_count:number}>>();
 const pins=preparation.components.flatMap(c=>c.pins.map(p=>{
  const row=rows.get(p.id),byGroup=new Map<string,Array<{kind:string;geometry_id:string;source:Preparation['lines'][number]['source']}>>();
  if(row)for(const [kind,hits] of [['endpoint',row.endpoint_hits],['interior',row.interior_hits],['point',row.point_hits]] as const){
   for(const h of hits){
    const geometryId=kind==='point'?h.point_id!:h.segment_id!,line=lines.get(geometryId);
    if(!line||!groupMap.has(h.group))throw new Error('Contact geometry lacks source');
    const bucket=byGroup.get(h.group)??[];bucket.push({kind,geometry_id:geometryId,source:line.source});byGroup.set(h.group,bucket);
   }
  }
  const contacts=[...byGroup].map(([group,hits])=>{
   const members=incidences.get(group)??[];members.push({pin_id:p.id,hit_count:hits.length});incidences.set(group,members);
   return {group,source:groupMap.get(group)!.source,hits};
  });
  const nc=[...p.no_connect.instance_claims,...p.no_connect.template_claims];
  return {id:p.id,component_source:c.source,pin_source:p.source,number:p.number,
   state:!row?'unsupported-geometry':contacts.length===0?'no-geometric-contact':contacts.length===1?'single-wire-candidate':'multiple-wire-candidates',
   point:row?.point??null,issues:p.issues,contacts,no_connect:p.no_connect,
   nc_contact_observation:contacts.length&&nc.length?'declaration-and-contact-coexist':nc.length?'declaration-without-observed-contact':'no-declaration',
   electrical_connectivity:'not-verified'};
 }));
 const byPin=new Map(pins.map(p=>[p.id,p]));
 const partitions=new Map(geometry?.groups.map(g=>[g.group,g.components]));
 const byWire=new Map<string,Preparation['lines']>();
 for(const line of preparation.lines){
  const group=line.atom.data?.lineGroup;
  if(typeof group!=='string')continue;
  const bucket=byWire.get(group)??[];
  bucket.push(line);byWire.set(group,bucket);
 }
 const groups=preparation.groups.map(g=>{
  const claims=g.net_claims,strings=claims.filter(c=>typeof c.value==='string'),names=strings.map(c=>c.value as string);
  const distinct=[...new Set(names)];
  const state=claims.length===0?'missing':strings.length!==claims.length?'invalid-claim':distinct.length>1?'conflicting-claims':claims.length>1?'repeated-equal-claims':names[0]===''?'empty':'single-nonempty-claim';
  const members=byWire.get(g.id)??[];
  return {id:g.id,source:g.source,net:{state,value:state==='single-nonempty-claim'?names[0]:null,claims},
   geometry_members:members.map(l=>({source:l.source,geometry_kind:l.geometry_kind,issues:l.issues})),
   coverage:members.length===0?'no-members':members.some(l=>l.issues.length)?'partial':'all-members-supported',
   pins:incidences.get(g.id)??[],geometric_components:partitions.get(g.id)??null,
   continuity:'not-verified',electrical_connectivity:'not-verified'};
 });
 // Index equal source names for review only: never merge their WIRE identities.
 const names=new Map<string,string[]>();
 for(const g of groups)if(g.net.state==='single-nonempty-claim'){
  const name=g.net.value!,ids=names.get(name)??[];ids.push(g.id);names.set(name,ids);
 }
 return {schema_version:1,kind:'jlceda-source-wire-contact-candidates',selection:preparation.selection,pins,groups,
  label_components:preparation.components.map(c=>({component_source:c.source,claims:c.labels,
   pin_contacts:c.pins.map(p=>({pin_id:p.id,groups:byPin.get(p.id)!.contacts.map(g=>g.group)})),
   application:'not-applied'})),
  cross_group_intersections:geometry?.cross_group_intersections.map(x=>({...x,a_source:lines.get(x.a_id)!.source,b_source:lines.get(x.b_id)!.source,
   electrical_junction:'not-inferred'}))??null,
  same_name_groups:[...names].filter(([,ids])=>ids.length>1).map(([name,ids])=>({name,groups:ids,scope:'unknown',merge:'not-applied'})),
  summary:{pins:pins.length,wire_groups:groups.length,pin_wire_incidences:pins.reduce((n,p)=>n+p.contacts.length,0),
   pins_without_contact:pins.filter(p=>p.state==='no-geometric-contact').length,unsupported_pins:pins.filter(p=>p.state==='unsupported-geometry').length,
   multiple_wire_pins:pins.filter(p=>p.state==='multiple-wire-candidates').length,
   nc_with_contact:pins.filter(p=>p.nc_contact_observation==='declaration-and-contact-coexist').length,
   partial_wire_groups:groups.filter(g=>g.coverage==='partial').length,electrical_connectivity:'not-verified',host_verification:'not-run'},
  limits:['Groups are source WIRE identities, not proven continuous/electrical networks. Same names are indexed but never merged.',
   'No contact is not NC. NC declarations with contact are observations for review, not a proven design error.',
   'No cross-group junction, label scope, bus, global port, pin swap, PCB mapping or module suitability is inferred.']};
}
