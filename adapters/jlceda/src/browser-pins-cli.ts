/** Offline validation only. A pasted payload has no trusted host identity. */
import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {open,stat} from 'node:fs/promises';
import {isDeepStrictEqual} from 'node:util';
import {parseStrictJson} from './strict-json.js';
import {parseFolderManifest} from './folder-manifest.js';
import {projectTemplateSources} from './browser-project-templates.js';
import {projectReceipt,field,treeId,supportsCapture,supportsSourceReadback} from './browser-pins.js';
import {attributeBinding,attributeSample,captureJson,sourceReadback,sourceReport,maxSourceBytes,maxCaptureBytes} from './browser-source.js';
import {indexEnet,compare,pinIndex,pcbObservations,sum,pairSide,joinSides,summarize,type Joint} from './browser-compare.js';

type Receipt=ReturnType<typeof projectReceipt>;
const sha256=(data:Buffer|string)=>createHash('sha256').update(data).digest('hex');
const isDigest=(value:string|undefined)=>/^[0-9a-f]{64}(?![\s\S])/u.test(value??'');
function readEnet(enet:unknown){
  if(typeof enet!=='string')throw Error();
  return indexEnet(enet,Buffer.byteLength(enet,'utf8'),createHash('sha256').update(enet,'utf8').digest('hex'));
}

function checkedReceipt(raw:unknown){
  const receipt=projectReceipt(raw);
  if(!isDeepStrictEqual(raw,receipt)) throw Error();
  return receipt;
}
const canonical=(receipt:Receipt)=>createHash('sha256').update(JSON.stringify(receipt)).digest('hex');

function comparePageBoard(input:Record<string,unknown>,strict:boolean){
  const keys=strict?['board','page','pcb_enet','schematic_enet']:['board','page'];
  if(!isDeepStrictEqual(Object.keys(input).sort(),keys))throw Error();
  const page=checkedReceipt(input.page),board=checkedReceipt(input.board);
  return joinSides(pairSide(page,canonical(page),strict?readEnet(input.schematic_enet):null),
    pairSide(board,canonical(board),strict?readEnet(input.pcb_enet):null));
}

// Positions in the sorted ENET graph avoid copying private names or expanding UID paths per pin.
function moduleSide(data:NonNullable<Joint['sch']>,selected:Set<string>,names:Set<string>){
  const positions=new Map<string,Map<string,number[]>>();
  data.components.forEach((c,i)=>{
    pinIndex(c,{unique_id:c.id,designator:c.props.Designator!});
    positions.set(c.id,new Map(c.pins.map((p,j)=>[p.number,[i,j]])));
  });
  return new Map(data.report.graph!.nets.flatMap(({name,pins},net_index)=>{
    if(!names.has(name))return [];
    const inside:number[][]=[],outside:number[][]=[];
    for(const p of pins)(selected.has(p.component_id)?inside:outside).push(positions.get(p.component_id)!.get(p.pin_id)!);
    return [[name,{pins,locations:{net_index,inside,outside}}] as const];
  }));
}

