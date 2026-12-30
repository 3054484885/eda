import {observeEnetPages} from './enet-page-census.js';
import type {SourceAtom} from './source-snapshot.js';
import type {joinWireTrace} from './source-wire-trace.js';

function claim(a:SourceAtom){
  const data=a.data!,v=data.valueVisible;
  return {id:a.id,line:a.line,parent:data.parentId,value:data.value,
    visibility:v===true?'visible':v===false?'hidden':v==null?'unspecified':'invalid'};
}

// NET is a literal page-local ATTR declaration. Visibility only describes its text.
export function observePageWireClaims(...args:Parameters<typeof observeEnetPages>){
  return pageWireClaims(args[0],observeEnetPages(...args));
}

export function pageWireClaims(project:Parameters<typeof observeEnetPages>[0],census:ReturnType<typeof observeEnetPages>){
  const bindings=new Map(project.bindings.filter(b=>b.doc_type==='SCH_PAGE').map(b=>[b.uuid,b]));
  const byName=new Map<string,string[]>(),declared=new Map<string,Set<string>>();
  for(const pin of census.pins){
    if(!pin.net.trim())continue;
    const endpoints=byName.get(pin.net)??[];
    endpoints.push(pin.pointer);
    byName.set(pin.net,endpoints);
  }
  const pages=census.pages.map(({uuid,path,sha256,board})=>{
    const doc=bindings.get(uuid)!.observation.documents.find(d=>d.doc_type==='SCH_PAGE'&&d.uuid===uuid);
    if(!doc)throw Error('Missing bound schematic document');
    const groups=new Map<string,ReturnType<typeof claim>[]>();
    const members=new Map<string,{id:string;line:number}[]>();
    const active=doc.atoms.filter(a=>!a.deleted);
    for(const a of active)if(a.type==='WIRE'){
      groups.set(a.id,[]);
      members.set(a.id,[]);
    }
    const unassigned_lines=[];
    for(const {id,line,type,data} of active)if(type==='LINE'){
      const parent=data?.lineGroup;
      const target=typeof parent==='string'?members.get(parent):undefined;
      if(target)target.push({id,line});
      else unassigned_lines.push({id,line,parent});
    }
    const orphan_claims:ReturnType<typeof claim>[]=[];
    for(const a of active)if(a.type==='ATTR'&&a.data?.key==='NET'){
      const row=claim(a);
      const target=typeof row.parent==='string'?groups.get(row.parent):undefined;
      (target??orphan_claims).push(row);
    }
    const wires=active.filter(a=>a.type==='WIRE').map(({id,line})=>{
      const claims=groups.get(id)!,value=claims[0]?.value;
      const state=!claims.length?'missing':claims.length>1?'multiple':typeof value!=='string'?'invalid':
        value===''?'empty':!value.trim()?'blank':'named';
      const name=state==='named'?value as string:null;
      if(name!==null){
        const ids=declared.get(name)??new Set<string>();
        ids.add(uuid);
        declared.set(name,ids);
      }
      return {id,line,lines:members.get(id)!,claims,state,name,exported:name===null?null:byName.has(name)};
    });
    return {uuid,path,sha256,board,wires,orphan_claims,unassigned_lines};
  });
  const nets=[...byName].map(([name,endpoints])=>({name,pins:endpoints.length,endpoints,
    declared_pages:[...declared.get(name)??[]]}));
  const wires=pages.flatMap(p=>p.wires),claims=wires.flatMap(w=>w.claims);
  const count=(v:string)=>claims.filter(c=>c.visibility===v).length;
  return {schema_version:1,kind:'jlceda-page-wire-claims',active_page:census.active_page,export_source:census.export_source,
    inventory:census.inventory,manifest_sha256:census.manifest_sha256,pages,nets,
    summary:{wires:wires.length,lines:wires.reduce((n,w)=>n+w.lines.length,0),
      unassigned_lines:pages.reduce((n,p)=>n+p.unassigned_lines.length,0),
      claims:claims.length,visible:count('visible'),hidden:count('hidden'),
      unspecified:count('unspecified'),invalid_visibility:count('invalid'),
      orphan_claims:pages.reduce((n,p)=>n+p.orphan_claims.length,0),missing:wires.filter(w=>w.state==='missing').length,
      empty:wires.filter(w=>w.state==='empty').length,
      export_nets:nets.length,export_without_wire:nets.filter(n=>!n.declared_pages.length).length,
      blank_export_pins:census.pins.filter(p=>!p.net.trim()).length},
    hidden_nets:'unknown',hierarchical_blocks:'unknown',engineering_verified:false,engineering_gate:'blocked',
    design_wide_coverage:'unverified',revision_authority:'unknown',connectivity:'not-inferred'};
}

