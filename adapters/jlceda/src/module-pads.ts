import type {observeNetlistBinding} from './source-netlist.js';
import type {validateLibraryObservation} from './library-observation.js';

type Binding=ReturnType<typeof observeNetlistBinding>['bindings'][number];
type Inventory=ReturnType<typeof validateLibraryObservation>;

/** Compare declarations only. Equal numbering cannot prove native pin swaps or copper contact. */
export function sourcePadEvidence(b:Binding){
 const reasons:string[]=[];
 if(b.state!=='identity-candidate'||b.pcb.length!==1||b.schematic.length!==1)reasons.push('unresolved-instance');
 if(b.pcb_pad_state!=='observed'||b.unresolved_source_pads.length||b.orphan_pad_declarations.length)
  reasons.push('incomplete-pad-declarations');
 if(!b.pin_candidates.length||b.unresolved_source_pins.length||b.pin_candidates.length!==b.pad_candidates.length)
  reasons.push('incomplete-pin-inventory');
 const pins=new Map(b.pin_candidates.map(p=>[p.number,p]));
 const rows=b.pad_candidates.flatMap(p=>{
  const pin=pins.get(p.number),exp=p.export_pin,claim=p.declarations[0],pad=p.source_pads[0];
  if(!pin||pin.state!=='number-candidate'||pin.name_comparison==='different-source-claims'||!exp||
     pin.export_pin?.source.pointer!==exp.source.pointer||p.state!=='number-candidate'||!claim||!pad||
     p.net_comparison!=='equal-export-declaration'||!exp.net||!p.number.trim()){
   reasons.push(`pad:${p.number}:${p.net_comparison}:${exp?.net===''?'open-intent-unknown':'unresolved'}`);
   return [];
  }
  return [{number:p.number,net:exp.net,exportPin:exp.source,sourcePad:pad.source,declaration:claim.source}];
 });
 const discrepancies=b.pad_candidates.filter(p=>p.net_comparison!=='equal-export-declaration'||!p.export_pin?.net)
  .map(p=>({number:p.number,comparison:p.net_comparison,exportPin:p.export_pin,
   declarations:p.declarations.map(d=>({net:d.net_name,source:d.source}))}));
 return {uid:b.unique_id,identity:b.state,discrepancies,reasons,rows:reasons.length?[]:rows,physical_mapping:'not-verified'};
}

export function compareModulePads(b:Binding,inventory:Inventory){
 const source=sourcePadEvidence(b),reasons=[...source.reasons];
 const pads=new Map(inventory.pads.map(p=>[p.number,p]));
 const pins=new Map(inventory.pins.map(p=>[p.number,p]));
 if(!pads.size||pads.size!==inventory.pads.length||pads.size!==b.pad_candidates.length||
    pins.size!==inventory.pins.length||pins.size!==pads.size||inventory.request.subParts.length)
  reasons.push('target-pin-pad-inventory-incomplete-or-ambiguous');
 const rows=source.rows.flatMap(row=>{
  const pad=pads.get(row.number),pin=pins.get(row.number);
  if(!pad||!pin){reasons.push('missing-target-number:'+row.number);return [];}
  const expected=b.pin_candidates.find(p=>p.number===row.number)?.export_pin?.name;
  if(!expected?.trim()||expected!==pin.name){reasons.push('target-name-mismatch:'+row.number);return [];}
  return [{...row,targetPinId:pin.pinId,targetPadId:pad.padId}];
 });
 return {source,request:inventory.request,reasons,rows:reasons.length?[]:rows,
  state:reasons.length?'unavailable':'equal-number-and-source-net-candidate',
  physical_mapping:'not-verified',pcb_write:'not-authorized-by-this-result'};
}
