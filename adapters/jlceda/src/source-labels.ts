import type {ScopedBoundProject} from './source-context.js';
import {componentClaim} from './source-correspondence.js';
import {validatedWirePins, type TracePin, type observePageWireClaims} from './page-wire-claims.js';

const globalKey='Global Net Name';
const text=(v:unknown):v is string=>typeof v==='string'&&!!v.trim();
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);

// A library UUID is scoped to its source file. A Device reference never replaces a present Symbol claim.
export function pageSymbolKinds(project:ScopedBoundProject){
  let count=0,expanded=0;
  return project.bindings.filter(b=>b.doc_type==='SCH_PAGE').map(b=>{
    const {uuid,path,board,observation}=b;
    const docs=new Map(observation.documents.map(d=>[d.uuid,d]));
    const doc=docs.get(uuid)!,view=observation.views.find(v=>v.uuid===uuid)!;
    function library(id:unknown,type:string){
      const d=text(id)?docs.get(id):undefined;
      if(d?.doc_type!==type)return;
      expanded+=d.atoms.length;
      if(expanded>200000)throw Error('Label library expansion limit exceeded');
      return d;
    }
    const components=view.components.map(c=>{
      if(++count>2048)throw Error('Label component limit exceeded');
      const get=(key:string)=>componentClaim(b,doc,c,key);
      const direct=get('Symbol'),device=get('Device');
      const deviceMeta=library(device.value,'DEVICE')?.atoms.filter(a=>!a.deleted&&a.type==='META')??[];
      const meta=deviceMeta.length===1?deviceMeta[0]:undefined;
      const data=meta?.data?.attributes,attrs=object(data)?data:null;
      const fallback=direct.state==='missing';
      const symbol=library(fallback?attrs?.Symbol:direct.value,'SYMBOL');
      const active=symbol?.atoms.filter(a=>!a.deleted)??[];
      const metas=active.filter(a=>a.type==='META'),type=metas.length===1?metas[0]!.data?.docType:null;
      const part=active.find(a=>a.type==='PART'&&a.id===c.data?.partId);
      const kind=part&&typeof type==='number'&&[2,17,18,19,20,21,22].includes(type)?type:null;
      const pins=part?active.filter(a=>a.type==='PIN'&&a.data?.partId===part.id).map(({id,line,data})=>
        ({id,line,display:typeof data?.display==='boolean'?data.display:null})):[];
      const field=(key:string)=>meta&&attrs&&symbol&&attrs.Symbol===symbol.uuid&&Object.hasOwn(attrs,key)?
        {value:attrs[key],line:meta.line}:null;
      return {id:c.id,line:c.line,kind,basis:symbol?(fallback?'device-candidate':'direct'):null,
        direct,device,device_meta:deviceMeta.map(a=>({line:a.line,symbol:object(a.data?.attributes)?a.data.attributes.Symbol:null})),
        symbol:symbol?.uuid??null,symbol_meta:metas.map(a=>({line:a.line,docType:a.data?.docType})),
        part_id:c.data?.partId,part_line:part?.line??null,pins,global:get(globalKey),name:get('Name'),
        device_global:field(globalKey),device_name:field('Name')};
    });
    return {uuid,path,board,sha256:observation.source.sha256,components};
  });
}

type Pages=ReturnType<typeof pageSymbolKinds>;
type Component=Pages[number]['components'][number];
const compare=(a:unknown,b:unknown)=>!text(a)||!text(b)?'unknown':a===b?'equal':'different';
function comparisons(c:Component,value:unknown){
  return {global:compare(c.global.value,value),name:compare(c.name.value,value),
    device_global:compare(c.device_global?.value,value),device_name:compare(c.device_name?.value,value)};
}

// Join on source locators and geometric incidences only. Same text on two WIREs gives no shared evidence.
export function labelContacts(pages:Pages,report:ReturnType<typeof observePageWireClaims>,direct:TracePin[],relative:TracePin[]){
  const page=pages.find(p=>p.uuid===report.active_page),wirePage=report.pages.find(p=>p.uuid===report.active_page);
  if(!page||!wirePage||page.board!==wirePage.board||page.path!==wirePage.path||page.sha256!==wirePage.sha256)
    throw Error('Label page mismatch');
  const expected=new Map(page.components.flatMap(c=>c.pins.map(p=>[JSON.stringify([c.id,p.id]),{c,p}] as const)));
  const groups=new Map(wirePage.wires.map(w=>[w.id,[] as TracePin[]]));
  const owners=new Map<string,Component>();
  const traces=validatedWirePins(report,direct,relative);
  for(const {basis,pin} of traces){
    const entry=expected.get(pin.id),src=pin.pin_source;
    if(!entry||entry.c.id!==pin.component_source.atom_id||entry.c.line!==pin.component_source.line||
      entry.c.basis!==(basis==='direct'?'direct':'device-candidate')||
      src.document_uuid!==entry.c.symbol||src.document_type!=='SYMBOL'||src.atom_id!==entry.p.id||
      src.line!==entry.p.line||src.path!==page.path||src.sha256!==page.sha256)throw Error('Label pin mismatch');
    owners.set(pin.id,entry.c);
    for(const hit of pin.contacts)groups.get(hit.group)!.push(pin);
  }
  if(owners.size!==expected.size)throw Error('Incomplete label pin census');
  let pairs=0;
  const wires=wirePage.wires.map(w=>{
    const members=groups.get(w.id)!;
    const ordinary=members.filter(pin=>owners.get(pin.id)!.kind===2);
    const labels=members.filter(pin=>[18,19].includes(owners.get(pin.id)!.kind??0)).map(pin=>{
      const c=owners.get(pin.id)!;
      pairs+=ordinary.length;
      if(pairs>200000)throw Error('Label comparison limit exceeded');
      const single=pin.contacts.length===1;
      return {id:pin.id,kind:c.kind,single_group:single,wire:comparisons(c,single?w.name:null),
        endpoints:ordinary.map(other=>{
          const net=single&&other.contacts.length===1?other.exported?.net:null;
          return {id:other.id,wire:compare(w.name,net),...comparisons(c,net)};
        })};
    });
    return {id:w.id,labels};
  });
  return {symbol_pages:pages,pins:traces,label_wires:wires,inheritance:'not-applied',
    label_summary:pages.map(p=>({uuid:p.uuid,flags:p.components.filter(c=>c.kind===18).length,
      ports:p.components.filter(c=>c.kind===19).length,blocks:p.components.filter(c=>c.kind===17).length,
      unknown:p.components.filter(c=>c.kind===null).length,geometry:p===page?'active-page-only':'not-run'}))};
}
