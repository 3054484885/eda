/** Source-backed candidates for reuse; never an electrical or pin-swap resolver. */
import type { SourceAtom,SourceDocument } from './source-snapshot.js';
import { sourceBindings, type BoundProject, type ScopedBoundProject, type SourceBinding } from './source-context.js';

type Project=BoundProject|ScopedBoundProject;
type Binding=SourceBinding;
type Component=Binding['observation']['views'][number]['components'][number];
type ObjectValue=Record<string,unknown>;
const object=(v:unknown):v is ObjectValue=>typeof v==='object'&&v!==null&&!Array.isArray(v);
const text=(v:unknown):v is string=>typeof v==='string'&&v.length>0;
const active=(d:SourceDocument,type:string)=>d.atoms.filter(a=>!a.deleted&&a.type===type);

function locator(binding:Binding,doc:SourceDocument,atom:SourceAtom,field?:string) {
  return {path:binding.path,sha256:binding.observation.source.sha256,document_uuid:doc.uuid,
    document_type:doc.doc_type,line:atom.line,atom_id:atom.id,...(field?{field}:{})};
}
type Locator=ReturnType<typeof locator>;
interface Claim {value:unknown;source:Locator}
function claim(claims:Claim[],isText=text) {
  const state=claims.length===0?'missing':claims.length>1?'ambiguous':isText(claims[0]!.value)?'explicit':'unknown';
  return {state,value:state==='explicit'?claims[0]!.value as string:null,claims};
}
function atomClaim(binding:Binding,doc:SourceDocument,attributes:SourceAtom[],name:string) {
  return claim(attributes.filter(a=>a.data?.key===name).map(a=>({value:a.data?.value,
    source:locator(binding,doc,a,'/value')})));
}
type ClaimResult=ReturnType<typeof claim>;
function componentClaim(binding:Binding,doc:SourceDocument,component:Component,name:string) {
  const claims=atomClaim(binding,doc,component.attributes,name).claims;
  if(object(component.data?.attrs)&&Object.hasOwn(component.data.attrs,name)) {
    const atom=doc.atoms.find(a=>a.id===component.id)!;
    claims.push({value:component.data.attrs[name],source:locator(binding,doc,atom,'/attrs/'+name.replace(/~/g,'~0').replace(/\//g,'~1'))});
  }
  return claim(claims); // No undocumented priority between ATTR and embedded attrs.
}
function resolveLibrary(binding:Binding,reference:ClaimResult,expected:string) {
  const doc=reference.state==='explicit'?binding.observation.documents.find(d=>d.uuid===reference.value):undefined;
  const state=reference.state!=='explicit'?reference.state:!doc?'not-found':doc.doc_type!==expected?'wrong-type':'observed';
  return {state,reference,document:state==='observed'?doc!:null};
}
function headLocator(binding:Binding,doc:SourceDocument) {
  return {path:binding.path,sha256:binding.observation.source.sha256,document_uuid:doc.uuid,
    document_type:doc.doc_type,line:doc.start_line,record_type:'DOCHEAD' as const,field:'/uuid'};
}

// Only the PCB ENET projection opts in. The resolver never consumes the export.
function pcbEnetFootprint(binding:Binding,instance:ClaimResult,deviceReference:ClaimResult) {
  const device=resolveLibrary(binding,deviceReference,'DEVICE');
  const metadata=device.document?active(device.document,'META'):[];
  const deviceMetadata=metadata.map(a=>locator(binding,device.document!,a));
  const meta=metadata.length===1&&metadata[0]!.id==='META'?metadata[0]:undefined;
  const attrs=meta?.data?.attributes;
  const hasReference=object(attrs)&&Object.hasOwn(attrs,'Footprint');
  const reported=hasReference?attrs.Footprint:undefined;
  const metaReference=claim(meta&&hasReference?[{value:reported,
    source:locator(binding,device.document!,meta,'/attributes/Footprint')}]:[],
    (value):value is string=>typeof value==='string'&&value.trim().length>0);
  const footprint=resolveLibrary(binding,metaReference,'FOOTPRINT');
  const state=device.state!=='observed'?'device-'+device.state:
    metadata.length>1?'ambiguous-device-meta':!meta?'missing-or-invalid-device-meta':
    footprint.state==='observed'?'observed':'footprint-'+footprint.state;
  return {library:footprint,trace:{state,instance_claim:instance,device_reference:device.reference,
    device_document:device.document?headLocator(binding,device.document):null,
    device_metadata:deviceMetadata,metadata_footprint_reference:metaReference,
    footprint_document:footprint.document?headLocator(binding,footprint.document):null}};
}

function symbolPins(binding:Binding,component:Component,library:ReturnType<typeof resolveLibrary>) {
  const doc=library.document,partId=component.data?.partId;
  if(!doc) return {state:library.state,part_id:partId??null,part:null,pins:[],other_part_pins:[],orphan_pins:[]};
  const parts=active(doc,'PART'),part=parts.find(a=>a.id===partId),all=active(doc,'PIN');
  const partIds=new Set(parts.map(p=>p.id)),attributes=new Map<unknown,SourceAtom[]>();
  for(const a of active(doc,'ATTR')) {const key=a.data?.parentId,bucket=attributes.get(key)??[];bucket.push(a);attributes.set(key,bucket);}
  const read=(a:SourceAtom)=>{
    const attrs=attributes.get(a.id)??[];
    return {source:locator(binding,doc,a),atom:a,number:atomClaim(binding,doc,attrs,'Pin Number'),
      name:atomClaim(binding,doc,attrs,'Pin Name'),electrical_type:atomClaim(binding,doc,attrs,'Pin Type'),attributes:attrs};
  };
  const orphan=all.filter(a=>typeof a.data?.partId!=='string'||!partIds.has(a.data.partId));
  return {state:part?'observed-part':'unknown-part',part_id:partId??null,part:part?{source:locator(binding,doc,part),atom:part}:null,
    pins:part?all.filter(a=>a.data?.partId===part.id).map(read):[],
    other_part_pins:all.filter(a=>typeof a.data?.partId==='string'&&partIds.has(a.data.partId)&&(!part||a.data.partId!==part.id)).map(read),
    orphan_pins:orphan.map(read)};
}
function footprintPads(binding:Binding,library:ReturnType<typeof resolveLibrary>) {
  const doc=library.document;
  return {state:library.state,pads:doc?active(doc,'PAD').map(a=>({source:locator(binding,doc,a),atom:a,
    number:claim(Object.hasOwn(a.data??{},'num')?[{value:a.data!.num,source:locator(binding,doc,a,'/num')}]:[])})):[]};
}
function describeComponent(binding:Binding,doc:SourceDocument,component:Component,enablePcbEnetFootprint=false) {
  const get=(name:string)=>componentClaim(binding,doc,component,name);
  const identifiers={unique_id:get('Unique ID'),designator:get('Designator'),device:get('Device'),symbol:get('Symbol'),footprint:get('Footprint')};
  const symbol=resolveLibrary(binding,identifiers.symbol,'SYMBOL');
  const pcbFootprint=enablePcbEnetFootprint&&identifiers.footprint.state==='missing'?
    pcbEnetFootprint(binding,identifiers.footprint,identifiers.device):undefined;
  const footprint=pcbFootprint?.library??resolveLibrary(binding,identifiers.footprint,'FOOTPRINT');
  const device=resolveLibrary(binding,identifiers.device,'DEVICE');
  const pins=symbolPins(binding,component,symbol),pads=footprintPads(binding,footprint);
  const labelKeys=['Name','Global Net Name','_NETLABEL_'];
  const templateLabels=symbol.document?active(symbol.document,'ATTR').filter(a=>labelKeys.includes(a.data?.key as string)).map(a=>{
    const parent=a.data?.parentId,part=a.data?.partId,selected=pins.state==='observed-part'?component.data?.partId:undefined;
    const target=typeof selected==='string'&&parent===selected&&Object.hasOwn(a.data??{},'partId')&&part!==selected?'conflicting-target':
      typeof selected==='string'&&parent===selected?'selected-part':
      (parent===''||parent==='$$root')&&typeof selected==='string'&&part===selected?'legacy-selected-part-root':
      (parent===''||parent==='$$root')&&!Object.hasOwn(a.data??{},'partId')?'unscoped-root':'other-or-unresolved-target';
    return {key:a.data!.key,value:a.data!.value,target,source:locator(binding,symbol.document!,a,'/value')};
  }):[];
  const labels={instance:labelKeys.map(key=>({key,...get(key)})),template_claims:templateLabels,
    inheritance:'not-applied',effective_name:'not-resolved',scope:'not-verified'};
  const view=binding.observation.views.find(v=>v.uuid===doc.uuid)!;
  const declarations=view.pad_nets.filter(n=>n.component_id===component.id).map(n=>{
    const pad=pads.pads.find(p=>p.atom.id===n.local_pad_id);
    const state=footprint.state!=='observed'?'unknown-footprint':!pad?'local-pad-not-found':
      pad.number.state!=='explicit'?'unknown-pad-number':pad.number.value!==n.pad_number?'pad-number-conflict':'exact-template-reference';
    return {...n,source:locator(binding,doc,doc.atoms.find(a=>a.id===n.id)!,'/padNet'),template_pad:pad?.source??null,
      state,assignment:n.net_name===''?'empty-declaration':'named-declaration'};
  });
  return {source:locator(binding,doc,doc.atoms.find(a=>a.id===component.id)!),board:binding.board,
    component,identifiers,symbol:{state:symbol.state,reference:symbol.reference},
    footprint:{state:footprint.state,reference:footprint.reference,...(pcbFootprint?{pcb_enet_resolution:pcbFootprint.trace}:{})},
    device:{state:device.state,reference:device.reference,metadata:device.document?active(device.document,'META').map(a=>({source:locator(binding,device.document!,a),atom:a})):[]},
    pins,pads,labels,pad_net_declarations:declarations};
}
type Description=ReturnType<typeof describeComponent>;
function comparison(a:ClaimResult,b:ClaimResult) {
  return a.state==='explicit'&&b.state==='explicit'?(a.value===b.value?'equal-source-claims':'different-source-claims'):'unknown';
}
function numberCandidates(sch:Description,pcb:Description) {
  const groups=new Map<string,{pins:typeof sch.pins.pins;pads:typeof pcb.pads.pads}>();
  for(const pin of sch.pins.pins) if(pin.number.state==='explicit') {
    const number=pin.number.value!,group=groups.get(number)??{pins:[],pads:[]};group.pins.push(pin);groups.set(number,group);
  }
  for(const pad of pcb.pads.pads) if(pad.number.state==='explicit') {
    const number=pad.number.value!,group=groups.get(number)??{pins:[],pads:[]};group.pads.push(pad);groups.set(number,group);
  }
  return [...groups].map(([number,g])=>({number,
    state:g.pins.length===0?'pad-only':g.pads.length===0?'pin-only':g.pins.length!==1||g.pads.length!==1?'ambiguous':'number-equality-candidate',
    pins:g.pins.map(p=>p.source),pads:g.pads.map(p=>p.source),
    net_declarations:pcb.pad_net_declarations.filter(n=>n.pad_number===number),
    mapping_verification:'not-run' as const}));
}

/** Only consume the in-process observeProject result; do not trust serialized reports as inputs. */
export function observeCorrespondence(project:Project,scope:'strict'|'scoped-readonly'='strict',
  options:{pcbEnetFootprintDocumentUuid?:string}={}) {
  const bindings=sourceBindings(project,scope);
  const enablePcbEnetFootprint=(doc:SourceDocument)=>scope==='scoped-readonly'&&doc.doc_type==='PCB'&&
    doc.uuid===options.pcbEnetFootprintDocumentUuid;
  // Library atoms may be reused by many instances; reject excessive expansion
  // before allocating per-instance pin/attribute structures. No silent truncation.
  let count=0,expanded=0;
  for(const binding of bindings) for(const view of binding.observation.views.filter(v=>v.uuid===binding.uuid)) {
    const doc=binding.observation.documents.find(d=>d.uuid===view.uuid)!;
    for(const component of view.components) {
      if(++count>2048) throw new Error('Correspondence component limit exceeded');
      for(const [name,type] of [['Symbol','SYMBOL'],['Footprint','FOOTPRINT'],['Device','DEVICE']]) {
        const reference=componentClaim(binding,doc,component,name!);
        const lib=name==='Footprint'&&reference.state==='missing'&&enablePcbEnetFootprint(doc)?
          pcbEnetFootprint(binding,reference,componentClaim(binding,doc,component,'Device')).library:
          resolveLibrary(binding,reference,type!);
        expanded+=lib.document?.atoms.length??0;
      }
      if(expanded>200000) throw new Error('Correspondence library expansion limit exceeded');
    }
  }
  const components:Description[]=[],primitiveRecords=[];
  for(const binding of bindings) {
    for(const view of binding.observation.views.filter(v=>v.uuid===binding.uuid)) {
      const doc=binding.observation.documents.find(d=>d.uuid===view.uuid)!;
      for(const component of view.components) components.push(describeComponent(binding,doc,component,enablePcbEnetFootprint(doc)));
      if(doc.doc_type==='PCB') primitiveRecords.push({path:binding.path,document_uuid:doc.uuid,
        records:active(doc,'PRIMITIVE').map(a=>({source:locator(binding,doc,a),atom:a})),application:'not-applied'});
    }
  }
  const groups=new Map<string,{board:string;unique_id:string;schematic:Description[];pcb:Description[]}>();
  const unresolved:Description[]=[];
  for(const c of components) {
    const uid=c.identifiers.unique_id;
    if(!c.board||uid.state!=='explicit') {unresolved.push(c);continue;}
    const key=JSON.stringify([c.board,uid.value]),group=groups.get(key)??{board:c.board,unique_id:uid.value!,schematic:[],pcb:[]};
    (c.source.document_type==='SCH_PAGE'?group.schematic:group.pcb).push(c);groups.set(key,group);
  }
  const correspondences=[...groups.values()].map(g=>{
    const sch=g.schematic[0],pcb=g.pcb[0],unique=g.schematic.length===1&&g.pcb.length===1;
    const state=g.schematic.length===0?'pcb-only':g.pcb.length===0?'schematic-only':!unique?'ambiguous':'identity-candidate';
    return {board:g.board,unique_id:g.unique_id,state,schematic:g.schematic.map(c=>c.source),pcb:g.pcb.map(c=>c.source),
      comparisons:unique?{device:comparison(sch!.identifiers.device,pcb!.identifiers.device),
        footprint:comparison(sch!.identifiers.footprint,pcb!.identifiers.footprint),designator:comparison(sch!.identifiers.designator,pcb!.identifiers.designator)}:null,
      number_candidates:unique?numberCandidates(sch!,pcb!):[],engineering_verification:'not-run'};
  });
  return {schema_version:1,kind:scope==='scoped-readonly'?'jlceda-source-correspondence-scoped-observation':'jlceda-source-correspondence-observation',project,components,correspondences,
    unresolved_components:unresolved.map(c=>c.source),pcb_primitive_records:primitiveRecords,
    summary:{state:'observed-candidates',components:components.length,identity_candidates:correspondences.filter(c=>c.state==='identity-candidate').length,
      ambiguous_identities:correspondences.filter(c=>c.state==='ambiguous').length,unresolved_components:unresolved.length,
      host_verification:'not-run',electrical_verification:'not-run',connectivity:'not-inferred'},
    limits:['Board plus explicit Unique ID groups source claims only; repeated identities are ambiguous, not automatically multipart merged.',
      'ATTR and embedded attrs have no inferred priority; missing, null, empty, invalid and duplicate claims cannot supply identity.',
      options.pcbEnetFootprintDocumentUuid?
        'Only the selected PCB ENET projection may resolve a missing instance footprint by exact same-file DEVICE and FOOTPRINT references.' :
        'Device metadata is preserved separately; null/missing instance library references do not inherit defaults.',
      'Pins are selected by explicit PART identity; templates and primitive records are not transformed into actual instance geometry.',
      'Exact pin/pad numbers propose candidates only; device maps, swaps, overrides, multipart and electrical topology need independent verification.',
      'Empty net declarations are not NC. No SCH wire connectivity, module migration, host save/reload or DRC certification.']};
}
