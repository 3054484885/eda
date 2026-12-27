/** Offline validation only. A pasted payload has no trusted host identity. */
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {parseStrictJson} from './strict-json.js';
import {projectReceipt,id,padsCandidate,field,supportsNestedDevice} from './browser-pins.js';
import {parseEnetV2Document,type EnetV2Component} from './enet-v2.js';

type Receipt=ReturnType<typeof projectReceipt>;
function readEnet(enet:unknown) {
  if(typeof enet!=='string') throw Error();
  const {report,document}=parseEnetV2Document(enet);
  if(!document || !report.graph) throw Error();
  const components=report.graph.components;
  const index=new Map(components.map(c=>[c.id,c]));
  return {report,document,components,index,bytes:Buffer.byteLength(enet,'utf8')};
}
function compare(receipt:Receipt,{report,document,components,index,bytes}:ReturnType<typeof readEnet>){
  if(!('items' in receipt)){
    const source=index.get(receipt.component.unique_id);
    if(!source) throw Error();
    return compareOne(receipt,source,report.source_sha256);
  }
  const stamp=receipt.state==='page-candidate'?receipt.schematic_netlist:'pcb_netlist' in receipt ? receipt.pcb_netlist : null;
  if(stamp && (stamp.sha256!==report.source_sha256 || stamp.bytes!==bytes ||
    document.projectId!==receipt.context.project_id || !components.length)) throw Error();
  const labels=new Set<string>();
  for(const c of components){
    const label=field(c.props.Designator);
    if(labels.has(label)||c.props['Unique ID']!==field(c.id)) throw Error();
    labels.add(label);
  }
  if(receipt.state==='page-candidate'){
    const groups=pageGroups(receipt);
    let missing=0;
    const logical=Array.from(groups,([uid,indices])=>{
      const source=index.get(uid);
      const first=receipt.items[indices[0]!]!.component;
      if(!source){
        if(labels.has(first.designator))throw Error();
        missing++;
        return {indices,comparison:null};
      }
      const byNumber=pinIndex(source,first);
      const numbers=new Set<string>();
      const units=indices.map(i=>{
        const {component,bindings}=receipt.items[i]!;
        for(const p of component.pins)numbers.add(p.number);
        return {index:i,...comparePins(component.pins,byNumber),bindings:{
          device:relation(bindings.device,source.props.Device),symbol:relation(bindings.symbol,source.props.Symbol),
          footprint:relation(bindings.footprint,source.props.Footprint)}};
      });
      return {indices,comparison:{units,enet_numbers:byNumber.size,
        enet_numbers_missing_on_page:source.pins.filter(p=>!numbers.has(p.number)).length}};
    });
    return {scope:receipt.scope,source_sha256:report.source_sha256,schematic_netlist_match:true,logical,
      missing_in_enet:missing,enet_not_observed_on_page:components.length-groups.size+missing,
      common_revision:'unknown',same_project:'unknown',physical_mapping:'not-run'};
  }
  let missing=0;
  const items=receipt.items.map(({component,bindings},i)=>{
    const source=index.get(component.unique_id);
    if(!source){
      if(labels.has(component.designator)) throw Error();
      missing++;
      return {index:i,comparison:null};
    }
    return {index:i,comparison:compareOne(padsCandidate(receipt.context,component,bindings),source,report.source_sha256)};
  });
  return {scope:'board-uid-designator-candidate',source_sha256:report.source_sha256,items,
    pcb_netlist_match:stamp?true:null,missing_in_enet:missing,missing_in_board:components.length-items.length+missing,
    common_revision:'unknown',same_project:'unknown',physical_mapping:'not-run'};
}
function pinIndex(source:EnetV2Component,part:{unique_id:string;designator:string}) {
  if(source.props['Unique ID']!==part.unique_id ||
    source.props.Designator!==part.designator || !source.pins.length ||
    source.pins.some(p=>(p.props && Object.hasOwn(p.props,'Pin Name') && p.props['Pin Name']!==p.name) ||
      !p.number.trim() || (p.net!=='' && !p.net.trim()) ||
      /\p{Cc}/u.test(p.net) || /\p{Cc}/u.test(p.number))) throw Error();
  return new Map(source.pins.map(p=>[p.number,p]));
}
// ENET properties don't establish the library namespace or effective revision.
const relation=(ref:{uuid:string}|null, raw:unknown)=>
  !ref || !id(raw) ? 'unknown' : ref.uuid===raw ? 'equal-uuid' : 'different-uuid';
