/** Narrow SCH_PAGE snapshot profile. No log reconstruction or template inheritance. */
import {field,id,pageItems,projectReceipt,supportsAttributes,supportsPageInventory,treeId} from './browser-pins.js';
import {compare,indexEnet,summarizeSide} from './browser-compare.js';
import {parseStrictJson} from './strict-json.js';

export const maxSourceBytes=2*1024*1024;
export const maxCaptureBytes=4*1024*1024;
export type SourceReadback={state:'same-page-records';repeat_sha256:string};

function activePageHeader(outer:Record<string,unknown>,body:Record<string,unknown>,pageId:string){
  return Object.keys(outer).length===1&&outer.type==='DOCHEAD'&&Object.keys(body).length===6&&
    body.docType==='SCH_PAGE'&&body.uuid===pageId&&
    typeof body.client==='string'&&/^[0-9a-f]{16}(?![\s\S])/u.test(body.client)&&
    typeof body.updateTime==='number'&&Number.isSafeInteger(body.updateTime)&&body.updateTime>=0&&
    body.version===String(body.updateTime)&&typeof body.editVersion==='string'&&
    /^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}(?![\s\S])/u.test(body.editVersion);
}

function activeSourceHeader(text:string,pageId:string){
  const end=text.indexOf('\n');
  if(end<0||end>1024)return;
  const bodyEnd=text[end-1]==='\r'?end-1:end;
  const line=text.slice(0,bodyEnd), split=line.indexOf('||');
  if(split<1||!line.endsWith('|'))return;
  const outer=line.slice(0,split);
  const body=object(parseStrictJson(line.slice(split+2,-1)));
  if(activePageHeader(object(parseStrictJson(outer)),body,pageId))
    return {outer,editVersion:body.editVersion,bodyEnd};
}

/** Compare two in-memory active page exports. The caller still parses the full first snapshot. */
export function sameActivePageRecords(first:string,second:string,pageId:string){
  const a=activeSourceHeader(first,pageId), b=activeSourceHeader(second,pageId);
  return !!a&&!!b&&a.outer===b.outer&&a.editVersion===b.editVersion&&
    first.slice(a.bodyEnd)===second.slice(b.bodyEnd);
}

export function sourceReadback(raw:unknown,text:string,pageId:string,sourceSha256:string):SourceReadback{
  const rec=object(raw);
  if(Object.keys(rec).length!==2||rec.state!=='same-page-records'||
    typeof rec.repeat_sha256!=='string'||!/^[0-9a-f]{64}(?![\s\S])/u.test(rec.repeat_sha256)||
    rec.repeat_sha256===sourceSha256||!activeSourceHeader(text,pageId))throw Error();
  return {state:'same-page-records',repeat_sha256:rec.repeat_sha256};
}