function moduleReport({result,page,board,sch,pcb}:Joint,labels:string[]){
  const requested=new Set(labels.map(s=>field(s)));
  if(!sch||!pcb||!result.board_link||requested.size!==labels.length||labels.some(s=>s.startsWith('-')))throw Error();
  const pageCheck=result.page_comparison,boardCheck=result.board_comparison;
  if(!pageCheck||!('logical' in pageCheck)||!pageCheck.logical||!boardCheck||!('items' in boardCheck)||!boardCheck.items)throw Error();
  const boardItems=boardCheck.items;
  const checkedUnits=new Map(pageCheck.logical.flatMap(c=>c.comparison?.units.map(u=>[u.index,u] as const)??[]));
  const selected=new Set<string>(),names=new Set<string>();
  const parts=result.matched.filter(m=>requested.has(board.items[m.board_index]!.component.designator));
  if(parts.length!==requested.size)throw Error();
  const components=parts.map(m=>{
    const {unique_id:uid}=board.items[m.board_index]!.component;
    selected.add(uid);
    const numbers=new Set(m.units.flatMap(u=>page.items[u.page_index]!.component.pins.map(p=>p.number)));
    for(const side of [sch,pcb]){
      const c=side.index.get(uid);
      if(!c||numbers.size!==c.pins.length)throw Error();
      for(const p of c.pins){
        if(!numbers.has(p.number))throw Error();
        if(p.net)names.add(p.net);
      }
    }
    const pads=boardItems[m.board_index]?.comparison;
    if(!pads||!('pad_indices' in pads))throw Error();
    const units=m.units.map(u=>{
      const check=checkedUnits.get(u.page_index);
      if(!check)throw Error();
      const observed=page.items[u.page_index]!.component.pins;
      const marked_with_named_pcb_net=u.pins.flatMap((p,i)=>observed[i]!.no_connected===true &&
        ['same-named','different-named','empty-schematic'].includes(p.enet_nets)?[i]:[]);
      return {...u,pin_indices:{...check.pin_indices,marked_with_named_pcb_net},schematic_bindings:check.bindings};
    });
    return {...m,units,pad_indices:pads.pad_indices,pcb_bindings:pads.bindings};
  });
  // Compare complete emitted sets, including neighbours absent from the other ENET or both receipts.
  const left=moduleSide(sch,selected,names),right=moduleSide(pcb,selected,names);
  const nets=Array.from(names,name=>{
    const a=left.get(name),b=right.get(name);
    const kind=!a||!b||!isDeepStrictEqual(a.pins,b.pins)?'conflict':
      a.locations.outside.length?'boundary':a.pins.length>1?'internal':'singleton';
    return {kind,schematic:a?.locations??null,pcb:b?.locations??null};
  });
  const units=components.flatMap(m=>m.units),pins=units.flatMap(u=>u.pins);
  const boundary=nets.filter(n=>n.kind==='boundary');
  const summary={components:parts.length,units:units.length,pins:pins.length,
    internal_nets:nets.filter(n=>n.kind==='internal').length,boundary_nets:boundary.length,
    boundary_pins:sum(boundary.map(n=>n.schematic!.inside.length)),
    external_endpoints:sum(boundary.map(n=>n.schematic!.outside.length)),
    singleton_nets:nets.filter(n=>n.kind==='singleton').length,conflict_nets:nets.filter(n=>n.kind==='conflict').length,
    empty_pins:pins.filter(p=>p.enet_nets==='empty-both').length,
    marked_with_named_schematic_net:sum(units.map(u=>u.pin_indices.marked_with_named_net.length)),
    marked_with_named_pcb_net:sum(units.map(u=>u.pin_indices.marked_with_named_pcb_net.length)),
    without_pad:pins.filter(p=>!p.pad_indices.length).length,multiple_pads:pins.filter(p=>p.pad_indices.length>1).length,
    extra_pads:sum(parts.map(m=>m.extra_pad_indices.length))};
  const {page_comparison,board_comparison,matched,page_only,board_only,membership,pcb_binding_observations,...scope}=result;
  return {...scope,kind:'page-board-module',scope:'emitted-only',extension_version:page.extension_version,
    schematic_enet_sha256:sch.report.source_sha256,pcb_enet_sha256:pcb.report.source_sha256,
    engineering_gate:'blocked',intentional_nc:'unknown',summary,components,nets};
}

function envelopeOf(input:unknown){
  if(!input||typeof input!=='object'||!isDeepStrictEqual(Object.keys(input).sort(),['enet','receipt']))throw Error();
  return input as {receipt:unknown;enet:unknown};
}

function receiptLines(text:string,expected:number,captureHash?:string){
  const rows=text.split(/\r?\n/u,expected+2);
  if(rows.length===expected+1 && rows[expected]==='')rows.pop();
  if(rows.length!==expected || rows.some((row,i)=>row.includes('\r')||
      Buffer.byteLength(row)>(i===0&&captureHash?maxCaptureBytes:1024*1024)))throw Error();
  const side=(line:string)=>{
    const {receipt,enet}=envelopeOf(parseStrictJson(line));
    const checked=checkedReceipt(receipt);
    return pairSide(checked,canonical(checked),readEnet(enet));
  };
  // One page observation feeds both the source locators and the module. No second page input.
  const captured=captureHash?checkSource(rows[0]!,captureHash,true,'--trace-pins'):null;
  const left=captured?pairSide(captured.page,canonical(captured.page),captured.graph):side(rows[0]!);
  return {pair:joinSides(left,side(rows[1]!)),reference:rows[2],source_trace:captured?.output};
}