export type TracePin=ReturnType<typeof joinWireTrace>['pins'][number];
// Only in-process observations from the same native capture. Never infer a name from the wire ID.
export function validatedWirePins(report:ReturnType<typeof observePageWireClaims>,direct:TracePin[],relative:TracePin[]){
  const page=report.pages.find(p=>p.uuid===report.active_page)!;
  const wires=new Map(page.wires.map(w=>[w.id,w]));
  const members=new Map(page.wires.flatMap(w=>w.lines.map(l=>[l.id,{group:w.id,line:l.line}] as const)));
  const result:Array<{pin:TracePin;basis:string}>=[];
  const seen=new Set<string>(),pointers=new Set<string>();
  for(const [basis,pins] of [['direct',direct],['device-canvas-relative',relative]] as const){
    for(const pin of pins){
      const src=pin.component_source,ep=pin.exported;
      if(src.document_uuid!==page.uuid||src.path!==page.path||src.sha256!==page.sha256||seen.has(pin.id)||
        (ep&&pointers.has(ep.pointer)))throw Error('Wire pin census mismatch');
      seen.add(pin.id);
      if(ep)pointers.add(ep.pointer);
      for(const {group,source,hits} of pin.contacts){
        if(source.document_uuid!==page.uuid||source.path!==page.path||source.sha256!==page.sha256||
          source.atom_id!==group||wires.get(group)?.line!==source.line||!hits.length)throw Error('Wire contact source mismatch');
        for(const {geometry_id,source:line} of hits){
          const member=members.get(geometry_id);
          if(member?.group!==group||member.line!==line.line||line.atom_id!==geometry_id||
            line.document_uuid!==page.uuid||line.path!==page.path||line.sha256!==page.sha256)
            throw Error('Wire line source mismatch');
        }
      }
      result.push({pin,basis});
    }
  }
  return result;
}

export function compareUnnamedWires(report:ReturnType<typeof observePageWireClaims>,direct:TracePin[],relative:TracePin[]){
  const page=report.pages.find(p=>p.uuid===report.active_page)!;
  const unnamed=page.wires.filter(w=>w.state==='missing'||w.state==='empty');
  const nets=new Map(report.nets.map(n=>[n.name,n]));
  const contacts=new Map(unnamed.map(w=>[w.id,[] as ReturnType<typeof validatedWirePins>]));
  for(const row of validatedWirePins(report,direct,relative)){
    for(const {group} of row.pin.contacts)contacts.get(group)?.push(row);
  }
  return unnamed.map(w=>{
    const hits=contacts.get(w.id)??[],name=hits[0]?.pin.exported?.net;
    const net=name?nets.get(name):undefined;
    const observed=new Set(hits.map(h=>h.pin.exported?.pointer));
    const equal=net&&hits.length>=2&&hits.length===observed.size&&hits.length===net.pins&&
      hits.every(({pin})=>pin.contacts.length===1&&pin.exported?.net===name)&&net.endpoints.every(p=>observed.has(p));
    return {id:w.id,line:w.line,hits,candidate:equal?name:null,
      state:equal?'same-observed-endpoint-set':'unresolved',source_state:w.state,source_name:w.state==='empty'?'':null};
  });
}
