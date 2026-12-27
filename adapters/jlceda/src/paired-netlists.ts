/** Sequential same-host declarations. No assumption about atomicity, page coverage or physical mapping. */
import {parseEnetV2Document,type EnetV2PinRef} from './enet-v2.js';
import {parseStrictJson} from './strict-json.js';
import {isDeepStrictEqual} from 'node:util';
import {component as readPart,field} from './browser-pins.js';
import type {PadRead} from './pcb-pad-nets.cjs';
import {symbolPins,type observeCorrespondence} from './source-correspondence.js';

import {compareCensus} from './pair-census.js';
import type {ScopedBoundProject} from './source-context.js';
import type {SourceDocument} from './source-snapshot.js';

type Source=ReturnType<typeof observeCorrespondence>['components'][number];
const valid=(v:unknown):v is string=>typeof v==='string' && !!v.trim() && !/[\x00-\x1f\x7f]/u.test(v);
function inventory(raw:unknown,project:string){
  if(typeof raw!=='string'||Buffer.byteLength(raw)>1048576) throw Error('Netlist size invalid');
  const {report:{graph,source_sha256},document}=parseEnetV2Document(raw);
  if(!graph?.components.length||!document||document.projectId!==project)
    throw Error('Invalid ENET v2 profile or project');
  const parts=new Map(graph.components.map(c=>{
    if(!valid(c.id)||c.props['Unique ID']!==c.id||!['Designator','Footprint','Device'].every(k=>valid(c.props[k]))||
       !c.pins.length||c.pins.some(p=>!valid(p.number)||(p.net!==''&&!valid(p.net))))
      throw Error('Incomplete ENET component or pin');
    return [c.id,{props:c.props,pins:new Map(c.pins.map(p=>[p.number,p]))}] as const;
  }));
  return {parts,graph,document,receipt:{sha256:source_sha256,components:parts.size,pins:graph.summary.pin_count,
    blank:graph.unconnected_pins.length,with_pin_props:graph.summary.pin_props_reported_count}};
}

type Inventory=ReturnType<typeof inventory>;
const identityFields=['Designator','Device','Footprint','Manufacturer Part'];
function onlyOnNet(net:string,pins:EnetV2PinRef[],side:Inventory,other:Inventory){
  const entries=[];
  for(const {component_id:uid,pin_id:number,source_pointer} of pins){
    const peer_net=other.parts.get(uid)?.pins.get(number)?.net??null;
    if(peer_net!==net)entries.push({uid,number,designator:side.parts.get(uid)!.props.Designator!,source_pointer,peer_net});
  }
  return entries;
}

// Each logical endpoint belongs to at most one named net per export.
function compareMembership(sch:Inventory,pcb:Inventory){
  const index=(v:Inventory)=>new Map(v.graph.nets.map(n=>[n.name,n.pins]));
  const left=index(sch),right=index(pcb),changes=[];
  const equivalent=new Map<string,string>();
  for(const net of [...new Set([...left.keys(),...right.keys()])].sort()){
    const a=left.get(net)??[],b=right.get(net)??[];
    const schematic_only=onlyOnNet(net,a,sch,pcb),pcb_only=onlyOnNet(net,b,pcb,sch);
    if(!schematic_only.length&&!pcb_only.length){equivalent.set(net,net);continue;}
    changes.push({net,schematic_count:a.length,pcb_count:b.length,schematic_only,pcb_only});
    // A renamed net must move as a whole and gain no additional endpoints.
    const peer=schematic_only[0]?.peer_net;
    if(peer&&schematic_only.length===a.length&&right.get(peer)?.length===a.length&&
       schematic_only.every(p=>p.peer_net===peer))equivalent.set(net,peer);
  }
  return {changes,equivalent};
}

function compareFile(file:any,project:string,sch:ReturnType<typeof inventory>,raw:string){
  if(!file||typeof file!=='object'||Object.keys(file).sort().join(',')!=='base64,sha256,size'||
     !Number.isSafeInteger(file.size)||file.size<1||file.size>1048576||
     typeof file.base64!=='string'||file.base64.length!==4*Math.ceil(file.size/3))
    throw Error('Invalid ENET file envelope');
  const bytes=Buffer.from(file.base64,'base64');
  if(bytes.length!==file.size||bytes.toString('base64')!==file.base64)throw Error('Invalid ENET file bytes');
  const decoded=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
  const other=inventory(decoded,project);
  if(other.receipt.sha256!==file.sha256)throw Error('ENET file digest mismatch');
  const components_equal=isDeepStrictEqual(sch.document.components,other.document.components);
  if(!components_equal)throw Error('ENET file components differ');
  const document_equal=isDeepStrictEqual(sch.document,other.document);
  if(!document_equal)throw Error('ENET file metadata or rules differ');
  return {...other.receipt,size:bytes.length,byte_equal:decoded===raw,components_equal,document_equal,
    nets:other.graph.nets.length,atomic_snapshot:false,revision_authority:'unknown',page_scope:'unknown'};
}

function checkedInstance(raw:any){
  const part=readPart(raw);
  const pins=[...raw.pins].sort((a,b)=>a.primitive_id<b.primitive_id?-1:a.primitive_id>b.primitive_id?1:0);
  if(!isDeepStrictEqual({...raw,pins},part))throw Error('Invalid instance fields');
  return part;
}

