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
type Template={type:string;line:number;parts:Map<string,number>;meta?:number;refs?:Record<string,unknown>};
function templateRecord(doc:Template,type:string,rawId:unknown,b:Record<string,unknown>,line:number){
  if(type==='META'){
    if(doc.meta)throw Error();
    doc.meta=line;
    if(doc.type==='DEVICE'&&'attributes' in b)doc.refs=object(b.attributes);
  }else if(type==='PART'){
    const name=field(rawId);
    if(doc.type!=='SYMBOL'||doc.parts.has(name))throw Error();
    doc.parts.set(name,line);
  }else if(doc.type==='DEVICE')throw Error();
}
function findTemplate(docs:Map<string,Template>,uuid:unknown,type:string){
  if(uuid===undefined||uuid==='')return;
  const doc=docs.get(treeId(uuid));
  if(doc&&doc.type!==type)throw Error();
  return doc;
}
function readPage(text:string,pageId:string,schematicId?:string){
  const components=new Map<string,{part:string;line:number}>(), attrs=new Map<string,Map<string,Attribute>>();
  const docs=new Map<string,Template>();
  let current:Template|undefined;
  const ids=new Set<string>();
  const lines=text.replace(/^\uFEFF/u,'').split(/\r?\n/u,32770);
  if(lines.at(-1)==='')lines.pop();
  if(lines.length>32768||!id(pageId))throw Error();
  let page=0, meta=false;
  for(const [i,row] of lines.entries()){
    const line=i+1, split=row.indexOf('||');
    if(split<1||row.length>131072||row.includes('\r'))throw Error();
    const h=object(parseStrictJson(row.slice(0,split))), type=field(h.type);
    const body=row.slice(split+2);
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
      const uuid=treeId(b.uuid);
      if(docs.has(uuid))throw Error();
      if(b.docType==='SCH_PAGE'){
        if(uuid!==pageId)throw Error();
        page=line;
      }else{
        const kind=field(b.docType);
        if(!templates.has(kind))throw Error();
        current={type:kind,line,parts:new Map()};
        docs.set(uuid,current);
      }
      continue;
    }
    if(!page){
      if(!current)throw Error();
      templateRecord(current,type,h.id,b,line);
      continue;
    }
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
  return {components,attrs,docs,page};
}
const counts=()=>({match:0,mismatch:0,absent:0,empty:0,host_unknown:0});
const declarationCounts=()=>({declared_match:0,declared_mismatch:0,unresolved:0,host_unknown:0,
  direct_conflict:0,missing_direct_match:0});
export function compareSource(text:string,pageId:string,items:ReturnType<typeof pageItems>,schematicId?:string,trace=false){
  const source_bytes=sourceBlob(text).size;
  const {components,attrs,docs,page}=readPage(text,pageId,schematicId);
  const fields={device:counts(),symbol:counts(),footprint:counts()};
  const declarations={symbol:declarationCounts(),footprint:declarationCounts()};
  const locators:{unit_index:number;component_line:number;designator_line:number;unique_id_line:number;
    device:object;footprint:object;symbol:{state:string;document_line:number|null;
      declared_document_line?:number|null;direct_conflict?:boolean|null}}[]=[];
  const issues:{unit_index:number;component_line:number;attr_line:number|null;field:keyof typeof keys;state:string}[]=[];
  let issue_count=0;
  for(const [i,{component:c,bindings}] of pageItems([...items]).entries()){
    const part=components.get(c.primitive_id), direct=attrs.get(c.primitive_id);
    if(!part||part.part!==c.subpart_name||!direct||direct.get('Designator')?.value!==c.designator||
       direct.get('Unique ID')?.value!==c.unique_id)throw Error();
    const device=findTemplate(docs,direct.get('Device')?.value,'DEVICE');
    const inspect=(key:keyof typeof keys)=>{
      const attr=direct.get(keys[key]), ref=bindings[key];
      const state=!attr?'absent':attr.value===''?'empty':!ref?'host_unknown':ref.uuid===attr.value?'match':'mismatch';
      fields[key][state]++;
      if(state!=='match'){
        issue_count++;
        if(issues.length<12)issues.push({unit_index:i+1,component_line:part.line,attr_line:attr?.line??null,field:key,state});
      }
      const type=keys[key].toUpperCase();
      const original=key==='device'?device:findTemplate(docs,attr?.value,type);
      const position={attr_line:attr?.line??null,state,document_line:original?.line??null};
      if(key==='device')return {...position,meta_line:device?.meta??null};
      // Follow only the device explicitly named by this unit, never a host or ENET fallback.
      const uuid=device?.refs?.[keys[key]], doc=findTemplate(docs,uuid,type);
      const partLine=key==='symbol'?doc?.parts.get(part.part):undefined;
      const complete=!!doc&&(key!=='symbol'||!!partLine);
      const declaration=!complete?'unresolved':!ref?'host_unknown':uuid===ref.uuid?'declared_match':'declared_mismatch';
      const conflict=attr?.value&&uuid?attr.value!==uuid:null;
      const totals=declarations[key];
      totals[declaration]++;
      if(conflict)totals.direct_conflict++;
      if(!attr&&declaration==='declared_match')totals.missing_direct_match++;
      return {...position,declaration,declared_document_line:doc?.line??null,
        ...(key==='symbol'?{part_line:partLine??null}:{}),direct_conflict:conflict};
    };
    const deviceRow=inspect('device'),symbol=inspect('symbol'),footprint=inspect('footprint');
    if(trace)locators.push({unit_index:i+1,component_line:part.line,designator_line:direct.get('Designator')!.line,
      unique_id_line:direct.get('Unique ID')!.line,device:deviceRow,symbol,footprint});
  }
  return {source_bytes,observed_units:items.length,source_components:components.size,
    unobserved_components:components.size-items.length,fields,issue_count,issues,truncated:issues.length<issue_count,
    declarations,inheritance:'unknown',...(trace?{page_line:page,locators}:{})};
}
export function sourceReport(receipt:ReturnType<typeof projectReceipt>,enet:ReturnType<typeof indexEnet>,
    text:string,source_sha256:string,trace=false){
  if(receipt.state!=='page-candidate')throw Error();
  const comparison=compare(receipt,enet);
  const summary=summarizeSide(comparison);
  const result=compareSource(text,receipt.context.page_id,receipt.items,
    'board_link' in receipt?receipt.board_link?.schematic_id:undefined,trace);
  if(trace){
    if(!('logical' in comparison)||!comparison.logical||!result.locators)throw Error();
    const byUnit=new Map(comparison.logical.flatMap(c=>c.comparison?.units.map(u=>[u.index,u.bindings] as const)??[]));
    result.locators=result.locators.map((row,i)=>({...row,host_vs_enet:byUnit.get(i)??null}));
  }
  return {schema_version:1,kind:trace?'page-source-trace':'page-source-summary',state:'candidate-checked',extension_version:receipt.extension_version,
    source_sha256,enet_sha256:summary.sha256,...result,summary,engineering_gate:'blocked',engineering_verified:false,
    host_authenticated:false,common_revision:'unknown',design_wide_coverage:'unverified',unit_coverage:'unverified',
    design_write:'not-run',physical_mapping:'not-run'} as const;
}