// The manifest is independent of the two receipt lines. Preserve its BOM and line endings for hashing.
function checkManifest({page}:Joint,raw:string,sha256:string){
  if(!('board_link' in page)||!page.board_link)throw Error();
  const bytes=Buffer.from(raw);
  if(bytes.length>1024*1024||createHash('sha256').update(bytes).digest('hex')!==sha256)throw Error();
  const {boards,profile,expected,exclusions}=parseFolderManifest(bytes,true);
  if(!Object.hasOwn(profile,'blockSymbols'))throw Error();
  const link=page.board_link;
  const sch=expected.find(d=>d.doc_type==='SCH'&&d.uuid===link.schematic_id);
  if(!sch?.board||link.board_id!==null&&link.board_id!==sch.board)throw Error();
  const board=boards[sch.board] as Record<string,unknown>;
  const local=expected.filter(d=>d.board===sch.board);
  const pcbs=local.filter(d=>d.doc_type==='PCB');
  if(board.title!==link.board_name||local.filter(d=>d.doc_type==='SCH').length!==1||
     pcbs.length!==1||pcbs[0]!.uuid!==link.pcb_id)throw Error();
  const pages=expected.filter(d=>d.doc_type==='SCH_PAGE');
  const ids=pages.filter(d=>d.parent===sch.uuid).map(d=>d.uuid).sort();
  if(!isDeepStrictEqual(ids,link.page_ids))throw Error();
  return {sha256,state:'matching-declarations',board_pages:ids.length,other_pages:pages.length-ids.length,
    simulations:exclusions.filter(d=>d.doc_type==='SIMULATION').length,
    unassigned_pcbs:exclusions.filter(d=>d.doc_type==='PCB').length,
    board_id_observed:link.board_id!==null,source_files_checked:false,producer_authenticated:false};
}

// Names can change independently of the library/object pair. Preserve nested PCB identity paths.
type Binding=Joint['page']['items'][number]['bindings']['device'];
function referenceItem<T>(item:{component:T;bindings:Record<string,Binding>},bound:boolean){
  if(!bound)return item.component;
  const bindings=Object.fromEntries(Object.entries(item.bindings).map(([key,value])=>{
    if(!value)throw Error();
    const {name,...identity}=value;
    return [key,identity];
  }));
  return {...item.component,bindings};
}

// Compare the two observations separately from checking each against its own reference.
function bindingEvidence({page,board}:Joint,report:ReturnType<typeof moduleReport>){
  const project=page.context.project_id;
  const compare=(a:Binding,b:Binding)=>{
    if(!a||!b)throw Error();
    const result={same_library:a.library_uuid===b.library_uuid,same_object_uuid:a.uuid===b.uuid,
      schematic_library_equals_project:a.library_uuid===project,pcb_library_equals_project:b.library_uuid===project};
    if (a.uuid_path!==undefined || b.uuid_path!==undefined) {
      return {...result,schematic_uuid_path:a.uuid_path??null,pcb_uuid_path:b.uuid_path??null};
    }
    return result;
  };
  return {bindings_checked:true,library_authority:'unknown',unit_bindings:report.components.flatMap(({board_index,units})=>{
    const pcb=board.items[board_index]!.bindings;
    return units.map(({page_index})=>{
      const sch=page.items[page_index]!.bindings;
      return {page_index,board_index,device:compare(sch.device,pcb.device),footprint:compare(sch.footprint,pcb.footprint)};
    });
  })};
}