// Strict single-page profile. Compare complete IDs using the observed 4.1.128
// convention, never split an ID. Repeated numbers retain each primitive.
function compareInstances(page:any,components:readonly Source[],sch:Inventory,pcb:Inventory,
    physical:Map<string,Map<string,number>>){
  const rows=page.instance_pins;
  if(!Array.isArray(rows)||rows.length>512||rows.length!==page.page_component_count||rows.length!==sch.parts.size)
    throw Error('Instance component count mismatch');
  const sources=new Map<string,Source>(),ids=new Set<string>();
  for(const row of components){
    const uid=row.identifiers.unique_id.value;
    if(row.source.document_type!=='SCH_PAGE'||row.source.document_uuid!==page.page_uuid||!uid||!sch.parts.has(uid))continue;
    if(sources.has(uid)||row.board!==page.board_uuid)throw Error('Ambiguous instance source');
    sources.set(uid,row);
  }
  const summary={components:rows.length,pins:0,marked:0,unmarked:0,unknown:0,marked_with_named_net:0,
    name_differences:0,repeated_numbers:0};
  const parts=rows.map(raw=>{
    const part=checkedInstance(raw),uid=part.unique_id,row=sources.get(uid),left=sch.parts.get(uid),right=pcb.parts.get(uid);
    if(!row||!left||ids.has(part.primitive_id)||
       part.primitive_id!==row.source.atom_id||row.pins.state!=='observed-part'||!valid(part.subpart_name)||
       row.pins.part_id!==part.subpart_name||
       [row.identifiers.unique_id,row.identifiers.designator,row.identifiers.device].some(f=>f.state!=='explicit')||
       part.designator!==row.identifiers.designator.value||part.designator!==left.props.Designator||
       left.props.Device!==row.identifiers.device.value)throw Error('Instance, source and ENET disagree');
    ids.add(part.primitive_id);sources.delete(uid);
    const templates=new Map<string,string>();
    for(const pin of row.pins.pins){
      const id=part.primitive_id+'-'+pin.source.atom_id,num=pin.number.value;
      if(pin.number.state!=='explicit'||!num||!valid(pin.source.atom_id)||templates.has(id))
        throw Error('Unresolved template pin');
      templates.set(id,num);
    }
    const seen=new Set<string>();
    const pins=part.pins.map(p=>{
      const n=p.number,a=left.pins.get(n),b=right?.pins.get(n);
      if(!a||templates.get(p.primitive_id)!==n||++summary.pins>2048)throw Error('Unexpected instance pin');
      templates.delete(p.primitive_id);
      if(seen.has(n))summary.repeated_numbers++;
      seen.add(n);
      summary[p.no_connected===null?'unknown':p.no_connected?'marked':'unmarked']++;
      if(p.no_connected&&a.net)summary.marked_with_named_net++;
      if(p.name!==a.name)summary.name_differences++;
      return {...p,schematic:a.source_pointer,schematic_name:a.name,schematic_net:a.net,
        pcb:b?.source_pointer??null,pcb_net:b?.net??null,physical_pad_count:physical.get(uid)?.get(n)??null,
        intentional_nc:'unknown'};
    });
    if(seen.size!==left.pins.size||templates.size)throw Error('Missing instance pins');
    return {...part,source:row.source,device:left.props.Device,
      identity_conflicts:right?identityFields.filter(k=>left.props[k]!==right.props[k]):null,pins};
  });
  return {summary,parts,engineering_verified:false,revision_authority:'unknown'};
}

type PairScope={board_uuid:string;schematic_uuid:string;page_uuid:string};
function pairInventories(pair:any,pads:PadRead,scope:PairScope){
  const page=pair?.schematic;
  if(page?.scope!=='enet-context-control-only'||page.project_uuid!==pads.project_uuid||page.board_uuid!==scope.board_uuid||
     page.schematic_uuid!==scope.schematic_uuid||page.page_uuid!==scope.page_uuid||
     !valid(page.tab_id)||page.tab_id===pads.tab_id||page.canvas_consistency!=='settled'||page.design_write!=='not-run'||
     page.engineering_verified!==false||page.revision_authority!=='unknown'||page.enet_page_scope!=='unknown'||
     !['host-board-uuid','manifest-bound-host-board-uuid-unavailable'].includes(page.board_identity))
    throw Error('Paired schematic scope mismatch');
  const pcb=inventory(pair.pcb_raw,pads.project_uuid),sch=inventory(page.raw_enet,pads.project_uuid);
  if(sch.parts.size!==page.enet_component_count) throw Error('Schematic count mismatch');
  return {pcb,sch,page};
}

// Explicit JSON null and an ATTR without a value are different observations.
function storedClaim(claim:Source['identifiers']['symbol']){
  return {...claim,claims:claim.claims.map(({value,source})=>
    value===undefined?{source,value_missing:true}:{source,value})};
}

