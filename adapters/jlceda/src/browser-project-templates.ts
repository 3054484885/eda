/** Offline validation of the project-library capture, with locators in its original template strings. */
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {field,treeId,type projectReceipt} from './browser-pins.js';
import {parseStrictJson} from './strict-json.js';

type Receipt=ReturnType<typeof projectReceipt>;
type Page=Extract<Receipt,{state:'page-candidate'}>;
type Board=Extract<Receipt,{state:'board-candidate'}>;
type Kind='SYMBOL'|'FOOTPRINT';
export type Template={id:string;sha256:string;lines:string[];bodyHeaderLine:number;
  pads:Map<string,{line:number;number:string}>};

const maxTemplateBytes=512*1024;
const symbolBody=new Set(['PART','PIN','ATTR','CANVAS','ELE_PLACEHOLDER','POLY','RECT',
  'CIRCLE','ELLIPSE','TEXT','TABLE','OBJ','LINE','ARC']);
const footprintBody=new Set(['LAYER','ACTIVE_LAYER','CANVAS','ELE_PLACEHOLDER','FILL','POLY','PAD',
  'ATTR','NET','RULE_TEMPLATE','PRIMITIVE','SILK_OPTS','PREFERENCE','LAYER_PHYS','RULE','RULE_SELECTOR','PANELIZE',
  'LINE','ARC','RECT','CIRCLE','TEXT','REGION','VIA','HOLE']);

function object(value:unknown):Record<string,unknown>{
  if(value===null||typeof value!=='object'||Array.isArray(value))throw Error('Invalid template object');
  return value as Record<string,unknown>;
}

function shape(value:unknown,keys:string,optional:readonly string[]=[]){
  const row=object(value),required=keys.split(' ');
  if(required.some(key=>!Object.hasOwn(row,key))||
    Object.keys(row).some(key=>!required.includes(key)&&!optional.includes(key)))throw Error('Invalid template capture fields');
  return row;
}

function array(value:unknown,size:number):unknown[]{
  if(!Array.isArray(value)||value.length!==size)throw Error('Invalid template capture count');
  return value;
}

function count(value:unknown){
  if(typeof value!=='number'||!Number.isSafeInteger(value)||value<0)throw Error('Invalid template count');
  return value;
}

function idElement(value:unknown):boolean{
  return value===null||typeof value==='string'||typeof value==='boolean'||
    Number.isSafeInteger(value)||(Array.isArray(value)&&value.every(idElement));
}

function rowId(value:unknown,type:string){
  const key=field(value);
  if(!key.startsWith('['))return key;
  const decoded=parseStrictJson(key);
  if(!Array.isArray(decoded)||decoded[0]!==type||!decoded.every(idElement))throw Error('Invalid array atom ID');
  return JSON.stringify(decoded);
}

function template(source:unknown,id:string,kind:Kind):Template{
  if(typeof source!=='string'||!source.length||source.length>maxTemplateBytes||/\p{Cs}/u.test(source)||
    Buffer.byteLength(source)>maxTemplateBytes)throw Error('Invalid template bytes');
  const lines=source.split(/\r?\n/u,32770);
  if(lines.at(-1)==='')lines.pop();
  if(lines.length<4||lines.length>32768)throw Error('Invalid template line count');
  const pads:Template['pads']=new Map(),ids=new Set<string>();
  const allowed=kind==='SYMBOL'?symbolBody:footprintBody;
  let declaration:Record<string,unknown>|undefined;
  for(const [index,row] of lines.entries()){
    const split=row.indexOf('||'),trailer=row.endsWith('|');
    if(split<1||row.includes('\r')||row.length>131072||(!trailer&&index!==lines.length-1))
      throw Error('Invalid template framing');
    const header=index===0||index===2;
    const shellText=row.slice(0,split);
    const shell=shape(parseStrictJson(index===0?shellText.replace(/^\uFEFF/u,''):shellText),
      header?'type ticket':'type ticket id',header?['client']:['client','firstTicket']);
    count(shell.ticket);
    if(Object.hasOwn(shell,'firstTicket'))count(shell.firstTicket);
    if(Object.hasOwn(shell,'client'))field(shell.client);
    const body=object(parseStrictJson(trailer?row.slice(split+2,-1):row.slice(split+2)));
    if(header){
      if(shell.type!=='DOCHEAD'||body.docType!==kind||body.uuid!==id)throw Error('Template DOCHEAD identity mismatch');
      const {user:_user,...metadata}=body;
      if(index===0)declaration=metadata;
      else if(!isDeepStrictEqual(metadata,declaration))throw Error('Template DOCHEAD metadata differs');
    }else if(index===1){
      if(shell.type!=='META'||shell.id!=='META')throw Error('Template declaration missing');
    }else{
      if(typeof shell.type!=='string'||!allowed.has(shell.type))throw Error('Invalid template body atom');
      const key=rowId(shell.id,shell.type);
      if(ids.has(key))throw Error('Duplicate template atom');
      ids.add(key);
      if(shell.type==='PAD')pads.set(treeId(shell.id),{line:index+1,number:field(body.num)});
    }
  }
  if(kind==='FOOTPRINT'&&!pads.size)throw Error('Footprint pads missing');
  return {id,sha256:createHash('sha256').update(source).digest('hex'),lines,bodyHeaderLine:3,pads};
}

