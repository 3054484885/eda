/** Source-backed geometry requests. Geometric hits are not electrical connectivity. */
import {observeCorrespondence,symbolPins} from './source-correspondence.js';
import {sourceBindings,type BoundProject,type ScopedBoundProject,type SourceBinding} from './source-context.js';
import type {SourceAtom} from './source-snapshot.js';

const coordinate=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&Math.abs(v)<=10000000;
function axis(data:Record<string,unknown>|null):{value:'up'|'down'|null;basis:string} {
  return !Object.hasOwn(data??{},'yAxisDirection')?{value:'down' as const,basis:'absent-default-down'}:
    data!.yAxisDirection==='up'||data!.yAxisDirection==='down'?{value:data!.yAxisDirection,basis:'explicit'}:
    {value:null,basis:'invalid'};
}

export function prepareSourceEndpoints(project:BoundProject,pageUuid:string) {
  return preparePage(project,pageUuid,'strict');
}

export function prepareScopedPageContacts(project:ScopedBoundProject,pageUuid:string) {
  const missing=new Set<string>();
  const preparation=preparePage(project,pageUuid,'scoped-readonly',missing);
  return {preparation,missing};
}

type Component=ReturnType<typeof observeCorrespondence>['components'][number];
type Select=(components:Component[],binding:SourceBinding)=>Component[];
function preparePage(project:BoundProject|ScopedBoundProject,pageUuid:string,scope:'strict'|'scoped-readonly',missing?:Set<string>,select?:Select) {
  const bindings=sourceBindings(project,scope).filter(b=>b.uuid===pageUuid&&b.observation.documents.some(d=>d.uuid===pageUuid&&d.doc_type==='SCH_PAGE'));
  if(bindings.length!==1)throw new Error('Exactly one bound schematic page required');
  const binding=bindings[0]!,doc=binding.observation.documents.find(d=>d.uuid===pageUuid)!;
  const view=binding.observation.views.find(v=>v.uuid===pageUuid)!;
  const locate=(atom:SourceAtom)=>({path:binding.path,sha256:binding.observation.source.sha256,document_uuid:doc.uuid,
    document_type:doc.doc_type,line:atom.line,atom_id:atom.id});
  const correspondence=observeCorrespondence(project,scope);
  const page=correspondence.components.filter(c=>c.source.document_uuid===pageUuid&&c.source.path===binding.path);
  const components=select?select(page,binding):page;
  const groups=view.wires.map(w=>({source:locate(w),id:w.id,net_claims:w.attributes.filter(a=>a.data?.key==='NET').map(a=>({value:a.data?.value,source:locate(a)}))}));
  const segments:Array<{id:string;group:string;start:number[];end:number[];axis:'up'|'down'}>=[];
  const points:Array<{id:string;group:string;point:number[];axis:'up'|'down'}>=[];
  const groupIds=new Set(groups.map(g=>g.id));
  const lines=view.lines.map(a=>{
    const p=a.data!,direction=axis(p),issues:string[]=[];
    if(typeof p.lineGroup!=='string'||!groupIds.has(p.lineGroup))issues.push('not-live-wire-member');
    if(!direction.value)issues.push('invalid-axis');
    if(![p.startX,p.startY,p.endX,p.endY].every(coordinate))issues.push('unsupported-coordinate');
    const zero=p.startX===p.endX&&p.startY===p.endY;
    if(p.startX!==p.endX&&p.startY!==p.endY)issues.push('diagonal');
    if(!issues.length){if(zero)points.push({id:a.id,group:p.lineGroup as string,point:[p.startX as number,p.startY as number],axis:direction.value!});else segments.push({id:a.id,group:p.lineGroup as string,start:[p.startX as number,p.startY as number],end:[p.endX as number,p.endY as number],axis:direction.value!});}
    return {source:locate(a),atom:a,axis:direction,issues,geometry_kind:issues.length?'unsupported':zero?'point-carrier-candidate':'segment'};
  });
  const pins:Array<{id:string;origin:number[];local:number[];origin_axis:'up'|'down';local_axis:'up'|'down';rotation:number}>=[];
  const componentObservations=components.map(c=>{
    if(c.identifiers.symbol.state==='missing')missing?.add(c.source.atom_id);
    const p=c.component.data!,direction=axis(p),issues:string[]=[];
    if(c.pins.state!=='observed-part')issues.push('unresolved-symbol-part');
    if(!coordinate(p.x)||!coordinate(p.y))issues.push('unsupported-origin');
    if(!direction.value)issues.push('invalid-origin-axis');
    if(![0,90,180,270].includes(p.rotation as number))issues.push('unsupported-rotation');
    if(p.isMirror!==false)issues.push('unsupported-or-missing-mirror');
    // Exact derived identity first. A prefix alone does not identify a pin.
    const attrs=doc.atoms.filter(a=>!a.deleted&&a.type==='ATTR'&&typeof a.data?.parentId==='string'&&a.data.parentId.startsWith(c.component.id+'-'));
    const allPins=[...c.pins.pins,...c.pins.other_part_pins,...c.pins.orphan_pins];
    const derived=new Map<string,typeof allPins>();
    for(const pin of allPins){const key=c.component.id+'-'+pin.atom.id;const bucket=derived.get(key)??[];bucket.push(pin);derived.set(key,bucket);}
    const unresolvedAttrs=attrs.filter(a=>(derived.get(a.data!.parentId as string)?.length??0)!==1);
    if(unresolvedAttrs.length)issues.push('unresolved-instance-pin-attribute-target');
    const observations=c.pins.pins.map(pin=>{
      const q=pin.atom.data!,localAxis=axis(q),problems=[...issues];
      const instanceAttrs=attrs.filter(a=>a.data?.parentId===c.component.id+'-'+pin.atom.id);
      // NO_CONNECT is an electrical declaration, not a coordinate override.
      // Keep all values and duplicates; do not suppress the geometry of an NC pin.
      if(instanceAttrs.some(a=>a.data?.key!=='NO_CONNECT'))problems.push('uninterpreted-instance-pin-attributes');
      const ncClaims=(attributes:SourceAtom[],source:(a:SourceAtom)=>unknown)=>attributes.filter(a=>a.data?.key==='NO_CONNECT').map(a=>({value:a.data?.value,source:source(a)}));
      const noConnect={instance_claims:ncClaims(instanceAttrs,locate),template_claims:ncClaims(pin.attributes,a=>({...pin.source,line:a.line,atom_id:a.id})),
        interpretation:'source-declarations-only',electrical_verification:'not-run'};
      if(!coordinate(q.x)||!coordinate(q.y))problems.push('unsupported-local-coordinate');
      if(!localAxis.value)problems.push('invalid-local-axis');
      const id=JSON.stringify([c.component.id,pin.atom.id]);
      if(!problems.length)pins.push({id,origin:[p.x as number,p.y as number],local:[q.x as number,q.y as number],origin_axis:direction.value!,local_axis:localAxis.value!,rotation:p.rotation as number});
      return {id,source:pin.source,atom:pin.atom,number:pin.number,axis:localAxis,issues:problems,instance_pin_attributes:instanceAttrs,no_connect:noConnect};
    });
    return {source:c.source,atom:c.component,axis:direction,issues,pins:observations,labels:c.labels,instance_pin_attributes:attrs,unresolved_instance_pin_attributes:unresolvedAttrs,
      other_part_pins:c.pins.other_part_pins,orphan_pins:c.pins.orphan_pins};
  });
  if(pins.length>4096||segments.length+points.length>4096)throw new Error('Endpoint request budget exceeded');
  return {schema_version:1,kind:'jlceda-source-endpoint-preparation',selection:{page_uuid:pageUuid,board:binding.board},
    request:{schema_version:4,unit:'sch-raw-0.01inch',axis:'up',pins,segments,points},groups,lines,components:componentObservations,
    summary:{components:components.length,pins:componentObservations.reduce((n,c)=>n+c.pins.length,0),supported_pins:pins.length,
      lines:lines.length,supported_segments:segments.length,point_carriers:points.length,wire_groups:groups.length,host_verification:'not-run',electrical_connectivity:'not-verified'},
    limits:['Missing axis is normalized to down per pinned local format documentation; raw atoms and basis retained.',
      'Cardinal rotation, explicit nonmirror and bounded integer coordinates only. Pin origin interpretation remains candidate-unverified.',
      'Geometry does not prove same-WIRE continuity, junction rules, electrical net membership, PCB copper connectivity or module suitability.',
      'All component kinds are observed. Exact derived instance pin attributes remain source claims; NO_CONNECT never removes geometry or proves engineering NC. Other pin overrides block that pin; unresolved targets block the component.']};
}

