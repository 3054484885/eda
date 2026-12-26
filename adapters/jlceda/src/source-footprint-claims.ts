import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {observeEnetPages,observePageSelection} from './enet-page-census.js';
import {observeCorrespondence} from './source-correspondence.js';
import type {ScopedBoundProject,SourceBinding} from './source-context.js';

type Component=ReturnType<typeof observeCorrespondence>['components'][number];
const object=(v:unknown):v is Record<string,unknown>=>typeof v==='object'&&v!==null&&!Array.isArray(v);
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{16,64}$/.test(v);
const compare=(a:string|null,b:string|null)=>!a||!b?'unknown':a===b?'equal':'different';

function index<T>(rows:T[],keys:(row:T)=>unknown[]) {
  const map=new Map<string,T[]>();
  for(const row of rows)for(const key of new Set(keys(row)))if(typeof key==='string'){
    const group=map.get(key)??[];
    group.push(row);
    map.set(key,group);
  }
  return map;
}
function describe(c:Component) {
  const metadata=c.device.metadata.map(({source,atom})=>{
    const attrs=atom.data?.attributes;
    const present=object(attrs)&&Object.hasOwn(attrs,'Footprint');
    return {source:{...source,field:'/attributes/Footprint'},present,value:present?attrs.Footprint:null};
  });
  const meta=metadata.length===1?metadata[0]:null;
  const device_footprint=meta?.source.atom_id==='META'&&uuid(meta.value)?meta.value:null;
  return {source:c.source,identifiers:c.identifiers,device_state:c.device.state,metadata,device_footprint,
    instance_template:c.footprint.state};
}

function template(binding:SourceBinding,id:string) {
  const doc=binding.observation.documents.find(d=>d.doc_type==='FOOTPRINT'&&d.uuid===id);
  const metadata=doc?.atoms.filter(a=>!a.deleted&&a.type==='META').map(a=>({
    id:a.id,line:a.line,title:a.data?.title??null}))??[];
  const title=metadata.length===1&&metadata[0]!.id==='META'?metadata[0]!.title:null;
  const pads=doc?.atoms.filter(a=>!a.deleted&&a.type==='PAD')??[];
  return {binding:binding.uuid,path:binding.path,sha256:binding.observation.source.sha256,uuid:id,
    line:doc?.start_line??null,metadata,title:typeof title==='string'&&title.trim()?title:null,
    ordered_pad_sha256:pads.length?createHash('sha256').update(JSON.stringify(pads.map(a=>[a.id,a.data]))).digest('hex'):null,
    pads:pads.map(({id,line,data})=>({id,line,num:data?.num??null,centerX:data?.centerX??null,
      centerY:data?.centerY??null,padAngle:data?.padAngle??null,defaultPad:data?.defaultPad??null}))};
}

/** One local declaration comparison per exported UID. No inheritance or layout arbitration. */
export function observeFootprintClaims(project:ScopedBoundProject,board:string|null,page:string,enet:Buffer,projectId:string) {
  return footprintClaims(project,board,page,observeEnetPages(project,enet,projectId,page));
}

function boardIndex(project:ScopedBoundProject,board:string|null,census:ReturnType<typeof observeEnetPages>) {
  if(!board||census.active_board!==board)throw Error('Expected active board and page');
  const pcbs=project.bindings.filter(b=>b.doc_type==='PCB'&&b.board===board);
  const profile=project.manifest.profile as {pcbs:Record<string,Record<string,unknown>>};
  const witnesses=new Map(project.revision_witness.inputs.filter(i=>i.kind==='source-binding').map(i=>[i.locator,i]));
  if(Object.values(profile.pcbs).filter(p=>p.board===board).length!==pcbs.length||
    new Set(pcbs.map(b=>b.uuid)).size!==pcbs.length||pcbs.some(b=>{
      const p=profile.pcbs[b.uuid],w=witnesses.get(b.path);
      return !p||p.uuid!==b.uuid||p.board!==board||b.path!=='pcb/'+p.title+'.epcb2'||
        w?.sha256!==b.observation.source.sha256||w.bytes!==b.observation.source.bytes;
    }))throw Error('Incomplete or inconsistent board layouts');
  const {components}=observeCorrespondence(project,'scoped-readonly');
  const byUid=(type:string)=>index(components.filter(c=>c.board===board&&c.source.document_type===type),
    c=>c.identifiers.unique_id.claims.map(x=>x.value));
  const sch=byUid('SCH_PAGE'),pcb=byUid('PCB');
  return {pcbs,components,sch,pcb};
}

