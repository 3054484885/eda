/** Join fresh source observations to explicit ENET export claims; never infer electrical truth. */
import { sourceBoardIds, type BoundProject } from './source-context.js';
import { comparePartitions } from './source-net-partition.js';
import { observeCorrespondence } from './source-correspondence.js';
import { normalizeEnet, type EnetComponent, type EnetPin } from './enet.js';
import { normalizeEnetV2, type EnetV2Component, type EnetV2Pin } from './enet-v2.js';

type Project=BoundProject;
type Correspondence=ReturnType<typeof observeCorrespondence>;
type Component=Correspondence['components'][number];
type Claim=Component['identifiers']['device'];
export type SourceEnetProfile='strict-v1'|'observed-v2';
type ExportComponent=EnetComponent|EnetV2Component;
type ExportPin=EnetPin|EnetV2Pin;
const order=(a:string,b:string)=>a<b?-1:a>b?1:0;

function comparison(source:Claim|undefined, exported:string|undefined) {
  return source?.state!=='explicit'||exported===undefined?'unknown':
    source.value===exported?'equal-source-claims':'different-source-claims';
}

/** In-process folder/bundle observations only; observed-v2 requires explicit selection. */
export function observeNetlistBinding(project:Project,bytes:Buffer,board:string,profile:SourceEnetProfile='strict-v1') {
  if(profile!=='strict-v1'&&profile!=='observed-v2') throw new Error('Unsupported ENET profile');
  if(typeof board!=='string'||board.length===0||!sourceBoardIds(project).includes(board)) throw new Error('Explicit known board required');
  if(!Buffer.isBuffer(bytes)||bytes.length===0||bytes.length>4*1024*1024) throw new Error('ENET source must be 1..4 MiB');
  // Keep BOM/newlines in the exact export hash, and reject damaged UTF-8.
  const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
  const enet=profile==='observed-v2'?normalizeEnetV2(text):normalizeEnet(text);
  if(enet.state!=='normalized'||!enet.graph) throw new Error('ENET export rejected: '+enet.state+'/'+enet.error);
  const graph=enet.graph,correspondence=observeCorrespondence(project);
  const sourceComponents=correspondence.components.filter(c=>c.board===board);
  const groups=new Map<string,{schematic:Component[];pcb:Component[]}>();
  const unresolved=sourceComponents.filter(c=>c.identifiers.unique_id.state!=='explicit');
  for(const c of sourceComponents) {
    const id=c.identifiers.unique_id;
    if(id.state!=='explicit') continue;
    const g=groups.get(id.value!)??{schematic:[],pcb:[]};
    (c.source.document_type==='SCH_PAGE'?g.schematic:g.pcb).push(c);groups.set(id.value!,g);
  }
  const exported=new Map<string,ExportComponent>(graph.components.map(c=>[c.id,c]));
  const exportRef=(c:ExportComponent|ExportPin)=>({sha256:enet.source_sha256,pointer:c.source_pointer});
  const pinRef=(p:ExportPin|undefined)=>p?{source:exportRef(p),number:p.number,name:p.name,net:p.net,
    connection_state:p.connection_state,intentional_nc:p.intentional_nc}:null;

  function pins(source:Component|undefined,exp:ExportComponent|undefined) {
    const byNumber=new Map<string,Component['pins']['pins']>();
    for(const pin of source?.pins.pins??[]) if(pin.number.state==='explicit') {
      const number=pin.number.value!,bucket=byNumber.get(number)??[];bucket.push(pin);byNumber.set(number,bucket);
    }
    const ep=new Map((exp?.pins??[]).map(p=>[p.number,p]));
    return [...new Set([...byNumber.keys(),...ep.keys()])].sort(order).map(number=>{
      const sp=byNumber.get(number)??[],p=ep.get(number);
      return {number,state:sp.length===0?'export-only':!p?'source-only':sp.length!==1?'ambiguous-source-number':'number-candidate',
        source_pins:sp.map(v=>({source:v.source,number:v.number,name:v.name})),export_pin:pinRef(p),
        name_comparison:sp.length===1&&p?comparison(sp[0]!.name,p.name):'unknown',mapping_verification:'not-run'};
    });
  }
  function pads(source:Component|undefined,exp:ExportComponent|undefined) {
    const byNumber=new Map<string,Component['pads']['pads']>();
    for(const pad of source?.pads.pads??[]) if(pad.number.state==='explicit') {
      const number=pad.number.value!,bucket=byNumber.get(number)??[];bucket.push(pad);byNumber.set(number,bucket);
    }
    const ep=new Map((exp?.pins??[]).map(p=>[p.number,p]));
    const declarations=source?.pad_net_declarations??[];
    return [...new Set([...byNumber.keys(),...ep.keys()])].sort(order).map(number=>{
      const pp=byNumber.get(number)??[],p=ep.get(number);
      // Include conflicting number declarations for the same local pad, rather than losing them by number filtering.
      const localIds=new Set(pp.map(v=>v.atom.id)),claims=declarations.filter(d=>localIds.has(d.local_pad_id));
      const netComparison=!p?'no-export-pin':pp.length!==1?'unknown-pad-identity':claims.length===0?'missing-declaration':
        claims.length!==1?'ambiguous-declaration':claims[0]!.state!=='exact-template-reference'?'invalid-template-reference':
        claims[0]!.net_name===p.net?'equal-export-declaration':'conflicting-export-declaration';
      return {number,state:pp.length===0?'export-only':!p?'source-only':pp.length!==1?'ambiguous-source-number':'number-candidate',
        source_pads:pp.map(v=>({source:v.source,number:v.number})),export_pin:pinRef(p),declarations:claims,
        net_comparison:netComparison,mapping_verification:'not-run'};
    });
  }
  const bindings=[...new Set([...groups.keys(),...exported.keys()])].sort(order).map(id=>{
    const g=groups.get(id)??{schematic:[],pcb:[]},exp=exported.get(id);
    const ambiguous=g.schematic.length>1||g.pcb.length>1;
    // Any repeated identity blocks all pin/pad joins, including the otherwise unique side.
    const sch=!ambiguous&&g.schematic.length===1?g.schematic[0]:undefined;
    const pcb=!ambiguous&&g.pcb.length===1?g.pcb[0]:undefined;
    const properties=(c:Component|undefined)=>({device:comparison(c?.identifiers.device,exp?.props.Device),
      symbol:comparison(c?.identifiers.symbol,exp?.props.Symbol),footprint:comparison(c?.identifiers.footprint,exp?.props.Footprint),
      designator:comparison(c?.identifiers.designator,exp?.props.Designator)});
    const propertyComparisons={schematic:properties(sch),pcb:properties(pcb)};
    const conflicting=Object.values(propertyComparisons).some(side=>Object.values(side).includes('different-source-claims'));
    // gge1 and other source IDs recur across unrelated projects. Equal UID alone cannot bind a component.
    const corroborated=(!sch||(propertyComparisons.schematic.device==='equal-source-claims'&&propertyComparisons.schematic.symbol==='equal-source-claims'))&&
      (!pcb||(propertyComparisons.pcb.device==='equal-source-claims'&&propertyComparisons.pcb.footprint==='equal-source-claims'));
    const state=!groups.has(id)?'export-only':ambiguous?'ambiguous-source-identity':!exp?'source-only':
      conflicting?'conflicting-component-claims':!corroborated?'identity-unconfirmed':'identity-candidate';
    const joinAllowed=state==='identity-candidate';
    return {unique_id:id,state,
      schematic:g.schematic.map(c=>c.source),pcb:g.pcb.map(c=>c.source),export_component:exp?exportRef(exp):null,
      property_comparisons:propertyComparisons,
      schematic_pin_state:sch?.pins.state??'not-resolved',pcb_pad_state:pcb?.pads.state??'not-resolved',
      pin_candidates:joinAllowed?pins(sch,exp):[],pad_candidates:joinAllowed?pads(pcb,exp):[],
      unresolved_source_pins:(sch?.pins.pins??[]).filter(p=>p.number.state!=='explicit').map(p=>({source:p.source,number:p.number})),
      unresolved_source_pads:(pcb?.pads.pads??[]).filter(p=>p.number.state!=='explicit').map(p=>({source:p.source,number:p.number})),
      orphan_pad_declarations:(pcb?.pad_net_declarations??[]).filter(d=>d.state!=='exact-template-reference'),
      mapping_verification:'not-run'};
  });
  const allPads=bindings.flatMap(b=>b.pad_candidates),allPins=bindings.flatMap(b=>b.pin_candidates);
  return {schema_version:1,kind:'jlceda-source-netlist-observation',board,
    export_scope:'caller-declared-board',correspondence,enet,bindings,
    net_partition:comparePartitions(graph.components,sourceComponents,bindings),
    unresolved_source_components:unresolved.map(c=>({source:c.source,unique_id:c.identifiers.unique_id})),
    summary:{state:'observed-candidates',bindings:bindings.length,
      identity_candidates:bindings.filter(b=>b.state==='identity-candidate').length,
      ambiguous_identities:bindings.filter(b=>b.state==='ambiguous-source-identity').length,
      conflicting_component_claims:bindings.filter(b=>b.state==='conflicting-component-claims').length,
      unconfirmed_identities:bindings.filter(b=>b.state==='identity-unconfirmed').length,
      source_only:bindings.filter(b=>b.state==='source-only').length,export_only:bindings.filter(b=>b.state==='export-only').length,
      unresolved_source_components:unresolved.length,
      excluded_other_board_components:correspondence.components.length-sourceComponents.length,
      pin_number_candidates:allPins.filter(p=>p.state==='number-candidate').length,
      pin_name_conflicts:allPins.filter(p=>p.name_comparison==='different-source-claims').length,
      pad_number_candidates:allPads.filter(p=>p.state==='number-candidate').length,
      equal_pad_net_declarations:allPads.filter(p=>p.net_comparison==='equal-export-declaration').length,
      conflicting_pad_net_declarations:allPads.filter(p=>p.net_comparison==='conflicting-export-declaration').length,
      pin_comparison_scope:'identity-candidates-only',pad_comparison_scope:'identity-candidates-only',
      host_verification:'not-run',electrical_verification:'not-run',connectivity:'export-claims-only'},
    limits:['Board selection is caller declared; this cannot authenticate export origin, revision, freshness or page coverage.',
      'Equal Unique ID alone cannot bind projects. Each present side requires explicit equal Device plus Symbol (SCH) or Footprint (PCB); any explicit property disagreement blocks all pin/pad joins.',
      'Only exact corroborated source claims and pin/pad numbers are joined; no designator, MPN, default footprint or name fallback. Corroboration still does not authenticate project identity.',
      'Repeated source identities block all pin/pad joins; multipart and repeated pad numbers remain unresolved.',
      'Net equality compares export and PAD_NET declarations, including empty strings; it does not prove NC intent or copper continuity.',
      'Device pin maps, swaps, instance overrides, wire geometry, SCH physical connectivity and complete module boundaries are not verified.',
      'The embedded original export and file-scoped source locations are data; no host writes, save/reload, DRC or automatic design approval.']};
}
