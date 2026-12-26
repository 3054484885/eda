/** Offline validation only. A pasted payload has no trusted host identity. */
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {parseStrictJson} from './probe.js';
import {projectReceipt,id,padsCandidate,field} from './browser-pins.js';
import {parseEnetV2Document,type EnetV2Component} from './enet-v2.js';

type Receipt=ReturnType<typeof projectReceipt>;
function compare(receipt:Receipt, enet:unknown) {
  if(typeof enet!=='string') throw Error();
  const {report,document}=parseEnetV2Document(enet);
  if(!document || !report.graph) throw Error();
  const components=report.graph.components;
  const index=new Map(components.map(c=>[c.id,c]));
  if(!('items' in receipt)){
    const source=index.get(receipt.component.unique_id);
    if(!source) throw Error();
    return compareOne(receipt,source,report.source_sha256);
  }
  const stamp=receipt.state==='page-candidate'?receipt.schematic_netlist:'pcb_netlist' in receipt ? receipt.pcb_netlist : null;
  if(stamp && (stamp.sha256!==report.source_sha256 || stamp.bytes!==Buffer.byteLength(enet,'utf8') ||
    document.projectId!==receipt.context.project_id || !components.length)) throw Error();
  const labels=new Set<string>();
  for(const c of components){
    const label=field(c.props.Designator);
    if(labels.has(label)||c.props['Unique ID']!==field(c.id)) throw Error();
    labels.add(label);
  }
  if(receipt.state==='page-candidate'){
    const groups=new Map<string,number[]>();
    receipt.items.forEach(({component:c},i)=>{
      const indices=groups.get(c.unique_id)??[];
      indices.push(i);
      groups.set(c.unique_id,indices);
    });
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
async function main(){
  const strict=process.argv[2]==='--require-pcb-enet';
  const schematic=process.argv[2]==='--require-sch-enet';
  const paired=strict || schematic || process.argv[2]==='--compare-enet';
  if(process.argv.length!==(paired?3:2)) throw Error();
  const chunks:Buffer[]=[];
  let size=0;
  for await(const chunk of process.stdin){
    size+=chunk.length;
    if(size>(paired?10:1)*1024*1024) throw Error();
    chunks.push(chunk);
  }
  const input=parseStrictJson(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
  const envelope=input as {receipt:unknown;enet:string};
  if(paired && !isDeepStrictEqual(Object.keys(envelope).sort(),['enet','receipt'])) throw Error();
  const raw=paired?envelope.receipt:input;
  const receipt=projectReceipt(raw);
  if(!isDeepStrictEqual(raw,receipt) || (schematic && receipt.state!=='page-candidate') || (strict && !('pcb_netlist' in receipt && receipt.pcb_netlist))) throw Error();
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
  const comparison=paired?compare(receipt,envelope.enet):null;
  console.log(JSON.stringify({schema_version:1,state:'candidate-checked',host_authenticated:false,
    canonical_sha256:createHash('sha256').update(JSON.stringify(receipt)).digest('hex'),
    ...summary,distinct_numbers,
    ...(receipt.state==='page-candidate'?{scope:receipt.scope,unit_count:parts.length,
      logical_component_count:new Set(parts.map(c=>c.unique_id)).size,unit_coverage:receipt.unit_coverage,
      design_wide_coverage:receipt.design_wide_coverage,physical_mapping:receipt.physical_mapping}:{}),
    comparison,revision_authority:'unknown',engineering_verified:false}));
}
main().catch(()=>{console.error('{"state":"rejected","engineering_verified":false}');process.exitCode=1;});
