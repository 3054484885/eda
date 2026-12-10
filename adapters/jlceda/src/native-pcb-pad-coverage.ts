/** Exact same-source footprint declarations, never copper or physical pin certification. */
import {inspectNativeStaticArchiveV3} from './native-static-archive-v3.js';
import {inspectNativePcbPadNets} from './native-pcb-pad-nets.js';

export function inspectNativePcbPadCoverage(source:string,pcb_uuid:string){
  const declarations=inspectNativePcbPadNets(source,pcb_uuid),archive=inspectNativeStaticArchiveV3(source);
  const components=declarations.components.map(component=>{
    const issues:string[]=[],refs=component.attributes.filter(a=>a.payload.key==='Footprint');
    const value=refs.length===1?refs[0]!.payload.value:undefined;
    const reference=typeof value==='string'&&value.length>0?value:null;
    if(refs.length!==1)issues.push(refs.length?'ambiguous-footprint-attribute':'missing-footprint-attribute');
    else if(reference===null)issues.push('unknown-footprint-reference');
    const doc=reference===null?undefined:archive.documents.find(d=>d.uuid===reference);
    if(reference!==null&&!doc)issues.push('missing-footprint-document');
    if(doc&&doc.doc_type!=='FOOTPRINT')issues.push('wrong-footprint-document-type');
    const footprint=doc?.doc_type==='FOOTPRINT'?doc:undefined;
    const padRows=(footprint?.records??[]).filter(r=>r.outer.type==='PAD');
    const live=padRows.filter(r=>r.payload!==null);
    if(footprint&&!live.length)issues.push('empty-live-pad-inventory');
    const numbers=new Map<string,number>();
    for(const r of live){const n=r.payload!.num;if(typeof n==='string'&&n.length>0)numbers.set(n,(numbers.get(n)??0)+1);}
    const pads=padRows.map(row=>{
      const num=row.payload?.num,number_state=row.payload===null?'deleted':!Object.hasOwn(row.payload,'num')?'missing':num===null?'null':typeof num==='string'?'string':'other';
      const exact=component.pad_nets.filter(n=>n.pad_id===row.raw_id&&number_state==='string'&&n.pad_number===num);
      const active=exact.filter(n=>n.payload_state==='object'),problems:string[]=[];
      if(row.payload!==null){
        if(number_state!=='string'||num==='')problems.push('unknown-pad-number');
        if(typeof num==='string'&&(numbers.get(num)??0)>1)problems.push('duplicate-pad-number');
        if(active.length===0)problems.push('missing-active-pad-net');
        if(active.length>1)problems.push('ambiguous-active-pad-net');
        if(active.some(n=>n.issues.length>0))problems.push('unresolved-pad-net');
      }else if(active.length)problems.push('active-net-for-deleted-pad');
      return {id:row.raw_id!,number_state,number:num??null,payload:row.payload,locator:row.locator,
        declarations:exact,issues:problems};
    });
    const nets=component.pad_nets.map(net=>{
      const matching=pads.filter(p=>p.id===net.pad_id&&p.number_state==='string'&&p.number===net.pad_number),problems=[...net.issues];
      if(net.payload_state==='object'){
        if(!net.pad_id)problems.push('unresolved-empty-local-pad-id');
        if(!matching.length)problems.push('no-exact-live-footprint-pad');
        if(matching.length>1)problems.push('ambiguous-footprint-pad');
        if(pads.some(p=>p.id===net.pad_id&&p.number_state==='deleted'))problems.push('referenced-pad-deleted');
        if(pads.some(p=>p.id===net.pad_id&&p.number_state!=='deleted'&&p.number!==net.pad_number))problems.push('pad-number-mismatch');
      }
      return {declaration:net,pad_locators:matching.map(p=>p.locator),issues:problems};
    });
    if(pads.some(p=>p.issues.length))issues.push('pad-coverage-incomplete');
    if(nets.some(n=>n.declaration.payload_state==='object'&&n.issues.length))issues.push('declaration-correspondence-incomplete');
    return {component_id:component.id,component_locator:component.locator,footprint_attributes:refs,footprint_reference:reference,
      footprint:footprint?{uuid:footprint.uuid,head:footprint.head}:null,pads,declarations:nets,issues,
      state:issues.length?'incomplete':'exact-declaration-coverage-candidate'};
  });
  const pcb=archive.documents.find(d=>d.uuid===pcb_uuid)!;
  return {schema_version:1,kind:'jlceda-native-pcb-pad-coverage',state:'observed',source_sha256:archive.source_sha256,
    selection:{pcb_uuid},declaration_inventory:declarations,components,
    standalone_pcb_pads:pcb.records.filter(r=>r.outer.type==='PAD'),
    counts:{components:components.length,exact_coverage_candidates:components.filter(c=>c.state==='exact-declaration-coverage-candidate').length,
      incomplete_components:components.filter(c=>c.state==='incomplete').length,
      orphan_declarations:declarations.orphan_declarations.length},
    coverage_scope:'explicit-component-footprint-declarations-only',whole_board_pad_coverage:'not-proven',
    physical_pin_correspondence:'not-proven',copper_connectivity:'not-verified',schematic_correspondence:'not-verified',
    host_verification:'not-run',engineering_verification:'not-run',design_use:'not-authorized'};
}