function padLookup(p:Component|undefined) {
  const pads=index(p?.pads.pads??[],a=>[a.number.value]);
  const nets=index(p?.pad_net_declarations??[],a=>[a.pad_number]);
  const byPad=index(p?.pad_net_declarations??[],a=>[a.local_pad_id]);
  return (number:string)=>{
    const candidates=pads.get(number)??[],claims=nets.get(number)??[];
    const pad=candidates.length===1?candidates[0]:null,d=claims.length===1?claims[0]:null;
    const related=new Set([...claims,...candidates.flatMap(a=>byPad.get(a.atom.id)??[])]);
    const exact=number.trim()&&pad&&d&&d.state==='exact-template-reference'&&
      d.component_id===p?.source.atom_id&&d.local_pad_id===pad.atom.id&&byPad.get(pad.atom.id)?.length===1&&
      isDeepStrictEqual(d.template_pad,pad.source)?d:null;
    return {exact,pads:candidates.map(a=>a.source),
      declarations:[...related].map(a=>({source:a.source,pad:a.template_pad,number:a.pad_number,local_pad_id:a.local_pad_id,net:a.net_name,state:a.state}))};
  };
}

function footprintClaims(project:ScopedBoundProject,board:string|null,page:string,census:ReturnType<typeof observeEnetPages>) {
  const {pcbs,sch,pcb}=boardIndex(project,board,census);
  const pins=index(census.pins,p=>[p.uid]);
  const bindings=new Map(project.bindings.map(b=>[b.uuid,b]));
  const templates=new Map<string,ReturnType<typeof template>>();
  function lookup(binding:string,id:string) {
    const key=JSON.stringify([binding,id]);
    if(!templates.has(key))templates.set(key,template(bindings.get(binding)!,id));
    return templates.get(key)!;
  }
  const rows=census.components.map(entry=>{
    const {uid,pointer,export_footprint}=entry;
    const left=sch.get(uid)??[],right=pcb.get(uid)??[];
    const s=left.length===1?left[0]:undefined,p=right.length===1?right[0]:undefined;
    const schematic=left.map(describe),layout=right.map(describe);
    const issues:string[]=[];
    if(entry.page!==page||entry.candidates.length!==1||!isDeepStrictEqual(entry.candidates[0]?.source,s?.source))
      issues.push('not-one-exact-active-page-instance');
    if(pcbs.length!==1)issues.push('not-one-board-layout');
    if(!s||!p||s.identifiers.unique_id.value!==uid||p.identifiers.unique_id.value!==uid)issues.push('nonunique-or-missing-uid');
    if(s&&p)for(const name of ['designator','device'] as const){
      const value=s.identifiers[name].value;
      if(!value||value!==p.identifiers[name].value)issues.push('unknown-or-different-'+name);
    }
    const sd=schematic[0]?.device_footprint,pd=layout[0]?.device_footprint;
    if(!sd||sd!==pd)issues.push('unknown-or-different-device-footprints');
    if(!uuid(export_footprint)||export_footprint!==p?.identifiers.footprint.value||p?.footprint.state!=='observed')
      issues.push('unknown-or-different-layout-export-footprints');
    if(s?.identifiers.footprint.state==='missing'){
      issues.push('missing-schematic-footprint');
      if(sd&&sd===pd&&uuid(export_footprint)&&sd!==export_footprint)issues.push('device-export-footprint-conflict');
    }
    else if(!uuid(export_footprint)||s?.identifiers.footprint.value!==export_footprint)
      issues.push('unknown-or-different-schematic-footprint');
    const state=issues.length?'unresolved':sd===export_footprint?'all-explicit-agree':'instance-vs-device';
    let comparison=null;
    if(state!=='unresolved'&&p&&sd&&uuid(export_footprint)){
      const doc=p.source.document_uuid;
      const pi=lookup(doc,export_footprint),pm=lookup(doc,sd);
      comparison={instance:export_footprint,device:sd,schematic_binding:page,pcb_binding:doc,
        pcb_titles:compare(pi.title,pm.title),pcb_ordered_pads:compare(pi.ordered_pad_sha256,pm.ordered_pad_sha256),
        instance_pads_across_files:compare(pi.ordered_pad_sha256,lookup(page,export_footprint).ordered_pad_sha256),
        device_pads_across_files:compare(pm.ordered_pad_sha256,lookup(page,sd).ordered_pad_sha256)};
    }
    const comparePad=padLookup(p);
    const observed=(pins.get(uid)??[]).map(({number,name,net,pointer,source})=>{
      const {exact,pads,declarations}=comparePad(number);
      return {number,name,net,pointer,source,pads,declarations,
        state:state==='unresolved'||!source||!exact?'unresolved':!net.trim()||!exact.net_name.trim()?'blank':compare(net,exact.net_name),intentional_nc:'unknown'};
    });
    return {uid,pointer,state,issues,export_footprint,schematic,layout,comparison,pins:observed,
      page_candidates:entry.candidates,name_conflicts:entry.name_conflicts};
  });
  const conflicts=rows.filter(r=>r.state==='instance-vs-device');
  if(rows.reduce((n,r)=>n+r.pins.length,0)!==census.pins.length)throw Error('Incomplete exported pin census');
  return {schema_version:1,kind:'source-footprint-claims',state:'candidate',scope:'one-export-against-active-page-and-board',
    board,page,export_source:census.export_source,inventory:census.inventory,manifest_sha256:census.manifest_sha256,
    excluded_design_files:census.excluded_design_files,rows,templates:[...templates.values()],
    pad_digest:'sha256-utf8-json-stringify-ordered-live-pad-id-data-pairs',geometry_units:'raw-uninterpreted',
    summary:{components:rows.length,pins:census.pins.length,instance_vs_device:conflicts.length,
      all_explicit_agree:rows.filter(r=>r.state==='all-explicit-agree').length,
      unresolved:rows.filter(r=>r.state==='unresolved').length,
      only_missing_schematic:rows.filter(r=>r.issues.length===1&&r.issues[0]==='missing-schematic-footprint').length,
      conflict_pins:conflicts.reduce((n,r)=>n+r.pins.length,0)},
    inheritance:'not-applied',physical_mapping:'unverified',connectivity:'not-inferred',engineering_gate:'blocked',
    engineering_verified:false,revision_authority:'unknown',enet_page_scope:'unknown',producer_authenticated:false,
    electrical_verification:'not-run',atomic_snapshot:false};
}