// Diagnostic only. Never use an observed getter to fill a missing source claim.
export function compareSourceBindings(pair:any,pads:PadRead,scope:PairScope,components:readonly Source[],
    requirePlacement=false,unitProject?:ScopedBoundProject){
  const {pcb,sch,page}=pairInventories(pair,pads,scope);
  const exact=(v:any,keys:string)=>v&&typeof v==='object'&&!Array.isArray(v)&&
    isDeepStrictEqual(Object.keys(v).sort(),keys.split(','));
  if(!exact(pair,'bindings,pcb_raw,schematic')||!exact(pair.bindings,'pcb,schematic')||
      Object.hasOwn(page,'netlist_file')||Object.hasOwn(page,'instance_pins')!==!!unitProject||(unitProject&&requirePlacement))throw Error('Separate binding inventory required');
  const owners=new Map(pads.components.map(c=>[c.id,c]));
  const placement_summary={components:0,pads:0,exact_templates:0,anchors_equal:0,anchors_different:0,anchors_unknown:0,
    geometry_equivalence:'unverified'};
  function placement(c:Source,value:any){
    const owner=owners.get(c.source.atom_id)!;
    const validPosition=(p:any)=>[p.x,p.y,p.angle].every(Number.isFinite)&&Number.isSafeInteger(p.layer)&&p.layer>0;
    if(!exact(value,'angle,layer,pads,x,y')||!validPosition(value)||!Array.isArray(value.pads)||
       value.pads.length!==owner.pads.length||value.pads.length!==c.pad_net_declarations.length||
       (placement_summary.pads+=value.pads.length)>4096)throw Error('Invalid placement inventory');
    placement_summary.components++;
    const {pads:rows,...host}=value,data=c.component.data;
    // Source atoms may carry -0. JSON frames and persisted reports serialize it as 0.
    const number=(n:unknown)=>n===0?0:typeof n==='number'&&Number.isFinite(n)?n:null;
    const source={x:number(data?.x),y:number(data?.y),angle:number(data?.angle),layer:number(data?.layerId)};
    const relation=!validPosition(source)?'unknown':isDeepStrictEqual(host,source)?'equal':'different';
    placement_summary[`anchors_${relation}`]++;
    const observed=new Map(owner.pads.map(p=>[p.id,p]));
    const claims=new Map(c.pad_net_declarations.map(d=>[d.component_id+d.local_pad_id,d]));
    const templates=new Map(c.pads.pads.map(t=>[t.atom.id,t]));
    if(templates.size!==c.pads.pads.length)throw Error('Duplicate placement template');
    const placed=Array.from(rows,(p:any)=>{
      if(!exact(p,'angle,id,layer,net,number,x,y')||!validPosition(p))throw Error('Invalid pad position');
      const ref=observed.get(p.id),d=claims.get(p.id);
      if(!ref||!d||d.component_id!==owner.id||!d.local_pad_id||ref.number!==p.number||ref.net!==p.net||
         d.pad_number!==p.number||d.net_name!==p.net)throw Error('Placement pad declaration mismatch');
      observed.delete(p.id);claims.delete(p.id);
      const t=templates.get(d.local_pad_id),a=t?.atom.data;
      if(d.state==='exact-template-reference'){
        if(!t||t.number.state!=='explicit'||t.number.value!==p.number||!isDeepStrictEqual(t.source,d.template_pad))
          throw Error('Placement template mismatch');
        placement_summary.exact_templates++;
      }
      // Keep template coordinates in their original frame. No origin, rotation or mirroring inference.
      const template=t?{source:t.source,number:t.number.value,centerX:number(a?.centerX),centerY:number(a?.centerY),
        padAngle:number(a?.padAngle),layerId:number(a?.layerId),padOffsetX:number(a?.padOffsetX),padOffsetY:number(a?.padOffsetY)}:null;
      return {host:p,declaration:d.source,state:d.state,template};
    });
    return {source,host,relation,pads:placed};
  }
  const summary={page_units:0,pcb_components:0,unreported:0,direct_unresolved:0,enet_unresolved:0,
    direct_different:0,enet_different:0};
  function side(schematic:boolean,rows:any,enet:Inventory){
    const uuid=schematic?scope.page_uuid:pads.board_uuid;
    const expected=new Map<string,Source>();
    for(const c of components){
      if(c.source.document_uuid!==uuid||c.source.document_type!==(schematic?'SCH_PAGE':'PCB'))continue;
      const uid=c.identifiers.unique_id;
      // Non-BOM page primitives are outside this ENET-linked observation.
      if(schematic&&!enet.parts.has(uid.value??''))continue;
      if(c.board!==scope.board_uuid||expected.has(c.source.atom_id))throw Error('Ambiguous binding source');
      expected.set(c.source.atom_id,c);
    }
    if(!Array.isArray(rows)||!rows.length||rows.length>512||rows.length!==expected.size||
        rows.length!==(schematic?page.page_component_count:owners.size))throw Error('Binding count mismatch');
    const remaining=new Set(enet.parts.keys()),designators=new Map<string,string>();
    const items=rows.map(row=>{
      if(!exact(row,'designator,device,footprint,'+(!schematic&&requirePlacement?'placement,':'')+'primitive_id,'+(schematic?'symbol,':'')+'unique_id'))
        throw Error('Invalid binding row');
      const primitive_id=field(row.primitive_id),uid=field(row.unique_id),designator=field(row.designator);
      const c=expected.get(primitive_id),part=enet.parts.get(uid);
      if(!c||!part||c.identifiers.unique_id.state!=='explicit'||c.identifiers.unique_id.value!==uid||
         c.identifiers.designator.state!=='explicit'||c.identifiers.designator.value!==designator||
         part.props.Designator!==designator||(designators.has(designator)&&designators.get(designator)!==uid)||
         (!schematic&&(!remaining.has(uid)||owners.get(primitive_id)?.designator!==designator)))throw Error('Binding ownership mismatch');
      expected.delete(primitive_id);remaining.delete(uid);designators.set(designator,uid);
      function compare(key:'device'|'symbol'|'footprint',prop:string){
        const raw=row[key],claim=c!.identifiers[key],exported=part!.props[prop];
        const direct=storedClaim(claim);
        if(raw!==null&&!exact(raw,'library_uuid,uuid'))throw Error('Malformed binding');
        const host=raw===null?null:{library_uuid:field(raw.library_uuid),
          uuid:!schematic&&key==='device'&&exact(raw.uuid,'uuid')?{uuid:field(raw.uuid.uuid)}:field(raw.uuid)};
        const id=typeof host?.uuid==='object'?host.uuid.uuid:host?.uuid;
        const relation=(v:unknown)=>!id||!valid(v)?'unknown':v===id?'equal-uuid':'different-uuid';
        const source_relation=relation(direct.state==='explicit'?direct.value:null),enet_relation=relation(exported);
        if(!host)summary.unreported++;
        if(direct.state!=='explicit'||!valid(direct.value))summary.direct_unresolved++;
        if(!valid(exported))summary.enet_unresolved++;
        if(source_relation==='different-uuid')summary.direct_different++;
        if(enet_relation==='different-uuid')summary.enet_different++;
        return {host,direct,exported:exported??null,source_relation,enet_relation};
      }
      return {source:c.source,uid,designator,device:compare('device','Device'),footprint:compare('footprint','Footprint'),
        ...(schematic?{symbol:compare('symbol','Symbol')}:{}),
        ...(!schematic&&requirePlacement?{placement:placement(c,row.placement)}:{})};
    });
    if(remaining.size||expected.size)throw Error('Incomplete binding inventory');
    return items;
  }
  const schematic=side(true,pair.bindings.schematic,sch),board=side(false,pair.bindings.pcb,pcb);
  summary.page_units=schematic.length;summary.pcb_components=board.length;
  return {scope:'source-instance-getters-only',summary,schematic,pcb:board,schematic_enet:sch.receipt,pcb_enet:pcb.receipt,
    ...(requirePlacement?{placement_summary}:{}),
    ...(unitProject?{unit_pins:compareUnitPins(page.instance_pins,unitProject,components,schematic,board,owners,sch,pcb)}:{}),
    engineering_gate:'blocked',engineering_verified:false,revision_authority:'unknown',atomic_snapshot:false,
    library_authority:'unknown',page_scope:'unknown',pin_to_pad_mapping:'unverified'};
}