function comparePins(pins:{number:string;name:string;no_connected:boolean|null}[],byNumber:ReturnType<typeof pinIndex>){
  const pin_indices={missing:[] as number[],different_names:[] as number[],marked_with_named_net:[] as number[]};
  pins.forEach((p,i)=>{
    const peer=byNumber.get(p.number);
    if(!peer){pin_indices.missing.push(i);return;}
    if(peer.name!==p.name)pin_indices.different_names.push(i);
    if(p.no_connected===true && peer.net!=='')pin_indices.marked_with_named_net.push(i);
  });
  return {pin_indices,matching_names:pins.length-pin_indices.missing.length-pin_indices.different_names.length,
    different_names:pin_indices.different_names.length,marked_with_named_net:pin_indices.marked_with_named_net.length};
}
function compareOne(receipt:Exclude<Receipt,{items:unknown}>,source:EnetV2Component,source_sha256:string) {
  const part=receipt.component;
  const byNumber=pinIndex(source,part);
  const rows='pads' in part ? part.pads : part.pins;
  const numbers=new Set(rows.map(p=>p.number));
  const base={
    scope:'uid-designator-candidate',source_sha256,
    enet_numbers:byNumber.size,instances_missing_in_enet:rows.filter(p=>!byNumber.has(p.number)).length,
    enet_numbers_missing_in_selection:source.pins.filter(p=>!numbers.has(p.number)).length,
    common_revision:'unknown',same_project:'unknown',physical_mapping:'not-run'};
  if(receipt.state==='pads-candidate'){
    const indices={same_named:[] as number[],different_named:[] as number[],missing:[] as number[],
      unreported:[] as number[],empty_pad:[] as number[],empty_enet:[] as number[],both_empty:[] as number[]};
    receipt.component.pads.forEach((p,i)=>{
      const peer=byNumber.get(p.number);
      const key=!peer?'missing':p.net===null?'unreported':p.net===''?(peer.net===''?'both_empty':'empty_pad'):
        peer.net===''?'empty_enet':p.net===peer.net?'same_named':'different_named';
      indices[key].push(i);
    });
    return {...base,bindings:{device:relation(receipt.bindings.device,source.props.Device),
      footprint:relation(receipt.bindings.footprint,source.props.Footprint)},pad_indices:indices};
  }
  const {matching_names,different_names,marked_with_named_net}=comparePins(receipt.component.pins,byNumber);
  const refs='bindings' in receipt ? receipt.bindings : undefined;
  return {...base,...(refs ? {bindings:{device:relation(refs.device,source.props.Device),
    symbol:relation(refs.symbol,source.props.Symbol),footprint:relation(refs.footprint,source.props.Footprint)}} : {}),
    matching_names,different_names,marked_with_named_net};
}
type Page=Extract<Receipt,{state:'page-candidate'}>;
function pageGroups(page:Page){
  const groups=new Map<string,number[]>();
  page.items.forEach(({component:c},i)=>{
    const indices=groups.get(c.unique_id)??[];
    indices.push(i);
    groups.set(c.unique_id,indices);
  });
  return groups;
}

function checkedReceipt(raw:unknown){
  const receipt=projectReceipt(raw);
  if(!isDeepStrictEqual(raw,receipt)) throw Error();
  return receipt;
}
const canonical=(receipt:Receipt)=>createHash('sha256').update(JSON.stringify(receipt)).digest('hex');

function pcbObservations(receipt:Receipt){
  if(!supportsNestedDevice(receipt.extension_version) || (receipt.state!=='board-candidate' && receipt.state!=='pads-candidate'))return {};
  const rows=receipt.state==='board-candidate'?receipt.items:[receipt];
  const counts={nested_device_uuid:0,device_library_equals_project:0,footprint_library_equals_project:0,
    device_unreported:0,footprint_unreported:0,library_authority:'unknown'};
  for(const {bindings:{device,footprint}} of rows){
    if(!device)counts.device_unreported++;
    if(!footprint)counts.footprint_unreported++;
    if(device?.uuid_path==='uuid.uuid')counts.nested_device_uuid++;
    if(device?.library_uuid===receipt.context.project_id)counts.device_library_equals_project++;
    if(footprint?.library_uuid===receipt.context.project_id)counts.footprint_library_equals_project++;
  }
  return {pcb_binding_observations:counts};
}

