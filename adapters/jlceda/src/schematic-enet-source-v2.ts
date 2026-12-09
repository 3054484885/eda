/** Explicit native/observed ENET module drawing. Boundary ports are declarations, not external circuitry. */
import {inspectNativeSchematicV2} from './native-schematic-inventory-v2.js';
import {normalizeEnetV2} from './enet-v2.js';
import {validateSchematicSourcePlan,type SchematicSourcePlan} from './schematic-source.js';
import type {EnetSchematicEvidence} from './schematic-enet-source.js';

type Obj=Record<string,unknown>;
function check(value:unknown,message:string):asserts value {if(!value)throw new Error(message);}
function exact(value:unknown,keys:string[],where:string):Obj {
  check(value!==null&&typeof value==='object'&&!Array.isArray(value),`${where}: object required`);
  const o=value as Obj;check(Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k)),`${where}: exact fields required`);return o;
}
function text(v:unknown):string {
  check(typeof v==='string'&&v.length>0&&v.length<=512&&!v.includes('\0')&&![...v].some(c=>c.length===1&&c.charCodeAt(0)>=0xd800&&c.charCodeAt(0)<=0xdfff),'Bounded exact v2 identity required');return v;
}
const key=(...values:string[])=>JSON.stringify(values);
const sorted=(values:string[])=>[...values].sort();
function equalSet(a:string[],b:string[]):boolean{return new Set(a).size===a.length&&new Set(b).size===b.length&&JSON.stringify(sorted(a))===JSON.stringify(sorted(b));}