type UnitBinding={source:Source['source'];uid:string;designator:string;symbol?:{host:{uuid:unknown}|null;source_relation:string}};
type BoardOwner=PadRead['components'][number];

// Compare only within the same sealed file. A host UUID selects a candidate template,
// it cannot supply a missing direct Symbol or prove a physical pin-to-pad relation.
function compareUnitPins(rows:unknown,project:ScopedBoundProject,components:readonly Source[],units:UnitBinding[],
    board:UnitBinding[],owners:Map<string,BoardOwner>,sch:Inventory,pcb:Inventory){
  if(!Array.isArray(rows)||rows.length!==units.length)throw Error('Unit count mismatch');
  const {file,docs}=bindingFile(project,units,'SCH_PAGE');
  const pending=new Map(units.map(u=>[u.source.atom_id,u]));
  const sources=new Map(components.filter(c=>c.source.document_type==='SCH_PAGE'&&c.source.document_uuid===file.uuid)
    .map(c=>[c.source.atom_id,c]));
  const declarations=new Map<string,SourceDocument['atoms']>();
  for(const atom of docs.get(file.uuid)!.atoms){
    const parent=atom.data?.parentId;
    if(atom.deleted||atom.type!=='ATTR'||atom.data?.key!=='NO_CONNECT'||!valid(parent))continue;
    const list=declarations.get(parent)??[];
    list.push(atom);declarations.set(parent,list);
  }
  const physical=new Map(board.map(b=>{
    const index=new Map<string,BoardOwner['pads']>();
    for(const pad of owners.get(b.source.atom_id)!.pads){
      const list=index.get(pad.number)??[];
      list.push(pad);index.set(pad.number,list);
    }
    return [b.uid,{source:b.source,index}] as const;
  }));
  const numbers=new Map<string,Set<string>>(),ids=new Set<string>();
  const summary={units:units.length,pins:0,marked:0,unmarked:0,unknown:0,marked_with_named_net:0,
    repeated_numbers:0,missing_from_host:0,missing_from_schematic:0,missing_from_pcb:0,without_pad:0,
    template_unknown:0,template_number_differences:0,unmatched_templates:0,subpart_differences:0,
    name_differences:0,net_differences:0,pad_net_differences:0,instance_nc_claims:0};
  let padLinks=0;
  const parts=Array.from(rows,raw=>{
    const part=checkedInstance(raw),id=part.primitive_id,uid=part.unique_id,u=pending.get(id),c=sources.get(id);
    if(!u||!c||uid!==u.uid||part.designator!==u.designator||!isDeepStrictEqual(u.source,c.source))
      throw Error('Unit ownership mismatch');
    pending.delete(id);
    const uuid=u.symbol?.host?.uuid,doc=valid(uuid)?docs.get(uuid):undefined;
    const candidate=doc?.doc_type==='SYMBOL'?doc:null;
    const template=symbolPins(file,c.component,{document:candidate,
      state:candidate?'observed':doc?'wrong-type':valid(uuid)?'not-found':'unreported'});
    const byId=new Map(template.pins.map(p=>[id+'-'+p.source.atom_id,p]));
    const subpart_relation=!valid(part.subpart_name)||!valid(template.part_id)?'unknown':
      part.subpart_name===template.part_id?'equal':'different';
    if(subpart_relation==='different')summary.subpart_differences++;
    const seen=numbers.get(uid)??new Set<string>(),owner=physical.get(uid);
    numbers.set(uid,seen);
    const pins=part.pins.map(p=>{
      if(ids.has(p.primitive_id)||++summary.pins>2048)throw Error('Duplicate or excessive unit pins');
      ids.add(p.primitive_id);
      const n=p.number,a=sch.parts.get(uid)!.pins.get(n),b=pcb.parts.get(uid)?.pins.get(n);
      if(seen.has(n))summary.repeated_numbers++;
      seen.add(n);
      const pads=owner?.index.get(n)??[];
      if((padLinks+=pads.length)>4096)throw Error('Unit pad association budget exceeded');
      if(!pads.length)summary.without_pad++;
      if(!a)summary.missing_from_schematic++;
      if(!b)summary.missing_from_pcb++;
      if(a&&a.name!==p.name)summary.name_differences++;
      if(a&&b&&a.net!==b.net)summary.net_differences++;
      if(b&&pads.some(pad=>pad.net!==b.net))summary.pad_net_differences++;
      summary[p.no_connected===null?'unknown':p.no_connected?'marked':'unmarked']++;
      if(p.no_connected&&(a?.net||b?.net||pads.some(pad=>pad.net)))summary.marked_with_named_net++;
      const t=byId.get(p.primitive_id);
      byId.delete(p.primitive_id);
      if(!t||t.number.state!=='explicit')summary.template_unknown++;
      else if(t.number.value!==n)summary.template_number_differences++;
      const nc=(declarations.get(p.primitive_id)??[]).map(a=>({
        source:{...u.source,atom_id:a.id,line:a.line,field:'/value'},
        ...(a.data?.value===undefined?{value_missing:true}:{value:a.data.value})}));
      declarations.delete(p.primitive_id);summary.instance_nc_claims+=nc.length;
      return {...p,template:t?{source:t.source,number:storedClaim(t.number),name:storedClaim(t.name)}:null,instance_nc:nc,
        schematic:a?.source_pointer??null,schematic_name:a?.name??null,schematic_net:a?.net??null,
        pcb:b?.source_pointer??null,pcb_name:b?.name??null,pcb_net:b?.net??null,pads,intentional_nc:'unknown'};
    });
    summary.unmatched_templates+=byId.size;
    return {...part,source:u.source,source_part_id:template.part_id,subpart_relation,template_state:template.state,
      direct_symbol_relation:u.symbol?.source_relation,template_part:template.part?.source??null,
      unmatched_templates:[...byId.values()].map(t=>t.source),pcb_source:owner?.source??null,
      identity_conflicts:pcb.parts.has(uid)?identityFields.filter(k=>sch.parts.get(uid)!.props[k]!==pcb.parts.get(uid)!.props[k]):null,pins};
  });
  const missing=sch.graph.components.flatMap(c=>c.pins.filter(p=>!numbers.get(c.id)?.has(p.number))
    .map(p=>({uid:c.id,number:p.number,schematic:p.source_pointer})));
  summary.missing_from_host=missing.length;
  return {summary,parts,missing,unmatched_nc:[...declarations.values()].flat().map(a=>({atom_id:a.id,line:a.line,parent:a.data?.parentId})),
    template_selection:'host-symbol-in-page-file',engineering_verified:false,pin_to_pad_mapping:'unverified'};
}

