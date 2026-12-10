import {spawnSync} from 'node:child_process';
import {readFileSync,realpathSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {requireDPath,parseEnvelope} from './probe.js';
import {inspectNativeSchematicV3} from './native-schematic-inventory-v3.js';
import {compareNativeSchPcb} from './native-sch-pcb-correspondence.js';
import type {NativeObject} from './native-records.js';
const coordinate=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&Math.abs(v)<=10000000;
const translated=(p:NativeObject)=>coordinate(p.x)&&coordinate(p.y)&&p.yAxisDirection==='up';
export function inspectNativeWireEndpoints(source:string,page_uuid:string,kernel:string){
  const binary=requireDPath(realpathSync(requireDPath(kernel))),binaryBytes=readFileSync(binary);
  const schematic=inspectNativeSchematicV3(source),page=schematic.documents.find(d=>d.uuid===page_uuid&&d.doc_type==='SCH_PAGE');
  if(!page)throw new Error('Selected schematic page not found');
  const rows=page.records.filter(r=>r.payload!==null),wires=rows.filter(r=>r.outer.type==='WIRE'),issues:string[]=[];
  const groups=wires.map(w=>{
    const attrs=rows.filter(r=>r.outer.type==='ATTR'&&r.payload!.parentId===w.raw_id&&r.payload!.key==='NET');
    const net=attrs.length===1&&typeof attrs[0]!.payload!.value==='string'&&attrs[0]!.payload!.value!==''?attrs[0]!.payload!.value as string:null;
    return {id:w.raw_id!,record:w,net_attributes:attrs,net,state:net===null?'unknown-net-declaration':'named-declaration'};
  });
  const lines=rows.filter(r=>r.outer.type==='LINE'),segments:Array<{id:string;group:string;start:number[];end:number[]}>=[];
  const line_observations=lines.map(line=>{
    const p=line.payload!,problems:string[]=[];
    if(typeof p.lineGroup!=='string'||!groups.some(g=>g.id===p.lineGroup))problems.push('missing-live-wire-group');
    if(p.yAxisDirection!=='up'||![p.startX,p.startY,p.endX,p.endY].every(coordinate))problems.push('unsupported-line-coordinates');
    if(p.startX===p.endX&&p.startY===p.endY)problems.push('zero-length-line');
    if(p.startX!==p.endX&&p.startY!==p.endY)problems.push('unsupported-diagonal-line');
    if(!problems.length)segments.push({id:line.raw_id!,group:p.lineGroup as string,start:[p.startX as number,p.startY as number],end:[p.endX as number,p.endY as number]});
    return {record:line,issues:problems};
  });
  if(line_observations.some(l=>l.issues.length))issues.push('unsupported-or-orphan-lines');
  if(groups.some(g=>!segments.some(s=>s.group===g.id)))issues.push('wire-without-supported-lines');
  if(schematic.unresolved_instance_attributes.length)issues.push('unresolved-schematic-attributes');
  const pins:Array<{id:string;origin:number[];local:number[]}>=[];
  const components=schematic.components.filter(c=>c.page_uuid===page_uuid&&c.symbol_doc_type===2);
  const observations=components.flatMap(c=>c.pins.map(pin=>{
    const component=rows.find(r=>r.raw_id===c.id)!,symbol=schematic.documents.find(d=>d.uuid===c.symbol_uuid)!,pr=symbol.records.find(r=>r.raw_id===pin.id)!;
    const cp=component.payload!,pp=pr.payload!,problems:string[]=[];
    if(c.symbol_resolution!=='resolved'||!translated(cp)||!translated(pp)||cp.rotation!==0||cp.isMirror!==false)problems.push('unsupported-pin-transform');
    if(c.instance_pin_attributes.some(a=>['Pin Number','Pin Name','Pin Type','NO_CONNECT'].includes(a.key)))problems.push('unresolved-effective-pin-attributes');
    const id=JSON.stringify([c.id,pin.id]);
    if(!problems.length)pins.push({id,origin:[cp.x as number,cp.y as number],local:[pp.x as number,pp.y as number]});
    return {id,component_id:c.id,pin,component_record:component,pin_record:pr,issues:problems};
  }));
  const request={schema_version:1,unit:'sch-raw-0.01inch',axis:'up',pins,segments};
  const run=spawnSync(binary,[],{input:JSON.stringify(request),encoding:'utf8',timeout:15000,maxBuffer:16*1024*1024,windowsHide:true});
  if(run.error||run.status!==0||run.stderr)throw new Error('Endpoint kernel failed');
  const result=parseEnvelope('{"ok":true,"value":'+run.stdout+'}');
  if(result===null||typeof result!=='object'||Array.isArray(result))throw new Error('Invalid endpoint result');
  const output=result as {schema_version?:unknown;kind?:unknown;rows?:unknown};
  if(output.schema_version!==1||output.kind!=='exact-wire-endpoints'||!Array.isArray(output.rows)||output.rows.length!==pins.length)throw new Error('Invalid endpoint result rows');
  type Hit={segment_id:string;group:string};type Geometry={id:string;point:number[];endpoint_hits:Hit[];interior_hits:Hit[]};
  const geometry=output.rows as Geometry[];
  const seen=new Set<string>();
  for(const g of geometry){
    if(g===null||typeof g!=='object'||typeof g.id!=='string'||seen.has(g.id)||!pins.some(p=>p.id===g.id)||
      !Array.isArray(g.point)||g.point.length!==2||!g.point.every(v=>Number.isSafeInteger(v)&&Math.abs(v)<=20000000)||
      !Array.isArray(g.endpoint_hits)||!Array.isArray(g.interior_hits))throw new Error('Invalid endpoint geometry');
    seen.add(g.id);
    for(const hits of [g.endpoint_hits,g.interior_hits]){
      const ids=new Set<string>();
      for(const h of hits){if(h===null||typeof h!=='object'||typeof h.segment_id!=='string'||typeof h.group!=='string'||ids.has(h.segment_id)||!segments.some(s=>s.id===h.segment_id&&s.group===h.group))throw new Error('Invalid endpoint hit reference');ids.add(h.segment_id);}
    }
  }
  // The binary is explicitly selected, fingerprinted and treated as trusted computation, not model output.
  const pin_nets=observations.map(o=>{
    const g=geometry.find(r=>r.id===o.id),problems=[...o.issues,...issues];
    const ids=[...new Set(g?.endpoint_hits.map(h=>h.group)??[])],matches=groups.filter(w=>ids.includes(w.id));
    if(g?.interior_hits.length)problems.push('pin-on-line-interior');
    if(ids.length!==1)problems.push(ids.length?'multiple-wire-groups':'no-wire-endpoint');
    const net=matches.length===1?matches[0]!.net:null;
    if(net===null)problems.push('unknown-net-declaration');
    return {...o,geometry:g??null,wire_groups:matches,issues:problems,net,
      state:problems.length?'unresolved':'endpoint-net-declaration-candidate'};
  });
  return {schema_version:1,kind:'jlceda-native-wire-endpoints',source_sha256:schematic.source_sha256,selection:{page_uuid},
    kernel_sha256:createHash('sha256').update(binaryBytes).digest('hex'),request,result:output,groups,line_observations,pin_nets,issues,
    counts:{pins:observations.length,candidates:pin_nets.filter(p=>p.state==='endpoint-net-declaration-candidate').length,unresolved:pin_nets.filter(p=>p.state==='unresolved').length},
    pin_origin_interpretation:'candidate-unverified',electrical_connectivity:'not-verified',host_verification:'not-run',design_use:'not-authorized'};
}
export function compareNativeWirePcb(schematicSource:string,pcbSource:string,page_uuid:string,pcb_uuid:string,kernel:string){
  const identity=compareNativeSchPcb(schematicSource,pcbSource,page_uuid,pcb_uuid),endpoints=inspectNativeWireEndpoints(schematicSource,page_uuid,kernel);
  const rows=identity.rows.flatMap(row=>row.pin_rows.map(pin=>{
    const component=row.schematic_components.length===1?row.schematic_components[0]:undefined;
    const observed=component&&pin.schematic_pins.length===1?endpoints.pin_nets.filter(n=>n.component_id===component.id&&n.pin.id===pin.schematic_pins[0]!.id):[];
    const declarations=pin.pcb_pads.flatMap(p=>p.declarations.filter(d=>d.payload_state==='object'));
    const known=row.state==='identity-and-number-candidate'&&pin.state==='unique-number-candidate'&&observed.length===1&&observed[0]!.state==='endpoint-net-declaration-candidate'&&declarations.length===1&&declarations[0]!.issues.length===0;
    const s=known?observed[0]!.net:null,p=known?declarations[0]!.net.value:null;
    return {unique_id:row.unique_id,number:pin.number,schematic_observations:observed,pcb_declarations:declarations,
      state:!known?'unresolved':s===p?'equal-declaration':'different-declaration',schematic_net:s,pcb_net:p};
  }));
  return {schema_version:1,kind:'jlceda-native-wire-pcb-comparison',identity,endpoints,rows,
    counts:{pins:rows.length,equal_declarations:rows.filter(r=>r.state==='equal-declaration').length,different_declarations:rows.filter(r=>r.state==='different-declaration').length,unresolved:rows.filter(r=>r.state==='unresolved').length},
    project_synchronization:'unknown',electrical_connectivity:'not-verified',host_verification:'not-run',design_use:'not-authorized'};
}
