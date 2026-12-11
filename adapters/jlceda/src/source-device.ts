/** Observe DEVICE library declarations separately from instance overrides and pin mapping. */
import { observeCorrespondence } from './source-correspondence.js';
import type { BoundProject } from './source-context.js';

const object=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const pointer=(s:string)=>s.replace(/~/g,'~0').replace(/\//g,'~1');

export function observeDevices(project:BoundProject) {
  const correspondence=observeCorrespondence(project);
  const components=correspondence.components.map(c=>{
    const metadata=c.device.metadata;
    const meta=metadata.length===1?metadata[0]:undefined;
    const attrs=meta?.atom.data?.attributes;
    const attributeState=!meta?(metadata.length?'ambiguous':'missing'):!object(attrs)?'invalid':'observed';
    function libraryClaim(key:string) {
      if(attributeState!=='observed'||!object(attrs)||!Object.hasOwn(attrs,key)) return {state:attributeState==='observed'?'missing':attributeState,value:null,source:null};
      const value=attrs[key];
      return {state:typeof value==='string'?(value.length?'explicit':'empty-reported'):'invalid',value,
        source:{...meta!.source,field:'/attributes/'+pointer(key)}};
    }
    function compare(key:'symbol'|'footprint',attribute:string) {
      const instance=c.identifiers[key],library=libraryClaim(attribute);
      return {instance,library,state:instance.state==='explicit'&&library.state==='explicit'?
        (instance.value===library.value?'equal-source-claims':'different-source-claims'):'unknown',
        inheritance:'not-applied'};
    }
    const symbol=compare('symbol','Symbol'),footprint=compare('footprint','Footprint');
    const data=c.component.data;
    const controls=['pinSwap','pinSwapInfo','pinMap'].map(key=>({key,
      state:Object.hasOwn(data??{},key)?'reported-uninterpreted':'absent-in-source',
      value:Object.hasOwn(data??{},key)?data![key]:null,
      source:Object.hasOwn(data??{},key)?{...c.source,field:'/'+key}:null}));
    const pinNumbers=new Map<string,typeof c.pins.pins>();
    for(const pin of c.pins.pins)if(pin.number.state==='explicit'){
      const n=pin.number.value!,group=pinNumbers.get(n)??[];group.push(pin);pinNumbers.set(n,group);
    }
    const padNumbers=new Map<string,typeof c.pads.pads>();
    for(const pad of c.pads.pads)if(pad.number.state==='explicit'){
      const n=pad.number.value!,group=padNumbers.get(n)??[];group.push(pad);padNumbers.set(n,group);
    }
    const numberObservations=[...new Set([...pinNumbers.keys(),...padNumbers.keys()])].sort().map(number=>{
      const pins=pinNumbers.get(number)??[],pads=padNumbers.get(number)??[];
      return {number,pins:pins.map(p=>p.source),pads:pads.map(p=>p.source),
        state:pins.length>1||pads.length>1?'ambiguous-number':!pins.length?'pad-only':!pads.length?'pin-only':'equal-number-declarations',
        electrical_mapping:'not-proven'};
    });
    return {source:c.source,board:c.board,device:c.device,attribute_state:attributeState,
      library_comparisons:{symbol,footprint},instance_controls:controls,
      symbol_pin_scope:c.pins.state,footprint_pad_scope:c.pads.state,
      unresolved_symbol_pins:c.pins.pins.filter(p=>p.number.state!=='explicit').map(p=>({source:p.source,number:p.number})),
      unresolved_footprint_pads:c.pads.pads.filter(p=>p.number.state!=='explicit').map(p=>({source:p.source,number:p.number})),
      other_part_pins:c.pins.other_part_pins.map(p=>({source:p.source,number:p.number})),
      orphan_pins:c.pins.orphan_pins.map(p=>({source:p.source,number:p.number})),
      number_observations:numberObservations,mapping_verification:'not-run',design_use:'candidate-unverified'};
  });
  return {schema_version:1,kind:'jlceda-source-device-observation',correspondence,components,
    summary:{components:components.length,device_metadata_observed:components.filter(c=>c.attribute_state==='observed').length,
      library_reference_conflicts:components.filter(c=>Object.values(c.library_comparisons).some(v=>v.state==='different-source-claims')).length,
      library_reference_unknown:components.filter(c=>Object.values(c.library_comparisons).some(v=>v.state==='unknown')).length,
      reported_control_components:components.filter(c=>c.instance_controls.some(v=>v.state==='reported-uninterpreted')).length,
      equal_number_declarations:components.reduce((n,c)=>n+c.number_observations.filter(v=>v.state==='equal-number-declarations').length,0),
      host_verification:'not-run',electrical_mapping:'not-proven'},
    limits:['DEVICE META attributes are library declarations, not instance inheritance or pin-to-pad mappings.',
      'No fallback from absent, empty, ambiguous or conflicting instance attributes to library values.',
      'Only the explicitly selected symbol part is counted; other/orphan pins remain separate. Duplicate numbers remain ambiguous.',
      'pinSwap, pinSwapInfo and pinMap are preserved as uninterpreted own instance fields; absence does not mean disabled or identity mapping. Unknown fields remain in the embedded original observation.',
      'Exact number equality is a declaration comparison only; no device mapping, package applicability, wire/copper topology, generation, host persistence, ERC or DRC acceptance.']};
}