type BindingRows=ReturnType<typeof compareSourceBindings>['schematic'];
function bindingFile(project:ScopedBoundProject,rows:readonly {source:Source['source']}[],type:'SCH_PAGE'|'PCB'){
  const uuid=rows[0]?.source.document_uuid;
  const files=project.bindings.filter(b=>b.doc_type===type&&b.uuid===uuid),file=files[0];
  if(!file||files.length!==1||rows.some(({source:s})=>s.document_type!==type||s.document_uuid!==uuid||
      s.path!==file.path||s.sha256!==file.observation.source.sha256))throw Error('Binding file identity mismatch');
  // observeSource rejects duplicate document UUIDs and duplicate atom IDs.
  const docs=new Map(file.observation.documents.map(d=>[d.uuid,d]));
  if(docs.size!==file.observation.documents.length||docs.get(file.uuid)?.doc_type!==type)
    throw Error('Ambiguous binding document');
  const locate=(d:SourceDocument)=>{
    const v=d.header.version;
    const supported=(valid(v)&&v.length<=256)||Number.isSafeInteger(v);
    return {path:file.path,sha256:file.observation.source.sha256,document_type:d.doc_type,
      document_uuid:d.uuid,line:d.start_line,version:supported?v:null,
      ...(!supported&&Object.hasOwn(d.header,'version')?{version_state:'unsupported'}:{})};
  };
  return {docs,locate,file};
}