/** Separate experiment. Neither set of coordinates is fed into the direct-symbol trace. */
export function prepareCanvasComparison(project:BoundProject|ScopedBoundProject,pageUuid:string) {
  const scope=project.kind==='jlceda-source-project-scoped-observation'?'scoped-readonly':'strict';
  const sources=new Map<string,{instance:Component['source'];device:Component['identifiers']['device'];
    meta:Component['device']['metadata'][number]['source'];symbol:string;part:Component['pins']['part'];
    canvases:{line:number;id:string;data:SourceAtom['data']}[]}>();
  const unresolved:Component['source'][]=[];
  const raw=preparePage(project,pageUuid,scope,undefined,(page,binding)=>{
    const docs=new Map(binding.observation.documents.map(d=>[d.uuid,d]));
    let expanded=0;
    const selected:Component[]=[];
    for(const c of page){
      if(c.identifiers.symbol.state!=='missing')continue;
      const meta=c.device.metadata.length===1?c.device.metadata[0]:undefined;
      const attrs=meta?.atom.data?.attributes;
      const symbol=attrs&&typeof attrs==='object'&&!Array.isArray(attrs)?(attrs as Record<string,unknown>).Symbol:null;
      const doc=typeof symbol==='string'?docs.get(symbol):undefined;
      if(!meta||!doc||doc.doc_type!=='SYMBOL'){unresolved.push(c.source);continue;}
      expanded+=doc.atoms.length;
      if(expanded>200000)throw Error('Canvas library expansion limit exceeded');
      const pins=symbolPins(binding,c.component,{state:'observed',document:doc});
      if(pins.state!=='observed-part'||!pins.pins.length){unresolved.push(c.source);continue;}
      const canvases=doc.atoms.filter(a=>!a.deleted&&a.type==='CANVAS').map(({line,id,data})=>({line,id,data}));
      sources.set(c.source.atom_id,{instance:c.source,device:c.identifiers.device,
        meta:{...meta.source,field:'/attributes/Symbol'},symbol:doc.uuid,part:pins.part,canvases});
      selected.push({...c,pins});
    }
    return selected;
  });
  const requests=new Map(raw.request.pins.map(p=>[p.id,p]));
  const pins:typeof raw.request.pins=[];
  const components=raw.components.map(c=>{
    const {canvases}=sources.get(c.source.atom_id)!;
    const data=canvases.length===1?canvases[0]!.data:null;
    return {...c,pins:c.pins.map(pin=>{
      const issues=[...pin.issues],request=requests.get(pin.id);
      if(!data)issues.push(canvases.length?'ambiguous-canvas':'missing-canvas');
      else if(!coordinate(data.originX)||!coordinate(data.originY))issues.push('unsupported-canvas-origin');
      else if(!pin.axis.value||axis(data).value!==pin.axis.value)issues.push('canvas-axis-mismatch');
      else if(request){
        const local=[request.local[0]!-data.originX,request.local[1]!-data.originY];
        if(local.every(coordinate))pins.push({...request,local});
        else issues.push('unsupported-relative-coordinate');
      }
      return {...pin,issues};
    })};
  });
  const relative={...raw,components,request:{...raw.request,pins},summary:{...raw.summary,supported_pins:pins.length}};
  return {raw,relative,sources:[...sources.values()],unresolved};
}

