/** Identity and number candidates over exact raw inputs. No net/topology inference. */
import {inspectNativeSchematicV3} from './native-schematic-inventory-v3.js';
import {inspectNativePcbPadCoverage} from './native-pcb-pad-coverage.js';
import type {NativeInventoryV2Attribute} from './native-schematic-inventory-v2.js';
function field(attrs:NativeInventoryV2Attribute[],key:string){
  const selected=attrs.filter(a=>a.key===key);
  return selected.length===1&&selected[0]!.value_state==='present'&&typeof selected[0]!.value==='string'&&selected[0]!.value!==''?selected[0]!.value as string:null;
}
function group<T>(items:T[],key:(v:T)=>string|null){const known=new Map<string,T[]>(),missing:T[]=[];
  for(const item of items){const k=key(item);if(k===null){missing.push(item);continue;}const list=known.get(k)??[];list.push(item);known.set(k,list);}return {known,missing};}
export function compareNativeSchPcb(schematicSource:string,pcbSource:string,page_uuid:string,pcb_uuid:string){
  const schematic=inspectNativeSchematicV3(schematicSource),pcb=inspectNativePcbPadCoverage(pcbSource,pcb_uuid);
  if(!schematic.documents.some(d=>d.uuid===page_uuid&&d.doc_type==='SCH_PAGE'))throw new Error('Selected schematic page not found');
  const selected=schematic.components.filter(c=>c.page_uuid===page_uuid),nonphysical=selected.filter(c=>c.symbol_resolution==='resolved'&&c.symbol_doc_type===20);
  const physical=selected.filter(c=>!nonphysical.includes(c)),pc=pcb.declaration_inventory.components;
  function pcbField(c:typeof pc[number],key:string){const a=c.attributes.filter(a=>a.payload.key===key);return a.length===1&&typeof a[0]!.payload.value==='string'&&a[0]!.payload.value!==''?a[0]!.payload.value as string:null;}
  function pcbIdentity(c:typeof pc[number]){const attrs=c.payload.attrs;return attrs!==null&&typeof attrs==='object'&&!Array.isArray(attrs)&&typeof (attrs as Record<string,unknown>)['Unique ID']==='string'&&(attrs as Record<string,unknown>)['Unique ID']!==''?(attrs as Record<string,string>)['Unique ID']!:null;}
  const sg=group(physical,c=>field(c.attributes,'Unique ID')),pg=group(pc,pcbIdentity);
  const rows=[...new Set([...sg.known.keys(),...pg.known.keys()])].map(unique_id=>{
    const sch=sg.known.get(unique_id)??[],board=pg.known.get(unique_id)??[],issues:string[]=[];
    if(sch.length!==1)issues.push(sch.length?'ambiguous-schematic-identity':'pcb-only-identity');
    if(board.length!==1)issues.push(board.length?'ambiguous-pcb-identity':'schematic-only-identity');
    const a=sch.length===1?sch[0]:undefined,b=board.length===1?board[0]:undefined;
    const coverage=b?pcb.components.find(c=>c.component_id===b.id):undefined;
    if(a?.symbol_resolution!=='resolved')issues.push('unresolved-symbol');
    if(a&&a.symbol_doc_type!==2)issues.push('unsupported-symbol-kind');
    if(coverage?.state!=='exact-declaration-coverage-candidate')issues.push('pcb-pad-coverage-incomplete');
    const compareField=(key:string)=>{const sv=a?field(a.attributes,key):null,pv=b?pcbField(b,key):null;
      if(sv===null||pv===null)issues.push('unknown-'+key.toLowerCase());else if(sv!==pv)issues.push('different-'+key.toLowerCase());
      return {schematic:sv,pcb:pv,state:sv===null||pv===null?'unknown':sv===pv?'equal':'different'};};
    const designator=compareField('Designator'),device=compareField('Device');
    const overrides=a?.instance_pin_attributes.filter(p=>['Pin Number','Pin Name','Pin Type','NO_CONNECT'].includes(p.key))??[];
    if(overrides.length)issues.push('unresolved-effective-pin-attributes');
    const pins=a?.pins??[],pads=coverage?.pads.filter(p=>p.number_state!=='deleted')??[];
    const ns=group(pins,p=>p.number.state==='string'&&typeof p.number.value==='string'&&p.number.value!==''?p.number.value:null);
    const np=group(pads,p=>p.number_state==='string'&&typeof p.number==='string'&&p.number!==''?p.number:null);
    if(ns.missing.length||np.missing.length)issues.push('unknown-pin-or-pad-number');
    if(!pins.length||!pads.length)issues.push('empty-pin-or-pad-inventory');
    const pin_rows=[...new Set([...ns.known.keys(),...np.known.keys()])].map(number=>{
      const sp=ns.known.get(number)??[],bp=np.known.get(number)??[];
      const state=sp.length>1||bp.length>1?'ambiguous-number':sp.length===0?'pcb-only':bp.length===0?'schematic-only':'unique-number-candidate';
      return {number,state,schematic_pins:sp,pcb_pads:bp};
    });
    if(pin_rows.some(p=>p.state!=='unique-number-candidate'))issues.push('pin-pad-number-correspondence-incomplete');
    // Static orphan attributes may affect effective metadata: conservatively withhold all pairs.
    if(schematic.unresolved_instance_attributes.length)issues.push('unresolved-schematic-attributes');
    return {unique_id,schematic_components:sch,pcb_components:board,designator,device,pin_rows,
      unidentified_schematic_pins:ns.missing,unidentified_pcb_pads:np.missing,effective_pin_overrides:overrides,issues,
      state:issues.length?'incomplete':'identity-and-number-candidate'};
  });
  return {schema_version:1,kind:'jlceda-native-sch-pcb-correspondence',state:'observed',
    schematic_source_sha256:schematic.source_sha256,pcb_source_sha256:pcb.source_sha256,selection:{page_uuid,pcb_uuid},
    schematic_inventory:schematic,pcb_coverage:pcb,rows,withheld_schematic_symbols:nonphysical,
    unidentified_schematic_components:sg.missing,unidentified_pcb_components:pg.missing,
    counts:{schematic_components:selected.length,pcb_components:pc.length,identity_rows:rows.length,
      identity_and_number_candidates:rows.filter(r=>r.state==='identity-and-number-candidate').length,
      incomplete_rows:rows.filter(r=>r.state==='incomplete').length,unidentified_schematic_components:sg.missing.length,unidentified_pcb_components:pg.missing.length},
    project_synchronization:'unknown',schematic_network_membership:'unknown',physical_pin_correspondence:'not-proven',
    copper_connectivity:'not-verified',host_verification:'not-run',engineering_verification:'not-run',design_use:'not-authorized'};
}
