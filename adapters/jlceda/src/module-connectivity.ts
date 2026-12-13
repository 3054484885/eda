/** Compile an in-process source projection into canonical 1.4 connectivity.
 * Target bindings are explicit caller claims, never inferred from source UUIDs.
 * The result is an offline candidate, not an authorized host mutation.
 */
import type {bindSourceModuleNetlist} from './source-module-netlist.js';
import {prepareModulePorts} from './source-module-ports.js';

type Observation=ReturnType<typeof bindSourceModuleNetlist>;
type Binding={sourceComponentId:string;id:string;ref:string;deviceUuid:string;libraryUuid:string;
 evidence:string;pins:Array<{sourcePinId:string;number:string;name:string;disposition?:'unconnected'|'nc';evidence?:string}>};
const object=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v);
function text(v:unknown):v is string {
 return typeof v==='string'&&v.length>0&&v.length<=4096&&!/[\u0000-\u001f\ud800-\udfff]/u.test(v);
}
function keys(v:Record<string,unknown>,required:string[],optional:string[]=[]){
 if(required.some(k=>!Object.hasOwn(v,k))||Object.keys(v).some(k=>![...required,...optional].includes(k)))throw new Error('Invalid binding fields');
}
function parseBindings(value:unknown):Binding[]{
 if(!Array.isArray(value)||!value.length||value.length>2048)throw new Error('Explicit target bindings required');
 return value.map(v=>{
  if(!object(v))throw new Error('Invalid target binding');
  keys(v,['sourceComponentId','id','ref','deviceUuid','libraryUuid','evidence','pins']);
  for(const k of ['sourceComponentId','id','ref','evidence'])if(!text(v[k]))throw new Error('Invalid target identity/evidence');
  if(!/^[A-Za-z]+[1-9][0-9]*$/.test(v.ref as string))throw new Error('Only classic designators supported');
  // Project-local devices observed in 4.1.128 have exact 16-hex IDs; online
  // library devices may use 32. Preserve the identity, never pad or truncate it.
  if(typeof v.deviceUuid!=='string'||!/^(?:[0-9a-f]{16}|[0-9a-f]{32})$/i.test(v.deviceUuid)||
     typeof v.libraryUuid!=='string'||!/^[0-9a-f]{32}$/i.test(v.libraryUuid))throw new Error('Explicit target library UUIDs required');
  if(!Array.isArray(v.pins)||!v.pins.length||v.pins.length>4096)throw new Error('Complete target pin inventory required');
  for(const p of v.pins){
   if(!object(p))throw new Error('Invalid target pin');
   keys(p,['sourcePinId','number','name'],['disposition','evidence']);
   if(!text(p.sourcePinId)||!text(p.number)||typeof p.name!=='string'||(p.name!==''&&!text(p.name)))throw new Error('Invalid target pin identity/name');
   if(Object.hasOwn(p,'disposition')){
    if(!['nc','unconnected'].includes(p.disposition as string)||!text(p.evidence))throw new Error('Explicit open-pin disposition evidence required');
   }else if(Object.hasOwn(p,'evidence'))throw new Error('Pin evidence without disposition');
  }
  return structuredClone(v) as unknown as Binding;
 });
}

