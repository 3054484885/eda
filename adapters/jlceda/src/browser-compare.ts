import {projectReceipt,id,padsCandidate,field,supportsNestedDevice} from './browser-pins.js';
import {decodeEnetV2,type EnetV2Component} from './enet-core.js';

type Receipt=ReturnType<typeof projectReceipt>;
export function indexEnet(enet:unknown,bytes:number,sha256:string) {
  if(typeof enet!=='string')throw Error();
  const {report,document}=decodeEnetV2(enet,bytes,sha256);
  if(!document || !report.graph) throw Error();
  const components=report.graph.components;
  const index=new Map(components.map(c=>[c.id,c]));
  return {report,document,components,index,bytes};
}
export function compare(receipt:Receipt,{report,document,components,index,bytes}:ReturnType<typeof indexEnet>){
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
export function pinIndex(source:EnetV2Component,part:{unique_id:string;designator:string}) {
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
export function pageGroups(page:Page){
  const groups=new Map<string,number[]>();
  page.items.forEach(({component:c},i)=>{
    const indices=groups.get(c.unique_id)??[];
    indices.push(i);
    groups.set(c.unique_id,indices);
  });
  return groups;
}

export function pcbObservations(receipt:Receipt){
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

export const count=(values:string[])=>{
  const counts:Record<string,number>={};
  for(const key of values)counts[key]=(counts[key]??0)+1;
  return counts;
};
export const sum=(values:number[])=>values.reduce((a,b)=>a+b,0);

export function summarizeSide(result:ReturnType<typeof compare>){
  if('logical' in result && result.logical){
    const sch=result;
    const groups=result.logical.flatMap(c=>c.comparison?[c.comparison]:[]);
    const page=groups.flatMap(c=>c.units);
    return {sha256:sch.source_sha256,missing_in_enet:sch.missing_in_enet,enet_only:sch.enet_not_observed_on_page,
      enet_numbers_missing_on_page:sum(groups.map(g=>g.enet_numbers_missing_on_page)),
      pins_missing_in_enet:sum(page.map(u=>u.pin_indices.missing.length)),
      matching_names:sum(page.map(u=>u.matching_names)),different_names:sum(page.map(u=>u.different_names)),
      marked_with_named_net:sum(page.map(u=>u.marked_with_named_net)),
      device:count(page.map(u=>u.bindings.device)),symbol:count(page.map(u=>u.bindings.symbol)),
      footprint:count(page.map(u=>u.bindings.footprint))};
  }
  if(!('items' in result))throw Error();
  const pcb=result;
  const board=pcb.items.flatMap(({comparison})=>{
    if(!comparison)return [];
    if(!('pad_indices' in comparison))throw Error();
    return [comparison];
  });
  return {sha256:pcb.source_sha256,missing_in_enet:pcb.missing_in_enet,enet_only:pcb.missing_in_board,
      enet_numbers_missing_on_board:sum(board.map(c=>c.enet_numbers_missing_in_selection)),
      device:count(board.map(c=>c.bindings.device)),footprint:count(board.map(c=>c.bindings.footprint)),
      pads:count(board.flatMap(c=>Object.entries(c.pad_indices).flatMap(([key,indices])=>indices.map(()=>key))))};
}
