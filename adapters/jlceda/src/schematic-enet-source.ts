/** Bind explicit drawing geometry to exact exported topology; no symbol inference or authority store. */
import {normalizeEnet, type EnetComponent} from './enet.js';
import {validateSchematicSourcePlan, type SchematicSourcePlan} from './schematic-source.js';
import {inspectNativeSchematic} from './native-schematic-inventory.js';
import {resolveNativeEnetSchematicSourceV2} from './schematic-enet-source-v2.js';
import type {EnetV2Component,EnetV2PinRef} from './enet-v2.js';

type Obj=Record<string,unknown>;
export interface EnetSchematicEvidence {
  source_sha256:string;
  profile_id:string;
  components:{source:EnetComponent|EnetV2Component;target_component:string;designator_property:string;value_property:string}[];
  nets:{name:string;source_pointers:string[]}[];
  source_authentication:'not-performed';
  geometry_origin:'caller-declared';
  pin_electrical_types:'caller-declared-not-source-verified'|'native-symbol-label-matched-not-electrically-verified'|'native-selected-and-caller-boundary-labels-not-electrically-verified';
  engineering_verification:'not-run';
  native_schematic?:NativeSchematicEvidence;
  boundary_ports?:{net:string;target_component:string;target_pin:string;external_peers:EnetV2PinRef[]}[];
  pin_name_evidence?:{target_component:string;pin:string;enet_state:'matched'|'unreported';native_state:'label-matched'}[];
}
type NativeInventory=ReturnType<typeof inspectNativeSchematic>;
export interface NativeSchematicEvidence {
  source_sha256:string;
  profile_id:string;
  components:{source:NativeInventory['components'][number];target_component:string}[];
  network_membership:'unknown';
  cross_source_project_identity:'not-authenticated';
  cross_source_topology:'not-verified';
  source_authentication:'not-performed';
  engineering_verification:'not-run';
}
function exact(value:unknown,keys:string[],where:string):Obj {
  if(!value||typeof value!=='object'||Array.isArray(value))throw new Error(`${where}: object required`);
  const o=value as Obj;
  if(Object.keys(o).length!==keys.length||keys.some(k=>!Object.hasOwn(o,k)))throw new Error(`${where}: exact fields required`);
  return o;
}
function text(v:unknown):string {
  if(typeof v!=='string'||!v||v.length>512||v.includes('\0')||[...v].some(c=>c.length===1&&c.charCodeAt(0)>=0xd800&&c.charCodeAt(0)<=0xdfff))throw new Error('Bounded exact source identity required');
  return v;
}
const key=(a:string,b:string)=>JSON.stringify([a,b]);

/** Full selected nets only: boundary peers, blank connections and singleton fragments are not silently dropped. */
export function resolveEnetSchematicSource(value:unknown):{plan:SchematicSourcePlan;evidence:EnetSchematicEvidence} {
  const p=exact(value,['schema_version','kind','source_text','source_sha256','drawing','components'],'enet drawing');
  if(p.schema_version!==1||p.kind!=='jlceda-enet-schematic-plan')throw new Error('Unsupported ENET drawing version/kind');
  if(typeof p.source_text!=='string'||Buffer.byteLength(p.source_text,'utf8')>1024*1024)throw new Error('ENET source must fit 1 MiB UTF8');
  const report=normalizeEnet(p.source_text);
  if(report.state!=='normalized'||!report.graph)throw new Error(`ENET source not normalized: ${report.error}`);
  if(p.source_sha256!==report.source_sha256)throw new Error('ENET source byte hash mismatch');
  const plan=validateSchematicSourcePlan(p.drawing),graph=report.graph;
  if(!Array.isArray(p.components)||p.components.length!==plan.components.length)throw new Error('Every drawing component requires a source binding');
  const sourceIds=new Set<string>(),targetIds=new Set<string>();
  const endpointNets=new Map<string,string>();
  const bindings=p.components.map(value=>{
    const b=exact(value,['source_component','target_component','designator_property','value_property'],'component source binding');
    const sourceId=text(b.source_component),targetId=text(b.target_component);
    const designatorProperty=text(b.designator_property),valueProperty=text(b.value_property);
    const source=graph.components.find(c=>c.id===sourceId),target=plan.components.find(c=>c.id===targetId);
    if(!source||!target||sourceIds.has(sourceId)||targetIds.has(targetId))throw new Error('Unknown or duplicate source/target component binding');
    sourceIds.add(sourceId);targetIds.add(targetId);
    if(!Object.hasOwn(source.props,designatorProperty)||source.props[designatorProperty]!==target.designator)throw new Error('Source designator property mismatch');
    if(!Object.hasOwn(source.props,valueProperty)||source.props[valueProperty]!==target.value)throw new Error('Source value property mismatch');
    const symbol=plan.symbols.find(s=>s.id===target.symbol)!;
    if(source.pins.length!==symbol.pins.length)throw new Error('Source/drawing complete pin inventory mismatch');
    for(const pin of source.pins){
      const drawn=symbol.pins.find(v=>v.number===pin.number);
      if(!drawn||drawn.name!==pin.name)throw new Error('Source pin number/name mismatch');
      if(pin.net==='')throw new Error('Unconnected exported pin unsupported; unknown is not NC');
      endpointNets.set(key(targetId,pin.number),pin.net);
    }
    return {source,target_component:targetId,designator_property:designatorProperty,value_property:valueProperty};
  });
  const touched=graph.nets.filter(n=>n.pins.some(pin=>sourceIds.has(pin.component_id)));
  for(const n of touched)if(n.pins.some(pin=>!sourceIds.has(pin.component_id)))throw new Error('Boundary net has external source peers; closed selection required');
  if(touched.length!==plan.nets.length)throw new Error('Source/drawing net inventory mismatch');
  for(const net of plan.nets){
    const source=touched.find(n=>n.name===net.name);
    if(!source||source.pins.length!==net.pins.length||net.pins.some(pin=>endpointNets.get(key(pin.component,pin.pin))!==net.name))throw new Error('Source/drawing exact net membership mismatch');
  }
  // Fresh normalized objects and validator-created drawing objects do not alias caller input.
  return {plan,evidence:{source_sha256:report.source_sha256,profile_id:report.profile_id,components:bindings,
    nets:touched.map(n=>({name:n.name,source_pointers:n.pins.map(pin=>pin.source_pointer)})),
    source_authentication:'not-performed',geometry_origin:'caller-declared',pin_electrical_types:'caller-declared-not-source-verified',engineering_verification:'not-run'}};
}