type Ref=Page['items'][number]['bindings']['device'];
const references=(a:Ref,b:Ref)=>!a||!b?'unknown':a.library_uuid!==b.library_uuid?'different-library':
  a.uuid!==b.uuid?'different-uuid':'equal';

// Compare named endpoint sets only inside the exact UID + designator intersection.
// Equal membership requires the overlap to exhaust both sets. Count one-sided
// numbers in set sizes too, so a missing neighbour cannot look like a rename.
function membership(sch:ReturnType<typeof readEnet>,pcb:ReturnType<typeof readEnet>){
  const sizes=[new Map<string,number>(),new Map<string,number>()] as const;
  const overlaps=new Map<string,Map<string,number>>();
  let components=0,schematic_only=0,pcb_only=0,empty_schematic=0,empty_pcb=0,empty_both=0;
  const count=(m:Map<string,number>,net:string)=>{m.set(net,(m.get(net)??0)+1);};
  for(const c of sch.components){
    const peer=pcb.index.get(c.id);
    if(!peer||peer.props.Designator!==c.props.Designator)continue;
    const left=pinIndex(c,{unique_id:c.id,designator:c.props.Designator!});
    const right=pinIndex(peer,{unique_id:c.id,designator:c.props.Designator!});
    components++;
    for(const number of new Set([...left.keys(),...right.keys()])){
      const a=left.get(number)?.net,b=right.get(number)?.net;
      if(a)count(sizes[0],a);
      if(b)count(sizes[1],b);
      if(a===undefined){pcb_only++;continue;}
      if(b===undefined){schematic_only++;continue;}
      if(!a&&!b){empty_both++;continue;}
      if(!a){empty_schematic++;continue;}
      if(!b){empty_pcb++;continue;}
      const row=overlaps.get(a)??new Map<string,number>();
      count(row,b);
      overlaps.set(a,row);
    }
  }
  const named={same_name_same_set:0,same_name_changed_set:0,different_name_same_set:0,different_name_changed_set:0};
  for(const [a,row] of overlaps)for(const [b,n] of row){
    const equal=n===sizes[0].get(a)&&n===sizes[1].get(b);
    if(a===b)named[equal?'same_name_same_set':'same_name_changed_set']+=n;
    else named[equal?'different_name_same_set':'different_name_changed_set']+=n;
  }
  return {scope:'enet-common-uid-designator-only',components,schematic_only,pcb_only,empty_schematic,empty_pcb,empty_both,named};
}