export function resolveNativeEnetSchematicSourceV2(value:unknown):{plan:SchematicSourcePlan;evidence:EnetSchematicEvidence} {
  const p=exact(value,['schema_version','kind','native_source_text','native_source_sha256','enet','components','boundary_ports'],'native/ENET v2 drawing');
  check(p.schema_version===2&&p.kind==='jlceda-native-enet-schematic-plan','Unsupported native/ENET v2 kind/version');
  check(typeof p.native_source_text==='string','Native source text required');
  const native=inspectNativeSchematicV2(p.native_source_text);
  check(p.native_source_sha256===native.source_sha256,'Native source byte hash mismatch');
  check(native.unresolved_instance_attributes.length===0,'Unresolved native instance attributes require interpretation before drawing');
  const e=exact(p.enet,['schema_version','kind','source_text','source_sha256','drawing','components'],'observed ENET drawing');
  check(e.schema_version===2&&e.kind==='jlceda-enet-schematic-plan'&&typeof e.source_text==='string','Explicit ENET v2 drawing required');
  const report=normalizeEnetV2(e.source_text);
  check(report.state==='normalized'&&report.graph,`ENET v2 not normalized: ${report.error}`);
  check(e.source_sha256===report.source_sha256,'ENET source byte hash mismatch');
  const plan=validateSchematicSourcePlan(e.drawing),graph=report.graph;
  check(Array.isArray(e.components)&&e.components.length>0&&e.components.length<=plan.components.length,'Explicit selected component bindings required');
  const sourceIds=new Set<string>(),targetIds=new Set<string>(),endpoints=new Map<string,string>();
  const pinNames:NonNullable<EnetSchematicEvidence['pin_name_evidence']>=[];
  const bindings=e.components.map(value=>{
    const b=exact(value,['source_component','target_component','designator_property','value_property'],'ENET component binding');
    const sourceId=text(b.source_component),targetId=text(b.target_component),designatorProperty=text(b.designator_property),valueProperty=text(b.value_property);
    const source=graph.components.find(c=>c.id===sourceId),target=plan.components.find(c=>c.id===targetId);
    check(source&&target&&!sourceIds.has(sourceId)&&!targetIds.has(targetId),'Unknown or duplicate ENET/drawing binding');
    sourceIds.add(sourceId);targetIds.add(targetId);
    check(Object.hasOwn(source.props,designatorProperty)&&source.props[designatorProperty]===target.designator,'Source designator property mismatch');
    check(Object.hasOwn(source.props,valueProperty)&&source.props[valueProperty]===target.value,'Source value property mismatch');
    const symbol=plan.symbols.find(s=>s.id===target.symbol)!;
    check(source.pins.length===symbol.pins.length,'ENET/drawing complete pin inventory mismatch');
    for(const pin of source.pins){
      const drawn=symbol.pins.find(p=>p.number===pin.number);
      check(drawn&&(pin.name===''||drawn.name===pin.name),'Reported ENET pin number/name mismatch');
      check(pin.net!=='','Unconnected exported pin unsupported; unknown is not NC');
      endpoints.set(key(targetId,pin.number),pin.net);
      pinNames.push({target_component:targetId,pin:pin.number,enet_state:pin.name===''?'unreported':'matched',native_state:'label-matched'});
    }
    return {source,target_component:targetId,designator_property:designatorProperty,value_property:valueProperty};
  });
  check(Array.isArray(p.components)&&p.components.length===bindings.length,'Every selected component requires a native binding');
  const nativeIds=new Set<string>(),nativeTargets=new Set<string>();
  const nativeBindings=p.components.map(value=>{
    const b=exact(value,['page_uuid','native_component','target_component'],'native component binding');
    const page=text(b.page_uuid),id=text(b.native_component),targetId=text(b.target_component);
    const source=native.components.find(c=>c.page_uuid===page&&c.id===id),target=plan.components.find(c=>c.id===targetId),bound=bindings.find(c=>c.target_component===targetId);
    check(source&&target&&bound&&!nativeIds.has(key(page,id))&&!nativeTargets.has(targetId),'Unknown or duplicate native/selected binding');
    nativeIds.add(key(page,id));nativeTargets.add(targetId);
    check(source.symbol_resolution==='resolved'&&source.symbol_doc_type===2,'Resolved ordinary native symbol required');
    const property=(name:string):string=>{const a=source.attributes.filter(a=>a.key===name);check(a.length===1&&a[0]!.value_state==='present'&&typeof a[0]!.value==='string',`Native ${name} explicit identity required`);return a[0]!.value;};
    check(property('Unique ID')===bound.source.id&&property('Designator')===target.designator,'Native Unique ID/designator differs from explicit ENET binding');
    check(Object.hasOwn(bound.source.props,'Symbol')&&bound.source.props.Symbol===source.symbol_uuid,'Native/ENET exact symbol identity required');
    const symbol=plan.symbols.find(s=>s.id===target.symbol)!;
    check(source.pins.length===symbol.pins.length,'Native/drawing complete pin inventory mismatch');
    const seen=new Set<string>();
    for(const pin of source.pins){
      check(pin.number.state==='string'&&pin.name.state==='string'&&pin.electrical_type.state==='string','Native pin number/name/type unknown');
      const number=text(pin.number.value),name=text(pin.name.value),type=text(pin.electrical_type.value);
      check(!seen.has(number),'Duplicate native pin number');seen.add(number);
      const drawn=symbol.pins.find(p=>p.number===number);
      check(drawn&&drawn.name===name&&drawn.electrical_type===type,'Native pin number/name/electrical label mismatch');
      const instances=source.instance_pins.filter(i=>i.id===pin.id);
      check(!pin.attributes.some(a=>a.key==='NO_CONNECT')&&!instances.some(i=>i.instance_attributes.some(a=>a.key==='NO_CONNECT')),'Native NC interpretation required before connected drawing');
      check(!instances.some(i=>i.overlapping_attribute_keys.some(k=>['Pin Number','Pin Name','Pin Type'].includes(k))),'Native pin field override interpretation required');
    }
    return {source,target_component:targetId};
  });
  const touched=graph.nets.filter(n=>n.pins.some(p=>sourceIds.has(p.component_id)));
  check(Array.isArray(p.boundary_ports)&&p.boundary_ports.length<=256,'Explicit boundary ports required');
  const portNets=new Set<string>();
  const ports=p.boundary_ports.map(value=>{
    const b=exact(value,['net','target_component','target_pin','external_peers'],'boundary port');
    const net=text(b.net),targetId=text(b.target_component),pin=text(b.target_pin),source=touched.find(n=>n.name===net);
    check(source&&!portNets.has(net),'Unknown or duplicate boundary net');portNets.add(net);
    const external=source.pins.filter(p=>!sourceIds.has(p.component_id));check(external.length>0,'Port requires actual external peers');
    check(Array.isArray(b.external_peers),'Explicit full external peer list required');
    const peers=b.external_peers.map(value=>{const ref=exact(value,['component_id','pin_id'],'external peer');return key(text(ref.component_id),text(ref.pin_id));});
    check(equalSet(peers,external.map(p=>key(p.component_id,p.pin_id))),'Boundary peer inventory differs from source');
    const target=plan.components.find(c=>c.id===targetId);check(target&&!targetIds.has(targetId),'Unknown or reused boundary target');targetIds.add(targetId);
    const symbol=plan.symbols.find(s=>s.id===target.symbol)!;
    check(symbol.pins.length===1&&symbol.pins[0]!.number===pin&&symbol.pins[0]!.electrical_type==='Terminator','Boundary target must be one explicit Terminator pin');
    endpoints.set(key(targetId,pin),net);
    return {net,target_component:targetId,target_pin:pin,external_peers:external};
  });
  check(targetIds.size===plan.components.length,'Every drawn component requires source or boundary provenance');
  check(equalSet([...portNets],touched.filter(n=>n.pins.some(p=>!sourceIds.has(p.component_id))).map(n=>n.name)),'Every boundary net requires an explicit port');
  check(touched.length===plan.nets.length,'Source/drawing net inventory mismatch');
  for(const net of plan.nets){
    const expected=[...endpoints].filter(([,name])=>name===net.name).map(([endpoint])=>endpoint);
    check(touched.some(n=>n.name===net.name)&&equalSet(expected,net.pins.map(p=>key(p.component,p.pin))),'Source/drawing exact net membership mismatch');
  }
  return {plan,evidence:{source_sha256:report.source_sha256,profile_id:report.profile_id,components:bindings,
    nets:touched.map(n=>({name:n.name,source_pointers:n.pins.map(p=>p.source_pointer)})),
    boundary_ports:ports,pin_name_evidence:pinNames,source_authentication:'not-performed',geometry_origin:'caller-declared',
    pin_electrical_types:'native-selected-and-caller-boundary-labels-not-electrically-verified',engineering_verification:'not-run',
    native_schematic:{source_sha256:native.source_sha256,profile_id:native.profile_id,components:nativeBindings,network_membership:'unknown',cross_source_project_identity:'not-authenticated',cross_source_topology:'not-verified',source_authentication:'not-performed',engineering_verification:'not-run'}}};
}