/** Project the selection and the full census from one validated export. */
export function observeBoundaryClaims(project:ScopedBoundProject,board:string|null,page:string,enet:Buffer,projectId:string,
  ids:readonly string[]) {
  if(!Array.isArray(ids)||!ids.length)throw Error('Explicit selection required');
  const {census,projection}=observePageSelection(project,enet,projectId,page,ids);
  const report=footprintClaims(project,board,page,census);
  const {rows,templates,summary:whole,...context}=report;
  const byPointer=new Map(rows.flatMap(row=>row.pins.map(pin=>[pin.pointer,{row,pin}] as const)));
  if(byPointer.size!==whole.pins)throw Error('Duplicate boundary source pointer');
  const selected=projection.components.filter(c=>c.selected);
  if(projection.coverage.selected_unresolved_primitive_count||selected.length!==ids.length||
    selected.some(c=>!c.unique_id.value||!c.pins.every(p=>{
      const link=byPointer.get(p.enet_pin!.pointer)?.pin.source;
      return link&&isDeepStrictEqual(link.component,c.source)&&isDeepStrictEqual(link.pin,p.source);
    })))throw Error('Incomplete selected page identity or pins');
  const key=(binding:string,uuid:string)=>JSON.stringify([binding,uuid]);
  const devicePads=new Map(templates.filter(t=>t.binding!==page&&t.line!==null&&t.pads.length)
    .map(t=>[key(t.binding,t.uuid),index(t.pads,p=>[p.id])]));
  const touched=new Set<string>();
  const nets=projection.nets.filter(n=>n.state==='external-endpoints').map(n=>{
    if(!n.raw_name.trim())throw Error('Blank boundary net');
    const external=n.endpoints.filter(ep=>ep.membership!=='selected').map(ep=>{
      const {component_id:uid,pin_id:number,source_pointer:pointer}=ep;
      const found=byPointer.get(pointer);
      if(!found||found.row.uid!==uid||found.pin.number!==number||found.pin.net!==n.raw_name||
        ep.sha256!==report.export_source.sha256)throw Error('Inconsistent boundary pin');
      const {pin,row}=found;
      const exact=ep.membership==='external-mapped-page-pin'&&ep.source_mapping?.selected===false&&pin.source&&
        isDeepStrictEqual(ep.source_mapping.component_source,pin.source.component)&&
        isDeepStrictEqual(ep.source_mapping.pin_source,pin.source.pin);
      touched.add(uid);
      const device=row.state==='instance-vs-device'&&row.comparison?
        devicePads.get(key(row.comparison.pcb_binding,row.comparison.device)):null;
      const pad=pin.pads[0];
      let device_pad_id='unknown';
      if(exact&&device&&pad&&pin.pads.length===1&&pin.declarations.length===1&&
         ['equal','different','blank'].includes(pin.state)){
        const matches=device.get(pad.atom_id)??[];
        device_pad_id=!matches.length?'absent':matches.length!==1?'ambiguous':
          matches[0]!.num===number?'same-number':'number-differs-or-unknown';
      }
      return {uid,number,pointer,footprint_state:row.state,issues:row.issues,page_link:exact?'exact':'unresolved',pin,device_pad_id};
    });
    return {raw_name:n.raw_name,selected:n.endpoints.filter(ep=>ep.membership==='selected'),external};
  });
  const pins=nets.flatMap(n=>n.external);
  const conflicts=pins.filter(p=>p.footprint_state==='instance-vs-device');
  const components=rows.filter(r=>touched.has(r.uid)).map(({pins,...owner})=>owner);
  const used=new Set(components.flatMap(c=>c.comparison?[c.comparison.device,c.comparison.instance]:[]));
  return {...context,kind:'source-boundary-claims',design_wide_coverage:'unverified',selected_primitive_ids:ids,
    selected_page:projection.source,components,nets,templates:templates.filter(t=>used.has(t.uuid)),
    summary:{boundary_nets:nets.length,external_pins:pins.length,external_components:components.length,
      unresolved_page_pins:pins.filter(p=>p.page_link!=='exact').length,
      unresolved_footprint_pins:pins.filter(p=>p.footprint_state==='unresolved').length,
      conflict_components:new Set(conflicts.map(p=>p.uid)).size,conflict_pins:conflicts.length,
      conflict_nets:nets.filter(n=>n.external.some(p=>p.footprint_state==='instance-vs-device')).length,
      absent_device_pad_ids:conflicts.filter(p=>p.device_pad_id==='absent').length}};
}