// Compare only parsed atom content. Order, versions and file locators are independent observations.
function sharedDocuments(left:ReturnType<typeof bindingFile>,right:ReturnType<typeof bindingFile>){
  const shared=[];
  for(const [uuid,a] of left.docs){
    const b=right.docs.get(uuid);
    if(!b||!['DEVICE','FOOTPRINT','SYMBOL'].includes(a.doc_type))continue;
    const schematic=left.locate(a),pcb=right.locate(b);
    const version_relation=schematic.version===null||pcb.version===null?'unknown':
      schematic.version===pcb.version?'equal':'different';
    const peers=new Map(b.atoms.map(atom=>[atom.id,atom]));
    const differences=[];
    for(const atom of a.atoms){
      const other=peers.get(atom.id);
      if(!other){differences.push({id:atom.id,schematic_line:atom.line,pcb_line:null});continue;}
      peers.delete(atom.id);
      const x=atom.data,y=other.data;
      if(atom.type===other.type&&atom.deleted===other.deleted&&isDeepStrictEqual(x,y))continue;
      const fields=[...new Set([...Object.keys(x??{}),...Object.keys(y??{})])].filter(k=>
        !x||!y||!Object.hasOwn(x,k)||!Object.hasOwn(y,k)||!isDeepStrictEqual(x[k],y[k]));
      differences.push({id:atom.id,schematic_line:atom.line,pcb_line:other.line,fields,
        type_changed:atom.type!==other.type,deletion_changed:atom.deleted!==other.deleted});
    }
    for(const atom of peers.values())differences.push({id:atom.id,schematic_line:null,pcb_line:atom.line});
    shared.push({schematic,pcb,version_relation,same_type:a.doc_type===b.doc_type,
      same_id_order:a.atoms.length===b.atoms.length&&a.atoms.every((v,i)=>v.id===b.atoms[i]!.id),differences});
  }
  return shared;
}

function declarationReader(){
  const summary={fields:0,explicit:0,observed_targets:0,host_equal:0,host_different:0,host_unknown:0,
    direct_unresolved_host_equal:0};
  function side(rows:BindingRows,{docs,locate}:ReturnType<typeof bindingFile>,
      select:(row:BindingRows[number])=>string|null=row=>row.device.direct.state==='explicit'?row.device.direct.value:null){
    const metas=new Map([...docs.values()].filter(d=>d.doc_type==='DEVICE')
      .map(d=>[d.uuid,d.atoms.filter(a=>a.type==='META'&&!a.deleted)]));
    return rows.map(row=>{
      const {source,uid,designator,symbol,footprint}=row;
      const id=select(row);
      const doc=valid(id)?docs.get(id):undefined;
      const atoms=doc&&metas.get(doc.uuid),meta=atoms?.length===1?atoms[0]:undefined;
      const attrs=meta?.data?.attributes;
      function compare(field:'Symbol'|'Footprint',item:typeof footprint){
        const obj=attrs&&typeof attrs==='object'&&!Array.isArray(attrs)?attrs as Record<string,unknown>:null;
        const present=obj&&Object.hasOwn(obj,field),raw=present?obj[field]:null;
        const state=!atoms?'device-unresolved':!atoms.length?'missing':!meta?'ambiguous':
          meta.id!=='META'||!obj?'invalid':!present?'missing':valid(raw)?'explicit':'invalid';
        const value=state==='explicit'?raw as string:null;
        const target=value?docs.get(value):undefined;
        const targetState=!value?'unknown':!target?'not-found':target.doc_type===field.toUpperCase()?'observed':'wrong-type';
        const relation=(v:unknown)=>!value||!valid(v)?'unknown':v===value?'equal-uuid':'different-uuid';
        const host_relation=relation(item.host?.uuid);
        const direct_relation=relation(item.direct.state==='explicit'?item.direct.value:null);
        summary.fields++;
        if(value)summary.explicit++;
        if(targetState==='observed')summary.observed_targets++;
        if(host_relation==='equal-uuid'){
          summary.host_equal++;
          if(direct_relation==='unknown')summary.direct_unresolved_host_equal++;
        }else if(host_relation==='different-uuid')summary.host_different++;
        else summary.host_unknown++;
        return {state,value,source:doc&&meta?{path:source.path,sha256:source.sha256,document_type:doc.doc_type,
          document_uuid:doc.uuid,atom_id:meta.id,line:meta.line,field:'/attributes/'+field}:null,
          target:{state:targetState,...(target?locate(target):{})},host_relation,direct_relation,enet_relation:relation(item.exported)};
      }
      return {source,uid,designator,device_document:doc?locate(doc):null,footprint:compare('Footprint',footprint),
        ...(symbol?{symbol:compare('Symbol',symbol)}:{})};
    });
  }
  return {side,summary};
}