// Only the line digest is supplied out of band. It does not authenticate the reference producer.
function checkReference(pair:Joint,report:ReturnType<typeof moduleReport>,line:string,sha256:string,bound:boolean){
  const {page,board}=pair;
  if(createHash('sha256').update(line).digest('hex')!==sha256)throw Error();
  const raw=parseStrictJson(line);
  function sorted<T extends {primitive_id:string}>(items:T[]){
    return items.sort((a,b)=>a.primitive_id<b.primitive_id?-1:a.primitive_id>b.primitive_id?1:0);
  }
  const expected={schema_version:bound?2:1,kind:'module-reference',engineering_verified:false,
    project_id:page.context.project_id,page_id:page.context.page_id,pcb_id:board.context.pcb_id,
    schematic_enet_sha256:report.schematic_enet_sha256,pcb_enet_sha256:report.pcb_enet_sha256,
    units:sorted(report.components.flatMap(c=>c.units.map(u=>referenceItem(page.items[u.page_index]!,bound)))),
    boards:sorted(report.components.map(c=>referenceItem(board.items[c.board_index]!,bound)))};
  if(!raw||typeof raw!=='object')throw Error();
  const ref=raw as typeof expected;
  sorted(ref.units).forEach(u=>sorted(u.pins));
  sorted(ref.boards).forEach(b=>sorted(b.pads));
  if(!isDeepStrictEqual(ref,expected))throw Error();
  return {...report,reference:{sha256,state:'matching-observations',producer_authenticated:false,
    ...(bound?bindingEvidence(pair,report):{})}};
}

type PinAttribute={line:number;value:string};
type SymbolPart={line:number;pins:Map<string,{line:number;name?:PinAttribute;number?:PinAttribute}>};

// Only called after sourceReport checks framing, duplicate JSON keys, limits and document identities.
function symbolParts(rows:string[],start:number,allowCompleteTail=false){
  const parts=new Map<string,SymbolPart>(),ids=new Set<string>();
  const attrs:{parent:string;part:string;key:'name'|'number';value:string;line:number}[]=[];
  const records=new Set(['META','PART','PIN','ATTR','CANVAS','ELE_PLACEHOLDER','POLY','RECT',
    'CIRCLE','ELLIPSE','TEXT','TABLE','OBJ','LINE','ARC']);
  for(let i=start;i<rows.length;i++){
    const row=rows[i]!, split=row.indexOf('||'),line=i+1;
    const {type,id}=JSON.parse(row.slice(0,split));
    if(type==='DOCHEAD')break;
    const key=field(id);
    if(!records.has(type)||ids.has(key))throw Error();
    ids.add(key);
    if(type==='PART')parts.set(key,{line,pins:new Map()});
    if(type!=='PIN'&&type!=='ATTR')continue;
    const b=JSON.parse(allowCompleteTail&&i===rows.length-1&&!row.endsWith('|')?
      row.slice(split+2):row.slice(split+2,-1));
    if(type==='PIN'){
      const part=parts.get(field(b.partId));
      if(!part||'attrs' in b)throw Error();
      part.pins.set(treeId(key),{line});
    }else if(b.key==='Pin Number'||b.key==='Pin Name'){
      attrs.push({part:field(b.partId),parent:treeId(b.parentId),key:b.key==='Pin Name'?'name':'number',
        value:field(b.value,true),line});
    }
  }
  for(const {part,parent,key,line,value} of attrs){
    const pin=parts.get(part)?.pins.get(parent);
    if(!pin||pin[key])throw Error();
    pin[key]={line,value};
  }
  return parts;
}