/** Compare declarations for a complete selection, without inferring an instance footprint or pin map. */
export function observeSelectedClaims(project:ScopedBoundProject,board:string|null,page:string,enet:Buffer,projectId:string,
  ids:readonly string[]) {
  if(!Array.isArray(ids)||!ids.length)throw Error('Explicit selection required');
  const {census,projection}=observePageSelection(project,enet,projectId,page,ids);
  const {pcbs,pcb,components}=boardIndex(project,board,census);
  const selected=projection.components.filter(c=>c.selected);
  if(projection.coverage.selected_unresolved_primitive_count||selected.length!==ids.length)
    throw Error('Incomplete selected page identity or pins');
  const units=index(selected,c=>[c.unique_id.value]);
  const owners=(type:string)=>index(components.filter(c=>c.board===board&&c.source.document_type===type),
    c=>c.identifiers.designator.claims.map(x=>x.value));
  const schematicOwners=owners('SCH_PAGE'),layoutOwners=owners('PCB');
  const pins=index(census.pins,p=>[p.uid]);
  const rows=census.components.filter(e=>units.has(e.uid)).map(entry=>{
    const {uid,pointer,export_footprint}=entry;
    const group=units.get(uid)!,first=group[0]!;
    const name=first.designator.value!;
    const sources=schematicOwners.get(name)??[],targets=layoutOwners.get(name)??[];
    if(entry.page!==page||entry.state!=='active-page'||entry.candidates.length!==group.length||
       sources.length!==group.length||!group.every(c=>sources.some(s=>isDeepStrictEqual(c.source,s.source))))
      throw Error('Ambiguous selected page ownership');
    const right=pcb.get(uid)??[],p=right.length===1?right[0]:undefined;
    const issues:string[]=[];
    if(pcbs.length!==1)issues.push('not-one-board-layout');
    if(!right.length)issues.push('missing-layout-uid');
    else if(!p||p.identifiers.unique_id.value!==uid)issues.push('ambiguous-layout-uid');
    if(targets.length!==1||targets[0]!==p||p?.identifiers.designator.value!==name)
      issues.push('unknown-or-conflicting-layout-designator');
    if(p&&p.identifiers.device.value!==first.device.value)issues.push('unknown-or-different-layout-device');
    if(!uuid(export_footprint)||export_footprint!==p?.identifiers.footprint.value||p?.footprint.state!=='observed')
      issues.push('unknown-or-different-layout-export-footprints');
    const layout=right.map(describe);
    const references=[export_footprint,...group.flatMap(c=>[c.footprint.value,c.device_footprint?.value]),
      ...layout.flatMap(c=>[c.identifiers.footprint.value,c.device_footprint])];
    const footprint_state=group.some(c=>c.footprint_state==='conflict')||new Set(references.filter(uuid)).size>1?'conflict':
      references.every(uuid)&&!issues.length?'all-explicit-agree':'unresolved';
    const byPointer=new Map((pins.get(uid)??[]).map(pin=>[pin.pointer,pin]));
    const comparePad=padLookup(p);
    const primitives=group.map(c=>({
      primitive_id:c.primitive_id,part_id:c.part_id,source:c.source,source_part:c.source_part,
      unique_id:c.unique_id,designator:c.designator,device:c.device,symbol:c.symbol,device_symbol:c.device_symbol,
      footprint:c.footprint,device_footprint:c.device_footprint,
      pins:c.pins.map(pin=>{
        const exp=pin.enet_pin!,link=byPointer.get(exp.pointer);
        if(!link?.source||!isDeepStrictEqual(link.source.component,c.source)||!isDeepStrictEqual(link.source.pin,pin.source)||
           exp.number!==link.number||exp.net!==link.net||exp.sha256!==census.export_source.sha256)
          throw Error('Inconsistent selected pin');
        byPointer.delete(exp.pointer);
        const {pads,declarations,exact}=comparePad(exp.number);
        const state=issues.length?'unresolved-layout':pads.length>1||declarations.length>1?'ambiguous':
          !pads.length||!declarations.length?'missing':!exact?'conflict':
          !exp.net.trim()||!exact.net_name.trim()?'blank':compare(exp.net,exact.net_name);
        return {source:pin.source,number:pin.number,name:pin.name,enet_pin:exp,pads,declarations,state,intentional_nc:'unknown'};
      })
    }));
    if(byPointer.size)throw Error('Incomplete selected pin census');
    return {uid,pointer,export_footprint,footprint_state,layout,designator_owners:targets.map(t=>t.source),issues,primitives};
  });
  if(rows.length!==units.size||rows.length!==projection.coverage.matched_selected_logical_count)
    throw Error('Incomplete selected component census');
  const observed=rows.flatMap(r=>r.primitives.flatMap(c=>c.pins));
  const counts:Record<string,number>={};
  for(const pin of observed)counts[pin.state]=(counts[pin.state]??0)+1;
  return {schema_version:1,kind:'source-selected-claims',state:'candidate',scope:'selected-page-units-against-board-and-export',
    board,page,selected_page:projection.source,selected_primitive_ids:ids,export_source:census.export_source,
    manifest_sha256:census.manifest_sha256,inventory:census.inventory,excluded_design_files:census.excluded_design_files,rows,
    summary:{components:rows.length,primitives:selected.length,pins:observed.length,by_state:counts,
      missing_direct_footprints:selected.filter(c=>c.footprint.state==='missing').length,
      missing_direct_symbols:selected.filter(c=>c.symbol.state==='missing').length},
    inheritance:'not-applied',physical_mapping:'unverified',connectivity:'not-inferred',engineering_gate:'blocked',
    engineering_verified:false,revision_authority:'unknown',enet_page_scope:'unknown',producer_authenticated:false,
    design_wide_coverage:'unverified',electrical_verification:'not-run',atomic_snapshot:false};
}