/** Separate sensitivity check, never a substitute for the strict coordinate requests. */
export function canvasGridControl({relative,sources}:ReturnType<typeof prepareCanvasComparison>){
  const byId=new Map(sources.map(s=>[s.instance.atom_id,s.canvases]));
  const pins:typeof relative.request.pins=[];
  function near(v:unknown):v is number {
    return typeof v==='number'&&Math.abs(v)<=10000000&&
      Math.abs(v-Math.round(v))<=Math.min(1e-12,4*Number.EPSILON*Math.abs(v));
  }
  for(const c of relative.components){
    const origin=c.atom.data!,canvases=byId.get(c.source.atom_id);
    const canvas=canvases?.length===1?canvases[0]!.data:null;
    if(!canvas||!coordinate(canvas.originX)||!coordinate(canvas.originY)||!c.axis.value)continue;
    for(const p of c.pins){
      if(p.issues.length!==1||p.issues[0]!=='unsupported-local-coordinate'||!p.axis.value)continue;
      const {x,y}=p.atom.data!;
      if(!near(x)||!near(y))continue;
      const local=[Math.round(x)-canvas.originX,Math.round(y)-canvas.originY];
      if(local.every(coordinate))pins.push({id:p.id,origin:[origin.x as number,origin.y as number],local,
        origin_axis:c.axis.value,local_axis:p.axis.value,rotation:origin.rotation as number});
    }
  }
  if(pins.length>4096)throw Error('Grid control pin budget exceeded');
  return {...relative,request:{...relative.request,pins},summary:{...relative.summary,supported_pins:pins.length}};
}