function tracePins(text:string,items:Extract<Receipt,{state:'page-candidate'}>['items'],
    locators:NonNullable<ReturnType<typeof sourceReport>['locators']>){
  const rows=text.split(/\r?\n/u),cache=new Map<number,ReturnType<typeof symbolParts>>();
  // Joining two IDs with '-' does not guarantee a unique observed primitive.
  const ids=new Set(items.map(item=>item.component.primitive_id));
  const compareField=(a:PinAttribute|undefined,value:string)=>
    !a?.value.trim()||!value.trim()?'unknown':a.value===value?'match':'mismatch';
  return locators.map(({unit_index,symbol})=>{
    const c=items[unit_index-1]!.component;
    // A present but unresolvable direct value must not fall back to the device declaration.
    const direct=symbol.state!=='absent';
    const start=symbol.direct_conflict?null:direct?symbol.document_line:symbol.declared_document_line;
    if(start&&!cache.has(start))cache.set(start,symbolParts(rows,start));
    const part=start?cache.get(start)!.get(c.subpart_name!):undefined;
    const source=symbol.direct_conflict?'conflict':!part?'unresolved':direct?'direct':'declared';
    const prefix=c.primitive_id+'-';
    let matched=0;
    const pins=c.pins.map((p,i)=>{
      if(ids.has(p.primitive_id))throw Error();
      ids.add(p.primitive_id);
      const pin=p.primitive_id.startsWith(prefix)?part?.pins.get(p.primitive_id.slice(prefix.length)):undefined;
      if(pin)matched++;
      return {pin_index:i+1,pin_line:pin?.line??null,number_line:pin?.number?.line??null,
        name_line:pin?.name?.line??null,number:compareField(pin?.number,p.number),name:compareField(pin?.name,p.name)};
    });
    return {unit_index,source,part_line:part?.line??null,extra_pins:part?part.pins.size-matched:null,pins};
  });
}

function readCapture(text:string,expected:string){
  const line=text.replace(/\r?\n$/u,'');
  if(/[\r\n]/u.test(line)||Buffer.byteLength(line)>maxCaptureBytes)throw Error();
  const data=parseStrictJson(line) as Record<string,unknown>;
  const withReadback=data?.schema_version===2;
  if(!data||!isDeepStrictEqual(Object.keys(data).sort(),
    ['attribute_binding_sha256','attributes','enet','kind','receipt','schema_version','source',...(withReadback?['source_readback']:[])])||
    data.kind!=='page-attribute-capture'||(!withReadback&&data.schema_version!==1)||data.attribute_binding_sha256!==expected||
    typeof data.source!=='string'||!Array.isArray(data.attributes))throw Error();
  const page=checkedReceipt(data.receipt);
  if(!supportsCapture(page.extension_version)||(withReadback&&!supportsSourceReadback(page.extension_version)))throw Error();
  return {page,enet:data.enet,raw:data.source,rows:data.attributes,claimedReadback:data.source_readback};
}

function readSourceLines(text:string,attributes:boolean){
  const split=text.indexOf('\n'), line=text.slice(0,split).replace(/\r$/u,'');
  if(split<1||line.includes('\r')||Buffer.byteLength(line)>1024*1024)throw Error();
  const {receipt,enet}=envelopeOf(parseStrictJson(line));
  const page=checkedReceipt(receipt);
  if(!attributes)return {page,enet,raw:text.slice(split+1),rows:undefined,claimedReadback:undefined};
  const end=text.indexOf('\n',split+1);
  if(end<0)throw Error();
  const data=text.slice(split+1,end).replace(/\r$/u,'');
  if(data.includes('\r')||Buffer.byteLength(data)>maxSourceBytes)throw Error();
  return {page,enet,raw:text.slice(end+1),rows:parseStrictJson(data),claimedReadback:undefined};
}

function checkSource(text:string,expected:string,capture:boolean,mode?:string,expectedBinding?:string){
  const attributes=!capture&&mode==='--attributes';
  const pins=mode==='--trace-pins', trace=pins||mode==='--trace';
  const {page,enet,raw,rows,claimedReadback}=capture?readCapture(text,expected):readSourceLines(text,attributes);
  const digest=createHash('sha256').update(raw).digest('hex');
  if((!capture&&digest!==expected)||page.state!=='page-candidate')throw Error();
  const readback=claimedReadback===undefined?undefined:sourceReadback(claimedReadback,raw,page.context.page_id,digest);
  let sample:ReturnType<typeof attributeSample>|undefined;
  let binding:string|undefined;
  if(capture||attributes){
    sample=attributeSample(rows);
    if(!Array.isArray(rows)||rows.some(row=>Object.keys(row).length!==4))throw Error();
    binding=createHash('sha256').update(attributeBinding(page,digest,sample,readback)).digest('hex');
    if(binding!==(capture?expected:expectedBinding)||typeof enet!=='string')throw Error();
    // A compact reserialization must still fit the actual escaped dialog.
    if(capture)captureJson(page,enet,raw,sample,binding,readback);
  }
  const graph=readEnet(enet);
  const report={...sourceReport(page,graph,raw,digest,trace,sample),...(readback?{source_readback:readback}:{}),
    attribute_binding_sha256:binding};
  const output=trace?{...report,canonical_receipt_sha256:canonical(page),
    ...(pins?{kind:'page-source-pin-trace',pin_trace:tracePins(raw,page.items,report.locators!)}:{})}:report;
  return {page,graph,output};
}