export function resolveSchematicSourceInput(value:unknown):{plan:SchematicSourcePlan;evidence:EnetSchematicEvidence|null} {
  if(value&&typeof value==='object'&&(value as Obj).kind==='jlceda-native-enet-schematic-plan'&&(value as Obj).schema_version===2)return resolveNativeEnetSchematicSourceV2(value);
  if(value&&typeof value==='object'&&(value as Obj).kind==='jlceda-native-enet-schematic-plan')return resolveNativeEnetSchematicSource(value);
  if(value&&typeof value==='object'&&(value as Obj).kind==='jlceda-enet-schematic-plan')return resolveEnetSchematicSource(value);
  return {plan:validateSchematicSourcePlan(value),evidence:null};
}

/** Match source symbol labels before the existing ENET/geometry consumer; never infer native connectivity. */
export function resolveNativeEnetSchematicSource(value:unknown):{plan:SchematicSourcePlan;evidence:EnetSchematicEvidence} {
  const p=exact(value,['schema_version','kind','native_source_text','native_source_sha256','enet','components'],'native/ENET drawing');
  if(p.schema_version!==1||p.kind!=='jlceda-native-enet-schematic-plan')throw new Error('Unsupported native/ENET drawing version/kind');
  if(typeof p.native_source_text!=='string')throw new Error('Native source text required');
  const native=inspectNativeSchematic(p.native_source_text);
  if(p.native_source_sha256!==native.source_sha256)throw new Error('Native source byte hash mismatch');
  // Only the established ENET contract is accepted here, not another wrapper or composition.
  const resolved=resolveEnetSchematicSource(p.enet),{plan}=resolved;
  if(!Array.isArray(p.components)||p.components.length!==plan.components.length)throw new Error('Every drawing component requires a native binding');
  const sources=new Set<string>(),targets=new Set<string>();
  const bindings=p.components.map(value=>{
    const b=exact(value,['page_uuid','native_component','target_component'],'native component binding');
    const page=text(b.page_uuid),id=text(b.native_component),targetId=text(b.target_component),sourceKey=key(page,id);
    const source=native.components.find(c=>c.page_uuid===page&&c.id===id),target=plan.components.find(c=>c.id===targetId);
    if(!source||!target||sources.has(sourceKey)||targets.has(targetId))throw new Error('Unknown or duplicate native/target component binding');
    sources.add(sourceKey);targets.add(targetId);
    if(source.symbol_resolution!=='resolved'||source.symbol_doc_type!==2)throw new Error('Native ordinary symbol/part resolution required; frame or unknown is not a circuit component');
    const property=(name:string):string=>{
      const rows=source.attributes.filter(a=>a.key===name);
      if(rows.length!==1||typeof rows[0]!.value!=='string')throw new Error(`Native ${name} must be one explicit string; missing/null is unknown`);
      return rows[0]!.value;
    };
    if(property('Designator')!==target.designator||property('Value')!==target.value)throw new Error('Native designator/value mismatch');
    const symbol=plan.symbols.find(s=>s.id===target.symbol)!;
    if(source.pins.length!==symbol.pins.length)throw new Error('Native/drawing complete pin inventory mismatch');
    const numbers=new Set<string>();
    for(const pin of source.pins){
      const number=pin.number,name=pin.name,type=pin.electrical_type;
      if(number.state!=='string'||name.state!=='string'||type.state!=='string'||typeof number.value!=='string'||typeof name.value!=='string'||typeof type.value!=='string')throw new Error('Native pin identity/type missing/null/unknown');
      if(numbers.has(number.value))throw new Error('Duplicate native pin number');numbers.add(number.value);
      const drawn=symbol.pins.find(v=>v.number===number.value);
      if(!drawn||drawn.name!==name.value||drawn.electrical_type!==type.value)throw new Error('Native pin number/name/electrical label mismatch');
    }
    return {source,target_component:targetId};
  });
  return {plan,evidence:{...resolved.evidence,pin_electrical_types:'native-symbol-label-matched-not-electrically-verified',
    native_schematic:{source_sha256:native.source_sha256,profile_id:native.profile_id,components:bindings,
      network_membership:'unknown',cross_source_project_identity:'not-authenticated',cross_source_topology:'not-verified',
      source_authentication:'not-performed',engineering_verification:'not-run'}}};
}