function comparePageBoard(input:Record<string,unknown>,strict:boolean){
  const keys=strict?['board','page','pcb_enet','schematic_enet']:['board','page'];
  if(!isDeepStrictEqual(Object.keys(input).sort(),keys))throw Error();
  const page=checkedReceipt(input.page),board=checkedReceipt(input.board);
  if(page.state!=='page-candidate'||board.state!=='board-candidate'||page.extension_version!==board.extension_version||
    !('pcb_netlist' in board && board.pcb_netlist)||page.context.project_id!==board.context.project_id)throw Error();
  const linked='board_link' in page;
  if(linked && (!page.board_link || !('board_link' in board) || !isDeepStrictEqual(page.board_link,board.board_link)))
    throw Error();
  const timesKnown=page.project_modified_at!==null && board.project_modified_at!==null;
  if(timesKnown && page.project_modified_at!==board.project_modified_at)throw Error();

  const sch=strict?readEnet(input.schematic_enet):null;
  const pcb=strict?readEnet(input.pcb_enet):null;
  const page_comparison=sch && compare(page,sch);
  const board_comparison=pcb && compare(board,pcb);

  // Keep only positions in rejection diagnostics. ENET arrays are sorted by component key.
  type Location={list:'page'|'board'|'schematic_enet'|'pcb_enet';index:number};
  const names=new Map<string,{label:string;at:Location}>(),uids=new Map<string,{uid:string;at:Location}>();
  const conflicts:{field:string;first:Location;other:Location}[]=[];
  function register(uid:string,label:string,at:Location){
    const priorName=names.get(uid),priorUid=uids.get(label);
    if(!priorName)names.set(uid,{label,at});
    else if(priorName.label!==label)conflicts.push({field:'designator',first:priorName.at,other:at});
    if(!priorUid)uids.set(label,{uid,at});
    else if(priorUid.uid!==uid)conflicts.push({field:'unique_id',first:priorUid.at,other:at});
  }
  for(const list of ['page','board'] as const){
    const rows=list==='page'?page.items:board.items;
    rows.forEach(({component:c},index)=>register(c.unique_id,c.designator,{list,index}));
  }
  for(const list of ['schematic_enet','pcb_enet'] as const){
    const data=list==='schematic_enet'?sch:pcb;
    data?.components.forEach((c,index)=>register(c.id,field(c.props.Designator),{list,index}));
  }
  const projected=sch&&pcb?membership(sch,pcb):null;
  if(conflicts.length){
    process.exitCode=1;
    console.error(JSON.stringify({state:'rejected',reason:'identity-conflict',engineering_verified:false,
      membership:projected,conflict_observations:conflicts.length,positions:conflicts.slice(0,16)}));
    return;
  }

  const groups=pageGroups(page);
  const boards=new Map(board.items.map(({component:c},i)=>[c.unique_id,i]));
  const page_only:number[][]=[],board_only:number[]=[];
  board.items.forEach(({component:c},i)=>{if(!groups.has(c.unique_id))board_only.push(i);});
  const matched=[];
  for(const [uid,indices] of groups){
    const board_index=boards.get(uid);
    if(board_index===undefined){page_only.push(indices);continue;}
    const {bindings,component:{pads}}=board.items[board_index]!;
    const byNumber=new Map<string,number[]>();
    pads.forEach((pad,i)=>{
      const slots=byNumber.get(pad.number)??[];
      slots.push(i);
      byNumber.set(pad.number,slots);
    });
    const pinNets=sch?.index.get(uid)?.pins,pcbNets=pcb?.index.get(uid)?.pins;
    const nets=(rows:typeof pinNets)=>new Map(rows?.map(p=>[p.number,p.net]));
    const schematic=nets(pinNets),layout=nets(pcbNets);
    const units=indices.map(page_index=>{
      const item=page.items[page_index]!;
      const pins=item.component.pins.map(p=>{
        const pad_indices=byNumber.get(p.number)??[];
        byNumber.delete(p.number); // Page validation requires unique numbers across units.
        const a=schematic.get(p.number),b=layout.get(p.number);
        const named=pad_indices.some(i=>!!pads[i]!.net);
        const unknown=!pad_indices.length||pad_indices.some(i=>pads[i]!.net===null);
        return {pad_indices,
          marked_with_named_pad:p.no_connected===null||(!named&&unknown)?null:p.no_connected&&named,
          enet_nets:!strict?'not-run':
            a===undefined?(b===undefined?'missing-both':'missing-schematic'):
            b===undefined?'missing-pcb':a===''?(b===''?'empty-both':'empty-schematic'):
            b===''?'empty-pcb':a===b?'same-named':'different-named'};
      });
      return {page_index,device:references(item.bindings.device,bindings.device),
        footprint:references(item.bindings.footprint,bindings.footprint),pins};
    });
    matched.push({board_index,units,extra_pad_indices:pads.flatMap((p,i)=>byNumber.has(p.number)?[i]:[])});
  }
  return {schema_version:1,state:'candidate-checked',scope:'current-page-to-pcb-number-candidates',
    ...(linked?{board_link:'matching-observations'}:{}),...pcbObservations(board),
    page_sha256:canonical(page),board_sha256:canonical(board),modified_at:timesKnown?'equal':'unknown',
    enets_checked:strict,membership:projected,page_comparison,board_comparison,page_only,board_only,matched,
    host_authenticated:false,same_project:'unknown',same_board:'unknown',common_revision:'unknown',
    design_wide_coverage:'unverified',unit_coverage:'unverified',physical_mapping:'not-run',engineering_verified:false};
}