async function readText(input:AsyncIterable<Buffer>,limit:number,expected?:string){
  const chunks:Buffer[]=[];
  let size=0;
  for await(const chunk of input){
    size+=chunk.length;
    if(size>limit)throw Error();
    chunks.push(chunk);
  }
  const bytes=Buffer.concat(chunks,size);
  if(expected!==undefined&&sha256(bytes)!==expected)throw Error();
  return new TextDecoder('utf-8',{fatal:true}).decode(bytes);
}

async function readInput(path:string|undefined,limit:number,expected?:string){
  if(path===undefined)return readText(process.stdin,limit,expected);
  if(!(await stat(path)).isFile())throw Error();
  const file=await open(path,constants.O_RDONLY|constants.O_NONBLOCK);
  try {
    const info=await file.stat();
    if(!info.isFile()||info.size>limit)throw Error();
    return await readText(file.createReadStream({autoClose:false}),limit,expected);
  } finally {
    await file.close();
  }
}

function checkTemplateInstanceIds(receipt:Joint['page']|Joint['board']){
  const ids=new Set<string>();
  for(const {component} of receipt.items){
    const terminals='pins' in component?component.pins:component.pads;
    for(const {primitive_id:id} of [component,...terminals]){
      if(ids.has(id))throw Error();
      ids.add(id);
    }
  }
}

function matchProjectTemplates(data:unknown,pair:Joint,capture:ReturnType<typeof checkSource>,labels:string[]){
  const {page,board,sch}=pair;
  if(!sch||sch.report.source_sha256!==capture.graph.report.source_sha256)throw Error();
  const {extension_version:archivedVersion,...archived}=page;
  const {extension_version:captureVersion,...observed}=capture.page;
  if(!isDeepStrictEqual(archived,observed))throw Error();
  checkTemplateInstanceIds(page);
  checkTemplateInstanceIds(board);
  const report=moduleReport(pair,labels);
  const sources=projectTemplateSources(data,capture.page,board,labels);
  const symbols=new Map<string,ReturnType<typeof symbolParts>>();
  const components=report.components.map(c=>{
    const instance=board.items[c.board_index]!.component;
    const templates=sources.schematic.get(instance.designator)!;
    const footprint=sources.board.get(instance.designator)!;
    const symbol=templates.symbol;
    if(!symbols.has(symbol.sha256))symbols.set(symbol.sha256,symbolParts(symbol.lines,symbol.bodyHeaderLine,true));
    const parts=symbols.get(symbol.sha256)!;
    const units=c.units.map(({page_index})=>{
      const unit=page.items[page_index]!.component, prefix=unit.primitive_id+'-';
      const part=parts.get(unit.subpart_name!);
      const source=capture.output.locators?.[page_index];
      if(!part||part.pins.size!==unit.pins.length||source?.unit_index!==page_index+1)throw Error();
      const pins=unit.pins.map(p=>{
        const pin=p.primitive_id.startsWith(prefix)?part.pins.get(p.primitive_id.slice(prefix.length)):undefined;
        if(!pin?.number||!pin.name||pin.number.value!==p.number||pin.name.value!==p.name)throw Error();
        return {line:pin.line,number_line:pin.number.line,name_line:pin.name.line};
      });
      return {page_index,source,part_line:part.line,pins};
    });
    if(footprint.pads.size!==instance.pads.length)throw Error();
    const pads=instance.pads.map(p=>{
      const prefix=instance.primitive_id;
      const match=p.primitive_id.startsWith(prefix)?footprint.pads.get(p.primitive_id.slice(prefix.length)):undefined;
      if(!match||match.number!==p.number)throw Error();
      return {line:match.line};
    });
    const schNumbers=new Set(Array.from(templates.footprint.pads.values(),p=>p.number));
    const boardNumbers=new Set(instance.pads.map(p=>p.number));
    const ref=(template:typeof symbol)=>({uuid:template.id,sha256:template.sha256});
    return {board_index:c.board_index,symbol:ref(symbol),schematic_footprint:ref(templates.footprint),
      pcb_footprint:ref(footprint),distinct_footprint_numbers_equal:isDeepStrictEqual(schNumbers,boardNumbers),units,pads};
  });
  const summary={matched_pins:sum(components.flatMap(c=>c.units.map(u=>u.pins.length))),
    matched_pads:sum(components.map(c=>c.pads.length))};
  return {...report,kind:'page-board-template-trace',capture_extension_version:captureVersion,
    paired_extension_version:archivedVersion,source_sha256:capture.output.source_sha256,
    templates:{scope:'project-library-observations',revision_authority:'unknown',summary,components}};
}

