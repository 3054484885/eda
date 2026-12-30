/** Shared by the browser bundle and offline receipt checker. No host or Node dependencies. */
export const version = '0.26.0';
export const maxPins = 256;
export const id = (value: unknown): string | null =>
  typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}(?![\s\S])/u.test(value) ? value : null;
export function context(project: unknown, page: unknown, tab: unknown) {
  const project_id=id(project), page_id=id(page);
  if (!project_id || !page_id || (!id(tab) && tab!==page_id+'@'+project_id)) return null;
  return {project_id,page_id,tab_id:tab as string,document_type:1 as const};
}

export function field(value:unknown, empty=false) {
  if(typeof value!=='string' || value.length>128 || (!empty && !value.trim()) ||
    /[\p{Cc}\p{Cs}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(value)) throw Error('Invalid text');
  return value;
}
function object(value:unknown): Record<string,unknown> {
  if(!value || typeof value!=='object' || Array.isArray(value)) throw Error('Expected object');
  return value as Record<string,unknown>;
}
export function component(raw:unknown) {
  const c=object(raw), rows=c.pins;
  if(!Array.isArray(rows) || !rows.length || rows.length>maxPins) throw Error('Invalid pin count');
  const seen=new Set<string>();
  const pins=Array.from(rows, row=>{
    const p=object(row), primitive_id=field(p.primitive_id), no_connected=p.no_connected;
    if(seen.has(primitive_id) || (no_connected!==null && typeof no_connected!=='boolean')) throw Error('Invalid pin');
    seen.add(primitive_id);
    return {primitive_id,number:field(p.number),name:field(p.name,true),no_connected};
  }).sort((a,b)=>a.primitive_id<b.primitive_id?-1:a.primitive_id>b.primitive_id?1:0);
  return {primitive_id:field(c.primitive_id),unique_id:field(c.unique_id),designator:field(c.designator),
    subpart_name:c.subpart_name===null?null:field(c.subpart_name,true),pins};
}
// Only names and IDs from the source instance, never the full library objects.
export function reference(library:unknown, uuid:unknown, name:unknown, nested=false) {
  const library_uuid=id(library), objectId=id(uuid);
  if(!library_uuid || !objectId) throw Error('Invalid library reference');
  return {library_uuid,uuid:objectId,name:name===null?null:field(name,true),
    ...(nested?{uuid_path:'uuid.uuid' as const}:{})};
}

export function modelReference(library:unknown, raw:unknown, name:unknown) {
  const library_uuid=id(library), uuid=field(raw);
  const parts=uuid.split('|');
  if(!library_uuid || !id(parts[0]) || (parts.length!==1 && (parts.length!==2 || parts[1]!==library_uuid)))
    throw Error('Invalid model reference');
  return {library_uuid,uuid,name:name===null?null:field(name,true)};
}
function binding(raw:unknown, allowNested=false) {
  if(raw===null) return null;
  const r=object(raw);
  if('uuid_path' in r && (!allowNested || r.uuid_path!=='uuid.uuid')) throw Error('Invalid reference path');
  return reference(r.library_uuid,r.uuid,r.name,r.uuid_path==='uuid.uuid');
}
export type Bindings = Record<'device'|'symbol'|'footprint',ReturnType<typeof binding>>;
export function header() {
  return {schema_version:1,kind:'eda-browser-online-context',extension_version:version,
    origin_authority:'unknown',revision_authority:'unknown',fresh_readback:'not-run',
    design_write:'not-run',project_export:'not-checked',engineering_verified:false} as const;
}
export function candidate(scope:NonNullable<ReturnType<typeof context>>, part:ReturnType<typeof component>, bindings?:Bindings) {
  const result={...header(),state:'pins-candidate',reason:null,context:scope,component:part} as const;
  return bindings ? {...result,state:'bindings-candidate',bindings} as const : result;
}
export function pcbContext(project:unknown, pcb:unknown, tab:unknown) {
  const view=context(project,pcb,tab);
  return view && {project_id:view.project_id,pcb_id:view.page_id,tab_id:view.tab_id,document_type:3 as const};
}
export function pcbComponent(raw:unknown) {
  const c=object(raw), rows=c.pads, parent_id=field(c.primitive_id);
  if(!Array.isArray(rows) || !rows.length || rows.length>maxPins) throw Error('Invalid pad count');
  const seen=new Set([parent_id]);
  const pads=Array.from(rows,row=>{
    const p=object(row), primitive_id=field(p.primitive_id);
    if(seen.has(primitive_id) || p.parent_id!==parent_id) throw Error('Invalid pad identity');
    seen.add(primitive_id);
    return {primitive_id,parent_id,number:field(p.number),net:p.net===null?null:field(p.net,p.net==='')};
  }).sort((a,b)=>a.primitive_id<b.primitive_id?-1:a.primitive_id>b.primitive_id?1:0);
  return {primitive_id:parent_id,unique_id:field(c.unique_id),designator:field(c.designator),pads};
}
export function padsCandidate(scope:NonNullable<ReturnType<typeof pcbContext>>, part:ReturnType<typeof pcbComponent>,
  bindings:Pick<Bindings,'device'|'footprint'>,model_3d?:ReturnType<typeof modelReference>|null) {
  return {...header(),state:'pads-candidate',reason:null,context:scope,component:part,bindings,physical_mapping:'not-run',
    ...(model_3d===undefined?{}:{model_3d})} as const;
}
export const maxComponents=256, maxBoardPads=4096, maxPagePins=4096;
type Item=Pick<ReturnType<typeof padsCandidate>,'component'|'bindings'>;
export const maxNetlistBytes=1024*1024;
type SchematicNetlistApi='sch_Netlist.getNetlist'|'sch_ManufactureData.getNetlistFile';
export function netlist<T extends 'pcb_Net.getNetlist'|SchematicNetlistApi>(api:T,bytes:unknown,sha256:unknown) {
  if(typeof bytes!=='number'||!Number.isSafeInteger(bytes)||bytes<1||bytes>maxNetlistBytes||
    typeof sha256!=='string'||!/^[0-9a-f]{64}(?![\s\S])/u.test(sha256)) throw Error('Invalid netlist digest');
  return {api,format:'JLCEDA',bytes,sha256,samples:2} as const;
}
export function boardCandidate(scope:NonNullable<ReturnType<typeof pcbContext>>, modified:unknown, items:Item[],
  pcb_netlist:ReturnType<typeof netlist<'pcb_Net.getNetlist'>>|null=null) {
  if(!items.length || items.length>maxComponents) throw Error('Invalid component count');
  let total=0;
  const ids=new Set<string>(), uids=new Set<string>(), labels=new Set<string>();
  for(const {component:c} of items){
    total+=c.pads.length;
    if(total>maxBoardPads || ids.has(c.primitive_id) || uids.has(c.unique_id) || labels.has(c.designator))
      throw Error('Invalid board identity or count');
    ids.add(c.primitive_id);
    uids.add(c.unique_id);
    labels.add(c.designator);
  }
  items.sort((a,b)=>a.component.primitive_id<b.component.primitive_id?-1:1);
  return {...header(),state:'board-candidate',reason:null,context:scope,
    project_modified_at:modified===null?null:field(modified),items,pcb_netlist,physical_mapping:'not-run'} as const;
}
function schematicItem(raw:unknown) {
  const item=object(raw), b=object(item.bindings);
  return {component:component(item.component),bindings:{
    device:binding(b.device),symbol:binding(b.symbol),footprint:binding(b.footprint)}};
}
export function pageItems(items:ReturnType<typeof schematicItem>[]) {
  if(!items.length || items.length>maxComponents) throw Error('Invalid page size');
  const ids=new Set<string>(), labels=new Map<string,string>();
  const groups=new Map<string,{label:string; units:Set<string>; numbers:Set<string>}>();
  let total=0;
  for(const {component:c} of items){
    const uid=c.unique_id, label=c.designator, unit=c.subpart_name??'';
    if(ids.has(c.primitive_id) || (labels.has(label) && labels.get(label)!==uid) ||
      (total+=c.pins.length)>maxPagePins) throw Error('Invalid page identity or count');
    ids.add(c.primitive_id);
    labels.set(label,uid);
    const group=groups.get(uid)??{label,units:new Set<string>(),numbers:new Set<string>()};
    if(group.label!==label || group.units.has(unit) ||
      (group.units.size && (!unit.trim() || group.units.has('')))) throw Error('Ambiguous unit');
    group.units.add(unit.trim()?unit:'');
    for(const p of c.pins){
      if(group.numbers.has(p.number)) throw Error('Ambiguous pin number');
      group.numbers.add(p.number);
    }
    groups.set(uid,group);
  }
  return items.sort((a,b)=>a.component.primitive_id<b.component.primitive_id?-1:1);
}
export function pageCandidate(scope:NonNullable<ReturnType<typeof context>>,modified:unknown,
    items:ReturnType<typeof pageItems>,bytes:unknown,sha256:unknown,api:SchematicNetlistApi='sch_Netlist.getNetlist'){
  return {...header(),state:'page-candidate',reason:null,context:scope,
    project_modified_at:modified===null?null:field(modified),items,
    schematic_netlist:netlist(api,bytes,sha256),
    scope:'current-page-parts',unit_coverage:'unverified',design_wide_coverage:'unverified',physical_mapping:'not-run'} as const;
}
function pcbItem(raw:unknown,allowNested:boolean) {
  const item=object(raw), b=object(item.bindings);
  return {component:pcbComponent(item.component),bindings:{device:binding(b.device,allowNested),footprint:binding(b.footprint)}};
}
export const maxTreeEntries=4096;
export function treeId(raw:unknown){
  const value=id(raw);
  if(!value) throw Error('Invalid tree ID');
  return value;
}
type Scope=NonNullable<ReturnType<typeof context>|ReturnType<typeof pcbContext>>;
export function boardLink(raw:unknown,scope:Scope){
  if(raw===null) return null;
  const link=object(raw), rows=link.page_ids;
  if(!Array.isArray(rows)||!rows.length||rows.length>maxTreeEntries) throw Error('Invalid page list');
  const board_id=link.board_id===null?null:treeId(link.board_id);
  const schematic_id=treeId(link.schematic_id),pcb_id=treeId(link.pcb_id);
  const page_ids=Array.from(rows,treeId).sort();
  const ids=[scope.project_id,board_id,schematic_id,pcb_id,...page_ids];
  if(page_ids.length+2+Number(board_id!==null)>maxTreeEntries || new Set(ids).size!==ids.length ||
     (scope.document_type===1?!page_ids.includes(scope.page_id):scope.pcb_id!==pcb_id))
    throw Error('Invalid board membership');
  return {board_name:field(link.board_name),board_id,schematic_id,pcb_id,page_ids};
}
// Ordered by the first release supporting each receipt shape. Never parse versions as floats.
const releases=['0.3.0','0.4.0','0.5.0','0.6.0','0.7.0','0.8.0','0.9.0','0.10.0','0.11.0','0.12.0','0.13.0','0.14.0','0.15.0','0.16.0','0.17.0','0.18.0','0.19.0','0.20.0','0.21.0','0.22.0','0.23.0','0.24.0','0.25.0',version] as const;
const feature=(first:typeof releases[number])=>{
  const supported=new Set<unknown>(releases.slice(releases.indexOf(first)));
  return (v:unknown)=>supported.has(v);
};
export const supportsPageInventory=feature('0.16.0');
export const supportsAttributes=feature('0.17.0');
export const supportsCapture=feature('0.18.0');
export const supportsSourceReadback=feature('0.25.0');
export const supportsNestedDevice=feature('0.10.0');
const supportsSchematicNetlistFile=feature('0.19.0');
export function projectReceipt(raw:unknown) {
  const value=object(raw), scope=object(value.context), v=value.extension_version;
  const release=releases.findIndex(x=>x===v);
  const first={'pins-candidate':'0.3.0','bindings-candidate':'0.4.0','pads-candidate':'0.5.0',
    'board-candidate':'0.6.0','page-candidate':'0.8.0'} as const;
  if(typeof value.state!=='string'||!Object.hasOwn(first,value.state)||
    release<releases.indexOf(first[value.state as keyof typeof first])) throw Error('Unsupported receipt');
  const extension_version=releases[release]!;
  if(value.state==='pads-candidate'||value.state==='board-candidate'){
    const pcb=pcbContext(scope.project_id,scope.pcb_id,scope.tab_id);
    if(!pcb) throw Error('Invalid PCB context');
    if(value.state==='board-candidate'){
      if(!Array.isArray(value.items)||value.items.length>maxComponents) throw Error('Invalid items');
      const rows=Array.from(value.items,row=>pcbItem(row,supportsNestedDevice(v)));
      if(v==='0.6.0'){
        const {pcb_netlist,...legacy}=boardCandidate(pcb,value.project_modified_at,rows);
        return {...legacy,extension_version:v} as const;
      }
      const n=value.pcb_netlist===null?null:object(value.pcb_netlist);
      const result={...boardCandidate(pcb,value.project_modified_at,rows,n && netlist('pcb_Net.getNetlist',n.bytes,n.sha256)),extension_version};
      if(v==='0.7.0'||v==='0.8.0')return result;
      return n?{...result,board_link:boardLink(value.board_link,pcb)} as const:result;
    }
    const item=pcbItem(value,supportsNestedDevice(v));
    let model:ReturnType<typeof modelReference>|null|undefined;
    if(release>=releases.indexOf('0.26.0') && Object.hasOwn(value,'model_3d')){
      const raw=value.model_3d===null?null:object(value.model_3d);
      model=raw && modelReference(raw.library_uuid,raw.uuid,raw.name);
    }
    return {...padsCandidate(pcb,item.component,item.bindings,model),extension_version} as const;
  }
  const view=context(scope.project_id,scope.page_id,scope.tab_id);
  if(!view) throw Error('Invalid context');
  if(value.state==='page-candidate'){
    if(!Array.isArray(value.items)||value.items.length>maxComponents) throw Error('Invalid items');
    const rows=pageItems(Array.from(value.items,schematicItem)), n=object(value.schematic_netlist);
    const api=n.api;
    if(api!=='sch_Netlist.getNetlist'&&(api!=='sch_ManufactureData.getNetlistFile'||!supportsSchematicNetlistFile(v)))
      throw Error('Invalid schematic netlist API');
    const result={...pageCandidate(view,value.project_modified_at,rows,n.bytes,n.sha256,api),extension_version};
    return v==='0.8.0'?result:{...result,board_link:boardLink(value.board_link,view)} as const;
  }
  if(value.state==='bindings-candidate'){
    const {component:part,bindings}=schematicItem(value);
    return {...candidate(view,part,bindings),extension_version} as const;
  }
  return {...candidate(view,component(value.component)),extension_version} as const;
}