export function dialogJson(payload:object,indent=0){
  return JSON.stringify(payload,null,indent).replaceAll('<','\\u003c').replaceAll('>','\\u003e').replaceAll('&','\\u0026')
    .replaceAll('\u2028','\\u2028').replaceAll('\u2029','\\u2029');
}
export function captureJson(receipt:ReturnType<typeof projectReceipt>,enet:string,source:string,
    attributes:Row[],attribute_binding_sha256:string,source_readback?:SourceReadback){
  const message=dialogJson({schema_version:source_readback?2:1,kind:'page-attribute-capture',receipt,enet,
    source,attributes,attribute_binding_sha256,...(source_readback?{source_readback}:{})});
  if(new Blob([message]).size>maxCaptureBytes)throw Error();
  return message;
}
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
type Attribute={value:string|null;line:number};
function attributeRow(raw:unknown){
  const a=object(raw), value=a.value;
  if(value!==null&&(typeof value!=='string'||value.length>131072||/\p{Cs}/u.test(value)))throw Error();
  return {id:treeId(a.id),parentId:treeId(a.parentId),key:field(a.key),value};
}
type Row=ReturnType<typeof attributeRow>;
export function attributeSample(raw:unknown){
  if(!Array.isArray(raw)||!raw.length||raw.length>32768)throw Error();
  const ids=new Set<string>(), rows:Row[]=[];
  let size=0;
  for(const item of raw){
    const row=attributeRow(item);
    size+=row.id.length+row.parentId.length+row.key.length+(row.value?.length??0);
    if(size>maxSourceBytes||ids.has(row.id))throw Error();
    ids.add(row.id);
    rows.push(row);
  }
  return rows.sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
}
export function attributeBinding(receipt:ReturnType<typeof projectReceipt>,source_sha256:string,rows:Row[],
    readback?:SourceReadback){
  if(receipt.state!=='page-candidate'||!supportsAttributes(receipt.extension_version))throw Error();
  const raw=JSON.stringify(rows);
  if(new Blob([raw]).size>maxSourceBytes)throw Error();
  const binding=JSON.stringify(receipt)+'\n'+source_sha256+'\n'+raw;
  return readback?binding+'\n'+JSON.stringify(readback):binding;
}
function compareAttributes(source:(Row&{line:number})[],host:Row[]){
  const remaining=new Map(host.map(row=>[row.id,row]));
  const result={source_count:source.length,host_count:host.length,match:0,mismatch:0,source_only:0,host_only:0,
    sample:[] as object[],truncated:false};
  const state=(row?:Row)=>!row?'absent':row.value===null?'null_value':row.value===''?'empty':'text';
  function compare(a?:Row&{line:number},b?:Row){
    const same=!!a&&!!b;
    if(same&&a.parentId===b.parentId&&a.key===b.key&&a.value===b.value){result.match++;return;}
    result[!a?'host_only':!b?'source_only':'mismatch']++;
    if(result.sample.length===12){result.truncated=true;return;}
    result.sample.push({source_line:a?.line??null,source_value:state(a),host_value:state(b),
      same_parent:same?a.parentId===b.parentId:null,same_key:same?a.key===b.key:null,
      same_value:same?a.value===b.value:null});
  }
  for(const a of source){compare(a,remaining.get(a.id));remaining.delete(a.id);}
  for(const b of remaining.values())compare(undefined,b);
  return result;
}
type Template={type:string;line:number;parts:Map<string,number>;meta?:number;symbolType?:unknown;refs?:Record<string,unknown>};
const globalName='Global Net Name';
type Label={value:unknown;line:number};
type Labels={name?:Label;global?:Label;ambiguous?:boolean};
function templateRecord(doc:Template,type:string,rawId:unknown,b:Record<string,unknown>,line:number){
  if(type==='META'){
    if(doc.meta)throw Error();
    doc.meta=line;
    if(doc.type==='SYMBOL')doc.symbolType=b.docType;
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
function readPage(text:string,pageId:string,schematicId:string|undefined,inventory:boolean,all?: (Row&{line:number})[]){
  const components=new Map<string,{part:string;line:number}>(), attrs=new Map<string,Map<string,Attribute>>();
  const labels=new Map<string,Labels>();
  const docs=new Map<string,Template>();
  let current:Template|undefined;
  const ids=new Set<string>();
  const lines=text.replace(/^\uFEFF/u,'').split(/\r?\n/u,32770);
  if(lines.at(-1)==='')lines.pop();
  if(lines.length>32768||!id(pageId))throw Error();
  let page=0, meta=false, activeSnapshot=false;
  for(const [i,row] of lines.entries()){
    const line=i+1, split=row.indexOf('||');
    if(split<1||row.length>131072||row.includes('\r'))throw Error();
    const h=object(parseStrictJson(row.slice(0,split))), type=field(h.type);
    const body=row.slice(split+2);
    const key=page?treeId(h.id):'';
    if(page){
      if(!pageTypes.has(type)||ids.has(key))throw Error();
      if(activeSnapshot&&(Object.keys(h).some(k=>k!=='type'&&k!=='id'&&k!=='ticket')||
        ('ticket' in h&&(typeof h.ticket!=='number'||!Number.isSafeInteger(h.ticket)||h.ticket<0))))throw Error();
      ids.add(key);
      // Only geometry can have an empty body. Its ID still occupies the page namespace.
      if(type==='LINE'&&(body===''||body==='|'))continue;
    }
    // The active page export may omit the delimiter after its last complete object.
    const completeTail=page===1&&line===lines.length&&body.endsWith('}')&&
      ((type==='ATTR'&&all)||(type==='POLY'&&activeSnapshot));
    if(!body.endsWith('|')&&!completeTail)throw Error();
    const b=object(parseStrictJson(completeTail?body:body.slice(0,-1)));
    if(type==='DOCHEAD'){
      if(page)throw Error();
      const uuid=treeId(b.uuid);
      if(docs.has(uuid))throw Error();
      if(b.docType==='SCH_PAGE'){
        if(uuid!==pageId)throw Error();
        page=line;
        activeSnapshot=line===1&&activePageHeader(h,b,pageId);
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
    if(type==='META'){
      if(meta||('schematic' in b&&schematicId!==undefined&&b.schematic!==schematicId))throw Error();
      meta=true;
    }else if(type==='COMPONENT'){
      if('attrs' in b){
        const embedded=object(b.attrs);
        if(Object.keys(embedded).some(k=>identity.has(k)))throw Error();
        if(inventory&&('Name' in embedded||globalName in embedded))labels.set(key,{ambiguous:true});
      }
      components.set(key,{part:field(b.partId),line});
    }else if(type==='ATTR'){
      const name=field(b.key);
      if(all)all.push({...attributeRow({id:key,parentId:b.parentId,key:name,value:b.value}),line});
      if(inventory&&(name===globalName||name==='Name')&&typeof b.parentId==='string'){
        const pair=labels.get(b.parentId)??{}, k=name==='Name'?'name':'global';
        if(pair[k])pair.ambiguous=true;
        pair[k]={value:b.value,line};
        labels.set(b.parentId,pair);
      }
      if(!identity.has(name))continue;
      const parent=treeId(b.parentId), map=attrs.get(parent)??new Map<string,Attribute>();
      if(map.has(name))throw Error();
      const value=(all||activeSnapshot)&&b.value===null?null:field(b.value,true);
      if(name!=='Unique ID'&&name!=='Designator'&&value!==null&&value!==''&&!id(value))throw Error();
      map.set(name,{value,line});
      attrs.set(parent,map);
    }
  }
  if(!page)throw Error();
  for(const parent of attrs.keys())if(!components.has(parent))throw Error();
  return {components,attrs,docs,page,labels};
}
function unobservedSymbols({components,attrs,docs,labels}:ReturnType<typeof readPage>,
    items:ReturnType<typeof pageItems>,nets?:Set<string>){
  const observed=new Set(items.map(i=>i.component.primitive_id));
  const counts=()=>({match:0,mismatch:0,unknown:0});
  const out={net_flags:0,sheet_symbols:0,other_symbols:0,unresolved:0,
    global_name:{absent:0,null_value:0,empty:0,text:0,invalid:0},
    direct_vs_device:counts(),direct_vs_name:counts(),name_vs_device:counts(),
    conflicts:0,sample:[] as object[],truncated:false};
  const text=(v:unknown)=>typeof v==='string'&&v.trim()?v:undefined;
  const relation=(a?:string,b?:string)=>!a||!b?'unknown':a===b?'match':'mismatch';
  // Membership of a string in the emitted graph does not identify a connected endpoint.
  const listed=(v?:string)=>v&&nets?nets.has(v):null;
  for(const [key,c] of components){
    if(observed.has(key))continue;
    const direct=attrs.get(key),ref=direct?.get('Symbol');
    const symbol=findTemplate(docs,ref?.value??undefined,'SYMBOL');
    const kind=symbol?.parts.has(c.part)?symbol.symbolType:undefined;
    if(kind===20){out.sheet_symbols++;continue;}
    if(kind!==18){
      if(kind===2||kind===17||kind===19||kind===21||kind===22)out.other_symbols++;
      else out.unresolved++;
      continue;
    }
    out.net_flags++;
    const {global,name,ambiguous}=labels.get(key)??{};
    if(ambiguous)throw Error();
    const attr=direct?.get('Device'),device=findTemplate(docs,attr?.value??undefined,'DEVICE');
    const g=text(global?.value),n=text(name?.value);
    const declared=device?.refs?.Symbol===ref!.value?text(device?.refs?.[globalName]):undefined;
    out.global_name[!global?'absent':global.value===null?'null_value':typeof global.value!=='string'?'invalid':g?'text':'empty']++;
    const gd=relation(g,declared),gn=relation(g,n),nd=relation(n,declared);
    out.direct_vs_device[gd]++;
    out.direct_vs_name[gn]++;
    out.name_vs_device[nd]++;
    if(gd==='mismatch'||gn==='mismatch'||nd==='mismatch'){
      out.conflicts++;
      if(out.sample.length<12)out.sample.push({component_line:c.line,symbol_line:ref!.line,
        symbol_meta_line:symbol!.meta,part_line:symbol!.parts.get(c.part),device_line:attr?.line??null,
        device_meta_line:device?.meta??null,global_line:global?.line??null,name_line:name?.line??null,
        direct_vs_device:gd,direct_vs_name:gn,name_vs_device:nd,
        in_emitted_nets:{global:listed(g),name:listed(n),device:listed(declared)}});
    }
  }
  out.truncated=out.conflicts>out.sample.length;
  return out;
}
const counts=()=>({match:0,mismatch:0,absent:0,empty:0,host_unknown:0});
const declarationCounts=()=>({declared_match:0,declared_mismatch:0,unresolved:0,host_unknown:0,
  direct_conflict:0,missing_direct_match:0});
export function compareSource(text:string,pageId:string,items:ReturnType<typeof pageItems>,schematicId?:string,trace=false,
    inventory=true,nets?:Set<string>,sample?:Row[]){
  const source_bytes=sourceBlob(text).size;
  const all=sample?[] as (Row&{line:number})[]:undefined;
  const parsed=readPage(text,pageId,schematicId,inventory,all);
  const {components,attrs,docs,page}=parsed;
  const measure=()=>({...counts(),...(sample?{null_value:0}:{})});
  const fields={device:measure(),symbol:measure(),footprint:measure()};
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
    const device=findTemplate(docs,direct.get('Device')?.value??undefined,'DEVICE');
    const inspect=(key:keyof typeof keys)=>{
      const attr=direct.get(keys[key]), ref=bindings[key];
      const state=!attr?'absent':attr.value===null?'null_value':attr.value===''?'empty':!ref?'host_unknown':ref.uuid===attr.value?'match':'mismatch';
      fields[key][state]=(fields[key][state]??0)+1;
      if(state!=='match'){
        issue_count++;
        if(issues.length<12)issues.push({unit_index:i+1,component_line:part.line,attr_line:attr?.line??null,field:key,state});
      }
      const type=keys[key].toUpperCase();
      const original=key==='device'?device:findTemplate(docs,attr?.value??undefined,type);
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
    ...(all&&sample?{attributes:compareAttributes(all,sample)}:{}),
    unobserved_components:components.size-items.length,fields,issue_count,issues,truncated:issues.length<issue_count,
    ...(inventory?{unobserved:unobservedSymbols(parsed,items,nets)}:{}),
    declarations,inheritance:'unknown',...(trace?{page_line:page,locators}:{})};
}
export function sourceReport(receipt:ReturnType<typeof projectReceipt>,enet:ReturnType<typeof indexEnet>,
    text:string,source_sha256:string,trace=false,sample?:Row[]){
  if(receipt.state!=='page-candidate')throw Error();
  const comparison=compare(receipt,enet);
  const summary=summarizeSide(comparison);
  const inventory=supportsPageInventory(receipt.extension_version);
  const result=compareSource(text,receipt.context.page_id,receipt.items,
    'board_link' in receipt?receipt.board_link?.schematic_id:undefined,trace,inventory,
    inventory?new Set(enet.report.graph!.nets.map(n=>n.name)):undefined,sample);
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