// Count observations only. Never derive approval from zero differences.
function summarize(result:NonNullable<ReturnType<typeof comparePageBoard>>){
  const {matched,page_only,board_only,page_comparison:sch,board_comparison:pcb,...scope}=result;
  if(!sch || !('logical' in sch) || !pcb || !('items' in pcb) || !scope.board_link)throw Error();
  const units=matched.flatMap(m=>m.units),pins=units.flatMap(u=>u.pins);
  const groups=sch.logical.flatMap(c=>c.comparison?[c.comparison]:[]);
  const page=groups.flatMap(c=>c.units);
  const board=pcb.items.flatMap(({comparison})=>{
    if(!comparison)return [];
    if(!('pad_indices' in comparison))throw Error();
    return [comparison];
  });
  const count=(values:string[])=>{
    const counts:Record<string,number>={};
    for(const key of values)counts[key]=(counts[key]??0)+1;
    return counts;
  };
  const sum=(values:number[])=>values.reduce((a,b)=>a+b,0);
  return {...scope,kind:'page-board-summary',matched_components:matched.length,
    page_only_components:page_only.length,board_only_components:board_only.length,
    matched_units:units.length,matched_unit_bindings:{device:count(units.map(u=>u.device)),
      footprint:count(units.map(u=>u.footprint))},
    matched_pins:pins.length,enet_nets:count(pins.map(p=>p.enet_nets)),
    without_pad:pins.filter(p=>!p.pad_indices.length).length,multiple_pads:pins.filter(p=>p.pad_indices.length>1).length,
    extra_pads:sum(matched.map(m=>m.extra_pad_indices.length)),
    marked_with_named_pad:count(pins.map(p=>p.marked_with_named_pad===null?'unknown':String(p.marked_with_named_pad))),
    schematic:{sha256:sch.source_sha256,missing_in_enet:sch.missing_in_enet,enet_only:sch.enet_not_observed_on_page,
      enet_numbers_missing_on_page:sum(groups.map(g=>g.enet_numbers_missing_on_page)),
      pins_missing_in_enet:sum(page.map(u=>u.pin_indices.missing.length)),
      matching_names:sum(page.map(u=>u.matching_names)),different_names:sum(page.map(u=>u.different_names)),
      marked_with_named_net:sum(page.map(u=>u.marked_with_named_net)),
      device:count(page.map(u=>u.bindings.device)),symbol:count(page.map(u=>u.bindings.symbol)),
      footprint:count(page.map(u=>u.bindings.footprint))},
    pcb:{sha256:pcb.source_sha256,missing_in_enet:pcb.missing_in_enet,enet_only:pcb.missing_in_board,
      enet_numbers_missing_on_board:sum(board.map(c=>c.enet_numbers_missing_in_selection)),
      device:count(board.map(c=>c.bindings.device)),footprint:count(board.map(c=>c.bindings.footprint)),
      pads:count(board.flatMap(c=>Object.entries(c.pad_indices).flatMap(([key,indices])=>indices.map(()=>key))))}};
}

function envelopeOf(input:unknown){
  if(!input||typeof input!=='object'||!isDeepStrictEqual(Object.keys(input).sort(),['enet','receipt']))throw Error();
  return input as {receipt:unknown;enet:unknown};
}

function twoLines(text:string){
  const rows=text.split(/\r?\n/u,4);
  if(rows.length===3 && rows[2]==='')rows.pop();
  if(rows.length!==2 || rows.some(row=>row.includes('\r')||Buffer.byteLength(row)>1024*1024))throw Error();
  const sch=envelopeOf(parseStrictJson(rows[0]!)),pcb=envelopeOf(parseStrictJson(rows[1]!));
  return {page:sch.receipt,board:pcb.receipt,schematic_enet:sch.enet,pcb_enet:pcb.enet};
}

async function main(){
  const lines=process.argv[2]==='--require-page-board-lines';
  const summaryOnly=lines && process.argv[3]==='--summary';
  const both=lines||process.argv[2]==='--require-page-board-enets';
  const joint=both || process.argv[2]==='--compare-page-board';
  const strict=process.argv[2]==='--require-pcb-enet';
  const schematic=process.argv[2]==='--require-sch-enet';
  const paired=strict || schematic || process.argv[2]==='--compare-enet';
  if(process.argv.length!==(summaryOnly?4:(paired||joint)?3:2)) throw Error();
  const chunks:Buffer[]=[];
  let size=0;
  for await(const chunk of process.stdin){
    size+=chunk.length;
    if(size>(lines?2*1024*1024+7:(joint?(both?20:2):paired?10:1)*1024*1024)) throw Error();
    chunks.push(chunk);
  }
  const text=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks));
  const input=lines?twoLines(text):parseStrictJson(text);
  if(joint){
    const result=comparePageBoard(input as Record<string,unknown>,both);
    if(result)console.log(JSON.stringify(summaryOnly?summarize(result):result));
    return;
  }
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
    ...(receipt.state==='page-candidate'?{scope:receipt.scope,unit_count:parts.length,
      logical_component_count:new Set(parts.map(c=>c.unique_id)).size,unit_coverage:receipt.unit_coverage,
      design_wide_coverage:receipt.design_wide_coverage,physical_mapping:receipt.physical_mapping}:{}),
    comparison,revision_authority:'unknown',engineering_verified:false}));
}
main().catch(()=>{console.error('{"state":"rejected","engineering_verified":false}');process.exitCode=1;});