function stamp(value:unknown,source:Template,expectedBytes:number,kind:Kind,schematic:boolean){
  const row=shape(value,schematic?'state ms type bytes lines docType uuid':'uuid docType bytes lines');
  if(row.uuid!==source.id||row.docType!==kind||row.bytes!==expectedBytes||row.lines!==source.lines.length)
    throw Error('Template readback metadata mismatch');
  if(schematic){
    if(row.state!=='returned'||row.type!=='string')throw Error('Template readback unavailable');
    count(row.ms);
  }
}

function checkObservation(row:Record<string,unknown>,source:Template,bytes:number,kind:Kind,schematic:boolean){
  if(row.exact!==true)throw Error('Template repeat differs');
  stamp(row.first,source,bytes,kind,schematic);
  stamp(row.repeat,source,bytes,kind,schematic);
}

export function projectTemplateSources(raw:unknown,page:Page,board:Board,selected:readonly string[]):{
  schematic:Map<string,{symbol:Template;footprint:Template}>;board:Map<string,Template>} {
  const labels=new Set(selected.map(name=>field(name)));
  if(!labels.size||labels.size>256||labels.size!==selected.length)throw Error('Invalid template selection');
  const root=shape(raw,'schema_version kind schematic board');
  const sch=shape(root.schematic,'kind initial before capabilities observations libraries embedded sameContext sameAssociations');
  const pcb=shape(root.board,'context instances same_context same_associations returned_records sampling_ms api library_uuid observations');
  const {project_id,page_id,tab_id}=page.context;
  const pcbId=board.context.pcb_id;
  if(root.schema_version!==1||root.kind!=='m41-source-project-template-candidates'||
    sch.kind!=='m41-p1-project-library-observation'||sch.sameContext!==true||sch.sameAssociations!==true||
    pcb.same_context!==true||pcb.same_associations!==true||pcb.api!=='LIB_Footprint.getDocumentSource'||
    pcb.library_uuid!=='project'||board.context.project_id!==project_id||
    !isDeepStrictEqual(sch.initial,[project_id,page_id,tab_id,1,page.project_modified_at])||
    !isDeepStrictEqual(pcb.context,[project_id,pcbId,board.context.tab_id,3,board.project_modified_at]))
    throw Error('Project template context mismatch');

  const libraries=shape(sch.libraries,'system project');
  if(libraries.project!=='project')throw Error('Project library unavailable');
  const system=treeId(libraries.system);
  const capabilities=shape(sch.capabilities,'docFootprints docSymbols symbolSource footprintSource');
  if(capabilities.symbolSource!=='function'||capabilities.footprintSource!=='function')throw Error('Template API unavailable');
  shape(sch.embedded,'state count matched');

  const expected=new Map<string,{symbol:string;footprint:string}>();
  for(const value of array(sch.before,labels.size)){
    const row=shape(value,'name found symbol symbolLibrary footprint footprintLibrary expected');
    const name=field(row.name),symbol=treeId(row.symbol),footprint=treeId(row.footprint);
    const units=page.items.filter(item=>item.component.designator===name);
    if(!labels.has(name)||expected.has(name)||!units.length||row.found!==true||row.expected!==true||
      row.symbolLibrary!==system||row.footprintLibrary!==system||units.some(({bindings})=>
        bindings.symbol?.uuid!==symbol||bindings.symbol.library_uuid!==system||
        bindings.footprint?.uuid!==footprint||bindings.footprint.library_uuid!==system))
      throw Error('Schematic template association mismatch');
    expected.set(name,{symbol,footprint});
  }

  const projectSources=new Map<string,string>();
  const checkSharedSource=(kind:Kind,source:Template)=>{
    const key=kind+':'+source.id,previous=projectSources.get(key);
    if(previous!==undefined&&previous!==source.sha256)throw Error('Conflicting project template sources');
    projectSources.set(key,source.sha256);
  };
  const found=new Map<string,Map<Kind,Template>>();
  const byIndex=array(sch.observations,2*labels.size).map(value=>{
    const row=shape(value,'designator kind uuid libraryUuid first repeat exact source');
    const name=field(row.designator),kind=row.kind;
    if(kind!=='SYMBOL'&&kind!=='FOOTPRINT')throw Error('Unexpected schematic template kind');
    const id=expected.get(name)?.[kind==='SYMBOL'?'symbol':'footprint'];
    const group=found.get(name)??new Map<Kind,Template>();
    if(!id||row.uuid!==id||row.libraryUuid!=='project'||group.has(kind)||typeof row.source!=='string')
      throw Error('Schematic template observation mismatch');
    const source=template(row.source,id,kind),bytes=Buffer.byteLength(row.source);
    checkObservation(row,source,bytes,kind,true);
    checkSharedSource(kind,source);
    group.set(kind,source);
    found.set(name,group);
    return {kind,source,bytes};
  });
  const schematic=new Map<string,{symbol:Template;footprint:Template}>();
  for(const [name,group] of found){
    const symbol=group.get('SYMBOL'),footprint=group.get('FOOTPRINT');
    if(!symbol||!footprint)throw Error('Missing schematic template');
    schematic.set(name,{symbol,footprint});
  }

  const boardBindings=new Map<string,string>();
  for(const value of array(pcb.instances,labels.size)){
    const row=shape(value,'designator found uuid libraryUuid matched');
    const name=field(row.designator),uuid=treeId(row.uuid);
    const matches=board.items.filter(item=>item.component.designator===name);
    const binding=matches.length===1?matches[0]!.bindings.footprint:null;
    if(!labels.has(name)||boardBindings.has(name)||row.found!==true||row.matched!==true||
      binding?.uuid!==uuid||binding.library_uuid!==project_id||row.libraryUuid!==binding.library_uuid)
      throw Error('PCB template association mismatch');
    boardBindings.set(name,uuid);
  }
  const boardIds=new Set(boardBindings.values()),boardSources=new Map<string,Template>();
  if(array(pcb.returned_records,2).some(n=>n!==boardIds.size))throw Error('PCB template repeat count differs');
  array(pcb.sampling_ms,2).forEach(count);
  for(const value of array(pcb.observations,boardIds.size)){
    const row=shape(value,'requested_uuid first repeat exact',['source','source_ref']);
    const id=treeId(row.requested_uuid);
    if(!boardIds.has(id)||boardSources.has(id)||Object.hasOwn(row,'source')===Object.hasOwn(row,'source_ref'))
      throw Error('PCB template observation mismatch');
    const referenced=typeof row.source_ref==='string'&&
      /^\/schematic\/observations\/(0|[1-9][0-9]{0,2})\/source(?![\s\S])/u.exec(row.source_ref);
    const ref=referenced?byIndex[Number(referenced[1])]:undefined;
    if(typeof row.source!=='string'&&(!ref||ref.kind!=='FOOTPRINT'||ref.source.id!==id))
      throw Error('Invalid PCB template source reference');
    const {source,bytes}=typeof row.source==='string'?
      {source:template(row.source,id,'FOOTPRINT'),bytes:Buffer.byteLength(row.source)}:ref!;
    checkObservation(row,source,bytes,'FOOTPRINT',false);
    checkSharedSource('FOOTPRINT',source);
    boardSources.set(id,source);
  }
  return {schematic,board:new Map(Array.from(boardBindings,([name,id])=>[name,boardSources.get(id)!]))};
}