/** A local DEVICE declaration is never evidence that an instance inherited it. */
export function compareBindingDeclarations(project:ScopedBoundProject,bindings:ReturnType<typeof compareSourceBindings>){
  const left=bindingFile(project,bindings.schematic,'SCH_PAGE'),right=bindingFile(project,bindings.pcb,'PCB');
  const {side,summary}=declarationReader();
  return {schematic:side(bindings.schematic,left),pcb:side(bindings.pcb,right),summary,
    shared_documents:sharedDocuments(left,right),inheritance:'not-applied',engineering_gate:'blocked',engineering_verified:false};
}

// Encoded display attributes are independent observations, never fallback IDs.
const nameId=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{32}$/.test(v);
function nameUuid(raw:unknown){
  if(typeof raw==='string'&&Buffer.byteLength(raw)<=4096){
    try{
      const obj=parseStrictJson(raw);
      if(obj&&typeof obj==='object'&&!Array.isArray(obj)&&Object.hasOwn(obj,'uuid')){
        const {uuid}=obj as Record<string,unknown>;
        if(uuid==='')return {state:'empty',value:null} as const;
        if(nameId(uuid))return {state:'explicit',value:uuid} as const;
      }
    }catch{/* Keep malformed or ambiguous nested JSON separate from absence. */}
  }
  return {state:'invalid',value:null} as const;
}

export function compareBindingNames(project:ScopedBoundProject,bindings:ReturnType<typeof compareSourceBindings>){
  const file=bindingFile(project,bindings.schematic,'SCH_PAGE');
  const page=file.docs.get(file.file.uuid)!;
  const atoms=new Map(page.atoms.map(a=>[a.id,a]));
  if(atoms.size!==page.atoms.length)throw Error('Ambiguous page atom');
  const summary={fields:0,missing:0,invalid:0,empty:0,explicit:0,host_equal:0,host_different:0,direct_unresolved_host_equal:0};
  const ids=new Map<string,string>();
  const rows=bindings.schematic.map(({source,uid,designator,device,symbol,footprint})=>{
    const atom=atoms.get(source.atom_id);
    if(!atom||atom.deleted||atom.type!=='COMPONENT'||!atom.data||!symbol||
        !Number.isSafeInteger(source.line)||source.line<1||source.line!==atom.line)throw Error('Component locator mismatch');
    atoms.delete(source.atom_id);
    const attrs=atom.data.attrs;
    function read(key:string,item:typeof device){
      const parsed=attrs===undefined?{state:'missing',value:null} as const:
        !attrs||typeof attrs!=='object'||Array.isArray(attrs)?{state:'invalid',value:null} as const:
        Object.hasOwn(attrs,key)?nameUuid((attrs as Record<string,unknown>)[key]):{state:'missing',value:null} as const;
      summary.fields++;
      summary[parsed.state]++;
      const relation=(v:unknown)=>!parsed.value||!nameId(v)?'unknown':v===parsed.value?'equal-uuid':'different-uuid';
      const host_relation=relation(item.host?.uuid);
      const direct_relation=relation(item.direct.state==='explicit'?item.direct.value:null);
      if(host_relation==='equal-uuid'){
        summary.host_equal++;
        if(direct_relation==='unknown')summary.direct_unresolved_host_equal++;
      }else if(host_relation==='different-uuid')summary.host_different++;
      return {...parsed,source:{...source,field:'/attrs/'+key},nested_pointer:'/uuid',
        host_relation,direct_relation,enet_relation:relation(item.exported)};
    }
    const named=read('DeviceName',device);
    if(named.value)ids.set(source.atom_id,named.value);
    return {uid,designator,source,device:named,symbol:read('SymbolName',symbol),footprint:read('FootprintName',footprint)};
  });
  const candidates=bindings.schematic.filter(r=>ids.has(r.source.atom_id));
  return {rows,summary,device_name_declarations:declarationReader().side(candidates,file,r=>ids.get(r.source.atom_id)!),
    inheritance:'not-applied',engineering_gate:'blocked',engineering_verified:false};
}

