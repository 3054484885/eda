/** Shared by the browser bundle and offline receipt checker. No host or Node dependencies. */
export const version = '0.3.0';
export const maxPins = 256;
export const id = (value: unknown): string | null =>
  typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}(?![\s\S])/u.test(value) ? value : null;
export function context(project: unknown, page: unknown, tab: unknown) {
  const project_id=id(project), page_id=id(page);
  if (!project_id || !page_id || (!id(tab) && tab!==page_id+'@'+project_id)) return null;
  return {project_id,page_id,tab_id:tab as string,document_type:1 as const};
}

function field(value:unknown, empty=false) {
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
export function header() {
  return {schema_version:1,kind:'eda-browser-online-context',extension_version:version,
    origin_authority:'unknown',revision_authority:'unknown',fresh_readback:'not-run',
    design_write:'not-run',project_export:'not-checked',engineering_verified:false} as const;
}
export function candidate(scope:NonNullable<ReturnType<typeof context>>, part:ReturnType<typeof component>) {
  return {...header(),state:'pins-candidate',reason:null,context:scope,component:part} as const;
}
export function projectReceipt(raw:unknown) {
  const value=object(raw), scope=object(value.context);
  const view=context(scope.project_id,scope.page_id,scope.tab_id);
  if(!view) throw Error('Invalid context');
  return candidate(view,component(value.component));
}