async function checkProjectTemplates(args:string[],inputPath:string|undefined){
  const [binding,pairPath,pairSha,templatePath,templateSha,...labels]=args;
  if(!isDigest(binding)||!isDigest(pairSha)||!isDigest(templateSha)||!pairPath||!templatePath||
    labels.length<2||labels.length>256)throw Error();
  const [captureText,pairText,templateText]=await Promise.all([
    readInput(inputPath,maxCaptureBytes+2),
    readInput(pairPath,2*1024*1024+7,pairSha),
    readInput(templatePath,maxCaptureBytes,templateSha),
  ]);
  const {pair}=receiptLines(pairText,2);
  if(pair.rejected)throw Error();
  const capture=checkSource(captureText,binding!,true,'--trace');
  return {...matchProjectTemplates(parseStrictJson(templateText),pair,capture,labels),
    pair_sha256:pairSha,templates_sha256:templateSha,attribute_binding_sha256:binding};
}

async function main(){
  const argv=process.argv.slice();
  let inputPath:string|undefined;
  if(argv[2]==='--input-file'){
    [,inputPath]=argv.splice(2,2);
    if(!inputPath||inputPath.startsWith('--'))throw Error();
  }
  if(argv[2]==='--require-project-templates'){
    console.log(JSON.stringify(await checkProjectTemplates(argv.slice(3),inputPath)));
    return;
  }
  const capture=argv[2]==='--require-attribute-capture';
  const source=capture||argv[2]==='--require-page-source';
  const attributes=source&&!capture&&argv[4]==='--attributes';
  const pinsRequested=source&&argv[4]==='--trace-pins';
  const trace=pinsRequested||source&&argv[4]==='--trace';
  const lines=argv[2]==='--require-page-board-lines';
  const summaryOnly=lines && argv[3]==='--summary';
  const capturedModule=lines&&argv[3]==='--attribute-capture';
  const manifestIndex=capturedModule?5:3;
  const manifest=lines && argv[manifestIndex]==='--manifest';
  const refIndex=manifest?manifestIndex+2:3;
  const bound=lines&&argv[refIndex]==='--binding-reference';
  const reference=bound||lines&&argv[refIndex]==='--module-reference';
  if(capturedModule&&(!manifest||!reference))throw Error();
  const hashes=[...(source?[3]:[]),...(capturedModule?[4]:[]),...(manifest?[manifestIndex+1]:[]),...(reference?[refIndex+1]:[])];
  if(hashes.some(i=>!isDigest(argv[i])))throw Error();
  const lineCount=reference?3:2;
  const moduleOnly=reference || (lines && argv[3]==='--module');
  const labels=argv.slice(reference?refIndex+2:4);
  const both=lines||argv[2]==='--require-page-board-enets';
  const joint=both || argv[2]==='--compare-page-board';
  const strict=argv[2]==='--require-pcb-enet';
  const schematic=argv[2]==='--require-sch-enet';
  const paired=strict || schematic || argv[2]==='--compare-enet';
  if(moduleOnly?(labels.length<2||labels.length>256):argv.length!==(attributes?6:trace||manifest?5:summaryOnly||source?4:(paired||joint)?3:2)) throw Error();
  const limit=capture?maxCaptureBytes+2:source?maxSourceBytes+1024*1024+5+(attributes?maxSourceBytes+2:0):
    lines?(capturedModule?maxCaptureBytes:1024*1024)+(lineCount-1+Number(manifest))*1024*1024+3+2*lineCount:
    (joint?(both?20:2):paired?10:1)*1024*1024;
  const text=await readInput(inputPath,limit);
  if(source){
    console.log(JSON.stringify(checkSource(text,argv[3]!,capture,argv[4],argv[5]).output));
    return;
  }
  let end=text.length;
  if(manifest){
    end=0;
    for(let i=0;i<lineCount;i++){
      end=text.indexOf('\n',end)+1;
      if(!end)throw Error();
    }
  }
  if(joint){
    const rows=lines?receiptLines(text.slice(0,end),lineCount,capturedModule?argv[4]:undefined):null;
    const pair=rows?rows.pair:comparePageBoard(parseStrictJson(text) as Record<string,unknown>,both);
    if(pair.rejected){
      process.exitCode=1;
      console.error(JSON.stringify(pair.rejected));
      return;
    }
    const evidence=manifest?{manifest:checkManifest(pair,text.slice(end),argv[manifestIndex+1]!)}:{};
    if(moduleOnly){
      const report=moduleReport(pair,labels);
      const result=reference?checkReference(pair,report,rows!.reference!,argv[refIndex+1]!,bound):report;
      console.log(JSON.stringify({...result,...evidence,source_trace:rows!.source_trace}));
    }else console.log(JSON.stringify(summaryOnly||manifest?{...summarize(pair.result),...evidence}:pair.result));
    return;
  }
  const input=parseStrictJson(text);
  const envelope=paired?envelopeOf(input):null;
  const receipt=checkedReceipt(envelope?envelope.receipt:input);
  if((schematic && receipt.state!=='page-candidate') || (strict && !('pcb_netlist' in receipt && receipt.pcb_netlist))) throw Error();
  const parts='items' in receipt?receipt.items.map(x=>x.component):[receipt.component];
  const pads=parts.flatMap(c=>'pads' in c?c.pads:[]);
  const pins=parts.flatMap(c=>'pins' in c?c.pins:[]);
  const summary=pads.length ? {pad_instances:pads.length,
    ...(receipt.state==='board-candidate'?{component_count:parts.length}:{}),
    nets:{named:pads.filter(p=>p.net!==null && p.net!=='').length,
      empty:pads.filter(p=>p.net==='').length,unreported:pads.filter(p=>p.net===null).length},
    physical_mapping:'not-run'} : {pin_instances:pins.length,
    no_connected:{marked:pins.filter(p=>p.no_connected===true).length,
      unmarked:pins.filter(p=>p.no_connected===false).length,unknown:pins.filter(p=>p.no_connected===null).length}};
  const distinct_numbers=parts.reduce((n,c)=>n+new Set(('pads' in c?c.pads:c.pins).map(p=>p.number)).size,0);
  const comparison=envelope?compare(receipt,readEnet(envelope.enet)):null;
  console.log(JSON.stringify({schema_version:1,state:'candidate-checked',host_authenticated:false,
    canonical_sha256:canonical(receipt),
    ...summary,...pcbObservations(receipt),distinct_numbers,
    ...(receipt.state==='pads-candidate'&&receipt.model_3d!==undefined ? {
      model_3d_observation:receipt.model_3d===null?'unreported':'reported'}:{}),
    ...(receipt.state==='page-candidate'?{scope:receipt.scope,unit_count:parts.length,
      logical_component_count:new Set(parts.map(c=>c.unique_id)).size,unit_coverage:receipt.unit_coverage,
      design_wide_coverage:receipt.design_wide_coverage,physical_mapping:receipt.physical_mapping}:{}),
    comparison,revision_authority:'unknown',engineering_verified:false}));
}
main().catch(()=>{console.error('{"state":"rejected","engineering_verified":false}');process.exitCode=1;});