export function compileModuleConnectivity(observation:Observation,targetBindings:unknown,targetContext:unknown){
 if(!object(targetContext))throw new Error('Explicit target document context required');
 keys(targetContext,['projectId','documentId']);
 if(!text(targetContext.projectId)||!text(targetContext.documentId))throw new Error('Explicit target document context required');
 const bindings=parseBindings(targetBindings),ports=prepareModulePorts(observation);
 if(observation.summary.unresolved_components||observation.summary.mapped_components!==observation.selections.length||
    observation.summary.selected_source_pins!==observation.summary.mapped_pins||ports.summary.partially_mapped_nets||
    ports.summary.unmapped_unconnected_export_pins||observation.summary.name_disagreements||
    observation.pin_mappings.some(p=>p.name_comparison==='different-source-claims'))throw new Error('Source projection incomplete or conflicting');
 if(bindings.length!==observation.selections.length)throw new Error('Target inventory does not cover selection');
 const unique=(items:string[],what:string)=>{if(new Set(items).size!==items.length)throw new Error('Duplicate '+what);};
 unique(bindings.map(b=>b.id),'target component');unique(bindings.map(b=>b.ref),'target reference');
 unique(bindings.map(b=>b.sourceComponentId),'source component');
 const pinTargets=new Map<string,{componentId:string;number:string}>();
 const components=bindings.map(b=>{
  const selected=observation.selections.find(s=>s.component_id===b.sourceComponentId);
  if(!selected?.export_component_id)throw new Error('Unknown source component');
  const sourcePins=observation.pin_mappings.filter(p=>p.component_id===b.sourceComponentId);
  if(b.pins.length!==sourcePins.length)throw new Error('Target pin inventory mismatch');
  unique(b.pins.map(p=>p.number),'target pin');unique(b.pins.map(p=>p.sourcePinId),'source pin');
  const pins=b.pins.map(p=>{
   const source=sourcePins.find(s=>s.pin_id===p.sourcePinId);
   if(!source?.export_pin)throw new Error('Unknown source pin');
   const exp=source.export_pin;
   // No unproved equivalence for renamed/renumbered physical pins in this version.
   if(p.number!==exp.number||p.name!==exp.name)throw new Error('Target pin identity disagrees with export');
   if(exp.net!==''&&p.disposition!==undefined)throw new Error('Connected pin cannot have open disposition');
   if(exp.net===''&&p.disposition===undefined)throw new Error('Unknown NC intent requires explicit disposition');
   pinTargets.set(JSON.stringify([selected.export_component_id,exp.number]),{componentId:b.id,number:p.number});
   return {number:p.number,...(p.name?{name:p.name}:{}),...(p.disposition==='nc'?{noConnected:true}:p.disposition==='unconnected'?{connectionState:'unconnected'}:{})};
  });
  return {id:b.id,ref:b.ref,device:{deviceUuid:b.deviceUuid,libraryUuid:b.libraryUuid},pins};
 });
 const nets=ports.nets.map(n=>({id:n.id,name:n.name}));
 const connections=ports.nets.flatMap(n=>n.selected_pins.map(p=>{
  const target=pinTargets.get(JSON.stringify([p.export_ref.component_id,p.export_ref.pin_id]));
  if(!target)throw new Error('Export pin has no target');
  return {componentId:target.componentId,pinNumber:target.number,netId:n.id,kind:'pin_net'};
 }));
 unique(connections.map(c=>JSON.stringify([c.componentId,c.pinNumber])),'pin connection');
 // Every mapped nonempty export pin must occur once; no silent partial subnet.
 if(connections.length!==observation.pin_mappings.filter(p=>p.export_pin?.net!=='').length)throw new Error('Incomplete net membership');
 return {schema_version:1,kind:'jlceda-module-connectivity-candidate',
  connectivity:{schemaVersion:'1.4',projectId:targetContext.projectId,documentId:targetContext.documentId,components,nets,connections},
  provenance:{export_source:structuredClone(observation.export_source),selection:structuredClone(observation.module.selection),
   bindings,source_pins:structuredClone(observation.pin_mappings),
   boundary_ports:ports.nets.filter(n=>n.external_pins.length).map(n=>({netId:n.id,name:n.name,external_pins:structuredClone(n.external_pins)}))},
  generation:{state:'offline-candidate',host_write:'not-authorized-by-this-result',
   blockers:[...new Set([...ports.generation.blockers.filter(b=>b!=='unresolved-nc-intent'),
    'target-bindings-caller-declared-not-host-verified','target-pin-inventory-completeness-not-host-verified',
    'target-electrical-and-package-equivalence-not-verified'])]},
  limits:['Canonical connectivity only; no target instance IDs, geometry, routes, placement, ERC, PCB or persistence acceptance.',
   'Bindings and NC dispositions are caller claims with evidence locators, not human review or authenticated host measurements.',
   'Net names preserve exact export spelling and local scope. External members are retained as boundary evidence, never fabricated as placed components.',
   'Input observation is a typed in-process result of bindSourceModuleNetlist, not a validated serialized report.']};
}
