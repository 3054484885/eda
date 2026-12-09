/** Candidate correspondence for actual native/ENET inputs, never topology authentication. */
import {inspectNativeSchematicV2,type NativeInventoryV2Component,type NativeInventoryV2Field} from './native-schematic-inventory-v2.js';
import {normalizeEnetV2,type EnetV2Component} from './enet-v2.js';

type NativeComponent=NativeInventoryV2Component;
export interface CorrespondencePin {
  number:string;state:'unique-number-candidate'|'ambiguous-number'|'enet-only'|'native-only';
  native_pins:NativeComponent['pins'];enet_pins:EnetV2Component['pins'];
  name_comparison:'equal'|'different'|'unknown';
  instance_nc:Array<{parent_id:string;assertion:'yes'|'absent'|'unknown'}>;
  nc_net_conflict:boolean;
}
export interface CorrespondenceRow {
  designator:string|null;state:'unique-designator-candidate'|'ambiguous-designator'|'enet-only'|'native-only'|'missing-designator';
  native_components:NativeComponent[];enet_components:EnetV2Component[];pins:CorrespondencePin[];
  pin_comparison_state:'compared'|'withheld-native-symbol'|'not-unique-component';
  native_unidentified_pins:NativeComponent['pins'];
}
export interface NativeEnetCorrespondence {
  schema_version:1;kind:'jlceda-native-enet-correspondence';
  native_source_sha256:string;enet_source_sha256:string;
  rows:CorrespondenceRow[];
  unresolved_native_attributes:ReturnType<typeof inspectNativeSchematicV2>['unresolved_instance_attributes'];
  summary:{native_components:number;enet_components:number;unique_component_candidates:number;ambiguous_designators:number;nc_net_conflicts:number};
  project_synchronization:'unknown';native_network_membership:'unknown';engineering_verification:'not-run';design_use:'not-authorized';
}
function stringField(field:NativeInventoryV2Field):string|null{return field.state==='string'&&typeof field.value==='string'&&field.value!==''?field.value:null;}
function designator(c:NativeComponent):string|null {
  const attrs=c.attributes.filter(a=>a.key==='Designator');
  return attrs.length===1&&attrs[0]!.value_state==='present'&&typeof attrs[0]!.value==='string'&&attrs[0]!.value!==''?attrs[0]!.value:null;
}
function group<T>(items:T[],identity:(v:T)=>string|null):{known:Map<string,T[]>;missing:T[]} {
  const known=new Map<string,T[]>(),missing:T[]=[];
  for(const item of items){const name=identity(item);if(name===null){missing.push(item);continue;}const list=known.get(name)??[];list.push(item);known.set(name,list);}
  return {known,missing};
}
function pinRows(native:NativeComponent,enet:EnetV2Component):{pins:CorrespondencePin[];unidentified:NativeComponent['pins']} {
  const ng=group(native.pins,p=>stringField(p.number)),eg=group(enet.pins,p=>p.number||null),pins:CorrespondencePin[]=[];
  for(const number of new Set([...ng.known.keys(),...eg.known.keys()])){
    const ns=ng.known.get(number)??[],es=eg.known.get(number)??[],unique=ns.length===1&&es.length===1;
    const instance_nc=ns.flatMap(p=>native.instance_pins.filter(i=>i.id===p.id).map(i=>({parent_id:i.instance_parent_id,assertion:i.no_connect})));
    const name=unique?stringField(ns[0]!.name):null;
    pins.push({number,state:ns.length>1||es.length>1?'ambiguous-number':!ns.length?'enet-only':!es.length?'native-only':'unique-number-candidate',
      native_pins:ns,enet_pins:es,name_comparison:unique&&name!==null&&es[0]!.name!==''?(name===es[0]!.name?'equal':'different'):'unknown',instance_nc,
      nc_net_conflict:unique&&instance_nc.some(i=>i.assertion==='yes')&&es[0]!.net!==''});
  }
  return {pins,unidentified:ng.missing};
}
/** Re-parses raw inputs; does not trust caller-provided cached inventories. */
export function compareNativeEnet(nativeSource:string,enetSource:string):NativeEnetCorrespondence {
  const native=inspectNativeSchematicV2(nativeSource),enet=normalizeEnetV2(enetSource);
  if(enet.state!=='normalized'||!enet.graph)throw new Error(`ENET v2 not normalized: ${enet.error}`);
  // Retain frames and unknown symbols as observations, but withhold their pin comparison.
  const ng=group(native.components,designator),eg=group(enet.graph.components,c=>c.props.Designator||null),rows:CorrespondenceRow[]=[];
  for(const name of new Set([...ng.known.keys(),...eg.known.keys()])){
    const ns=ng.known.get(name)??[],es=eg.known.get(name)??[],unique=ns.length===1&&es.length===1;
    const eligible=unique&&ns[0]!.symbol_resolution==='resolved'&&ns[0]!.symbol_doc_type===2;
    const matched=eligible?pinRows(ns[0]!,es[0]!):{pins:[],unidentified:[]};
    rows.push({designator:name,state:ns.length>1||es.length>1?'ambiguous-designator':!ns.length?'enet-only':!es.length?'native-only':'unique-designator-candidate',native_components:ns,enet_components:es,pins:matched.pins,native_unidentified_pins:matched.unidentified,pin_comparison_state:!unique?'not-unique-component':eligible?'compared':'withheld-native-symbol'});
  }
  for(const c of ng.missing)rows.push({designator:null,state:'missing-designator',native_components:[c],enet_components:[],pins:[],native_unidentified_pins:[],pin_comparison_state:'not-unique-component'});
  for(const c of eg.missing)rows.push({designator:null,state:'missing-designator',native_components:[],enet_components:[c],pins:[],native_unidentified_pins:[],pin_comparison_state:'not-unique-component'});
  return {schema_version:1,kind:'jlceda-native-enet-correspondence',native_source_sha256:native.source_sha256,enet_source_sha256:enet.source_sha256,rows,
    unresolved_native_attributes:native.unresolved_instance_attributes,
    summary:{native_components:native.components.length,enet_components:enet.graph.components.length,unique_component_candidates:rows.filter(r=>r.state==='unique-designator-candidate').length,ambiguous_designators:rows.filter(r=>r.state==='ambiguous-designator').length,nc_net_conflicts:rows.flatMap(r=>r.pins).filter(p=>p.nc_net_conflict).length},
    project_synchronization:'unknown',native_network_membership:'unknown',engineering_verification:'not-run',design_use:'not-authorized'};
}