export function compareNetlistPair(pair:any,pads:PadRead,scope:PairScope,
    components:readonly Source[],requireFile=false,requireInstances=false,censusProject?:ScopedBoundProject){
  if(Object.hasOwn(pair??{},'bindings'))throw Error('Unexpected binding observation');
  const {page,pcb,sch}=pairInventories(pair,pads,scope);
  if(Object.hasOwn(page,'netlist_file')!==requireFile)throw Error('Unexpected or missing ENET file');
  if(Object.hasOwn(page,'instance_pins')!==requireInstances||(requireInstances&&requireFile))
    throw Error('Unexpected or missing instance observation');
  if(Object.hasOwn(pair,'census')!==!!censusProject||(censusProject&&(requireFile||requireInstances)))
    throw Error('Unexpected or missing census');
  const census=censusProject?compareCensus(censusProject,pair.census,{...scope,project_uuid:pads.project_uuid,
    pcb_uuid:pads.board_uuid,board_identity:page.board_identity}):undefined;
  const file=requireFile?compareFile(page.netlist_file,pads.project_uuid,sch,page.raw_enet):undefined;
  const owners=new Map(pads.components.map(c=>[c.id,c])),remaining=new Set(pcb.parts.keys());
  const physical=new Map<string,Map<string,number>>();
  for(const {source,identifiers:a} of components){
    if(source.document_type!=='PCB'||source.document_uuid!==pads.board_uuid)continue;
    const uid=a.unique_id.value,owner=owners.get(source.atom_id),part=uid && pcb.parts.get(uid);
    if(!uid||!part||!remaining.delete(uid)||!owner||!owners.delete(source.atom_id)||
       [a.unique_id,a.designator,a.device,a.footprint].some(f=>f.state!=='explicit')||
       part.props.Designator!==a.designator.value||owner.designator!==a.designator.value||
       part.props.Footprint!==a.footprint.value||part.props.Device!==a.device.value)
      throw Error('PCB source, netlist and pad owner disagree');
    const counts=new Map<string,number>();
    for(const pad of owner.pads){
      const pin=part.pins.get(pad.number);
      if(!pin||pin.net!==pad.net)throw Error('PCB netlist and physical pad declarations disagree');
      counts.set(pad.number,(counts.get(pad.number)??0)+1);
    }
    if(counts.size!==part.pins.size)throw Error('PCB netlist has extra numbers');
    physical.set(uid,counts);
  }
  if(owners.size||remaining.size)throw Error('Incomplete PCB inventory');

  const counts={missing_uid:0,identity_conflict:0,missing_number:0,repeated_pad:0,blank:0,same_name:0,
    different_name_same_endpoints:0,different_endpoints:0};
  const {changes:membership_changes,equivalent}=compareMembership(sch,pcb);
  // Each changed UID/number appears once, even when named on both sides.
  // A membership relation says nothing about device identity or physical continuity.
  function change(uid:string,number:string){
    const a=sch.parts.get(uid),b=pcb.parts.get(uid);
    const left=a?.pins.get(number),right=b?.pins.get(number);
    const relation=!left?'pcb-only':!right?'schematic-only':!left.net?'schematic-blank':!right.net?'pcb-blank':
      equivalent.get(left.net)===right.net?'same-members':'different-members';
    return {uid,number,relation,schematic_net:left?.net??null,pcb_net:right?.net??null,
      schematic:left?.source_pointer??null,pcb:right?.source_pointer??null,
      schematic_designator:a?.props.Designator??null,pcb_designator:b?.props.Designator??null,
      identity_conflicts:a&&b?identityFields.filter(k=>a.props[k]!==b.props[k]):null,
      physical_pad_count:physical.get(uid)?.get(number)??null,intentional_nc:'unknown'};
  }
  const differences=[],pcb_only_pins=[],same_name_different_endpoints=[],endpoint_changes=[];
  for(const [uid,c] of pcb.parts){
    const peer=sch.parts.get(uid);
    for(const [number,pin] of c.pins)if(!peer?.pins.has(number)){
      pcb_only_pins.push({uid,number,pcb:pin.source_pointer,pcb_net:pin.net,reason:peer?'missing_number':'missing_uid'});
      if(pin.net)endpoint_changes.push(change(uid,number));
    }
  }
  for(const [uid,c] of sch.parts){
    const b=pcb.parts.get(uid);
    const conflict=b&&identityFields.some(k=>b.props[k]!==c.props[k]);
    for(const [number,pin] of c.pins){
      const peer=b?.pins.get(number);
      if(pin.net!==peer?.net&&(pin.net||peer?.net))endpoint_changes.push(change(uid,number));
      const reason=!b?'missing_uid':conflict?
        'identity_conflict':!peer?'missing_number':physical.get(uid)!.get(number)!>1?'repeated_pad':
        !pin.net||!peer.net?'blank':pin.net===peer.net?'same_name':
        equivalent.get(pin.net)===peer.net?'different_name_same_endpoints':'different_endpoints';
      counts[reason]++;
      if(reason==='same_name'&&equivalent.get(pin.net)!==pin.net)
        same_name_different_endpoints.push({uid,number,net:pin.net,schematic:pin.source_pointer,pcb:peer!.source_pointer});
      if(reason!=='same_name')differences.push({reason,uid,number,designator:c.props.Designator,
        schematic:pin.source_pointer,pcb:peer?.source_pointer??null,schematic_net:pin.net,pcb_net:peer?.net??null});
    }
  }
  return {...(census?{census}:{}),...(requireInstances?{instance_pins:compareInstances(page,components,sch,pcb,physical)}:{}),
    ...(file?{netlist_file:file}:{}),pcb:pcb.receipt,schematic:sch.receipt,board_identity:page.board_identity,counts,differences,
    pcb_only_pins,same_name_different_endpoints,membership_changes,endpoint_changes,
    pcb_only_uids:[...pcb.parts.keys()].filter(k=>!sch.parts.has(k)),atomic_snapshot:false,revision_authority:'unknown',
    page_scope:'unknown',pin_to_pad_mapping:'unverified',engineering_verified:false};
}
