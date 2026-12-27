/** Narrow SCH_PAGE snapshot profile. No log reconstruction or template inheritance. */
import {field,id,pageItems,projectReceipt,treeId} from './browser-pins.js';
import {compare,indexEnet,summarizeSide} from './browser-compare.js';
import {parseStrictJson} from './strict-json.js';

export const maxSourceBytes=2*1024*1024;
export function sourceBlob(text:unknown){
  if(typeof text!=='string'||!text.length||text.length>maxSourceBytes||/\p{Cs}/u.test(text))throw Error();
  const blob=new Blob([text]);
  if(blob.size>maxSourceBytes)throw Error();
  return blob;
}
function object(value:unknown){
  if(!value||typeof value!=='object'||Array.isArray(value))throw Error();
  return value as Record<string,unknown>;
}
const keys={device:'Device',symbol:'Symbol',footprint:'Footprint'} as const;
const identity=new Set(['Designator','Unique ID',...Object.values(keys)]);
const templates=new Set(['DEVICE','SYMBOL','FOOTPRINT','BLOB']);
const pageTypes=new Set(['META','COMPONENT','ATTR','CANVAS','ELE_PLACEHOLDER','LINE','WIRE','TEXT','POLY','RECT']);
type Attribute={value:string;line:number};
function readPage(text:string,pageId:string,schematicId?:string){
  const components=new Map<string,{part:string;line:number}>(), attrs=new Map<string,Map<string,Attribute>>();
  const ids=new Set<string>();
  const lines=text.replace(/^\uFEFF/u,'').split(/\r?\n/u,32770);
  if(lines.at(-1)==='')lines.pop();
  if(lines.length>32768||!id(pageId))throw Error();
  let page=false, started=false, meta=false;
  for(const [i,row] of lines.entries()){
    const line=i+1, split=row.indexOf('||');
    if(split<1||row.length>131072||row.includes('\r'))throw Error();
    const h=object(parseStrictJson(row.slice(0,split))), type=field(h.type);
    const body=row.slice(split+2);
    if(!started&&type!=='DOCHEAD')throw Error();
    if(page){
      const key=treeId(h.id);
      if(!pageTypes.has(type)||ids.has(key))throw Error();
      ids.add(key);
      // Only geometry can have an empty body. Its ID still occupies the page namespace.
      if(type==='LINE'&&(body===''||body==='|'))continue;
    }
    if(!body.endsWith('|'))throw Error();
    const b=object(parseStrictJson(body.slice(0,-1)));
    if(type==='DOCHEAD'){
      if(page)throw Error();
      started=true;
      if(b.docType==='SCH_PAGE'){
        if(b.uuid!==pageId)throw Error();
        page=true;
      }else if(!templates.has(field(b.docType)))throw Error();
      continue;
    }
    if(!page)continue;
    const key=treeId(h.id);
    if(type==='META'){
      if(meta||('schematic' in b&&schematicId!==undefined&&b.schematic!==schematicId))throw Error();
      meta=true;
    }else if(type==='COMPONENT'){
      if('attrs' in b && Object.keys(object(b.attrs)).some(k=>identity.has(k)))throw Error();
      components.set(key,{part:field(b.partId),line});
    }else if(type==='ATTR'){
      const name=field(b.key);
      if(!identity.has(name))continue;
      const parent=treeId(b.parentId), map=attrs.get(parent)??new Map<string,Attribute>();
      if(map.has(name))throw Error();
      const value=field(b.value,true);
      if(name!=='Unique ID'&&name!=='Designator'&&value!==''&&!id(value))throw Error();
      map.set(name,{value,line});
      attrs.set(parent,map);
    }
  }
  if(!page)throw Error();
  for(const parent of attrs.keys())if(!components.has(parent))throw Error();
  return {components,attrs};
}
const counts=()=>({match:0,mismatch:0,absent:0,empty:0,host_unknown:0});
export function compareSource(text:string,pageId:string,items:ReturnType<typeof pageItems>,schematicId?:string){
  const source_bytes=sourceBlob(text).size;
  const {components,attrs}=readPage(text,pageId,schematicId);
  const fields={device:counts(),symbol:counts(),footprint:counts()};
  const issues:{unit_index:number;component_line:number;attr_line:number|null;field:keyof typeof keys;state:string}[]=[];
  let issue_count=0;
  for(const [i,{component:c,bindings}] of pageItems([...items]).entries()){
    const part=components.get(c.primitive_id), direct=attrs.get(c.primitive_id);
    if(!part||part.part!==c.subpart_name||!direct||direct.get('Designator')?.value!==c.designator||
       direct.get('Unique ID')?.value!==c.unique_id)throw Error();
    for(const key of Object.keys(keys) as (keyof typeof keys)[]){
      const attr=direct.get(keys[key]), ref=bindings[key];
      const state=!attr?'absent':attr.value===''?'empty':!ref?'host_unknown':ref.uuid===attr.value?'match':'mismatch';
      fields[key][state]++;
      if(state==='match')continue;
      issue_count++;
      if(issues.length<12)issues.push({unit_index:i+1,component_line:part.line,attr_line:attr?.line??null,field:key,state});
    }
  }
  return {source_bytes,observed_units:items.length,source_components:components.size,
    unobserved_components:components.size-items.length,fields,issue_count,issues,truncated:issues.length<issue_count};
}
export function sourceReport(receipt:ReturnType<typeof projectReceipt>,enet:ReturnType<typeof indexEnet>,
    text:string,source_sha256:string){
  if(receipt.state!=='page-candidate')throw Error();
  const summary=summarizeSide(compare(receipt,enet));
  const result=compareSource(text,receipt.context.page_id,receipt.items,
    'board_link' in receipt?receipt.board_link?.schematic_id:undefined);
  return {schema_version:1,kind:'page-source-summary',state:'candidate-checked',extension_version:receipt.extension_version,
    source_sha256,enet_sha256:summary.sha256,...result,summary,engineering_gate:'blocked',engineering_verified:false,
    host_authenticated:false,common_revision:'unknown',design_wide_coverage:'unverified',unit_coverage:'unverified',
    design_write:'not-run',physical_mapping:'not-run'} as const;
}
