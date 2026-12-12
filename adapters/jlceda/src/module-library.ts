import {bindSourceModuleNetlist} from './source-module-netlist.js';
import {matchEnetLibrary} from './library-lookup.js';
import {compileModuleConnectivity} from './module-connectivity.js';
import {prepareModuleLibraryInputs} from './library-observation.js';
import {compareModulePads} from './module-pads.js';

type Source=Parameters<typeof bindSourceModuleNetlist>;
type Placement={sourceComponentId:string;id:string;ref:string};

/** Keep source atom IDs, ENET pointers and library pin IDs in separate namespaces. */
export async function compileLibraryModule(project:Source[0],page:string,endpoints:unknown,
 bytes:Buffer,placements:Placement[],context:{projectId:string;documentId:string},
 api:NonNullable<Parameters<typeof matchEnetLibrary>[2]>,profile:Source[5]='strict-v1'){
 const targets=structuredClone(placements),destination=structuredClone(context);
 if(!Array.isArray(targets)||!targets.length||targets.length>2048||targets.some(t=>!t||
  Object.keys(t).sort().join(',')!=='id,ref,sourceComponentId'||typeof t.id!=='string'||!t.id||
  typeof t.ref!=='string'||!(/^[A-Za-z]+[1-9][0-9]*$/).test(t.ref)||typeof t.sourceComponentId!=='string')||
  (['id','ref','sourceComponentId'] as const).some(k=>new Set(targets.map(t=>t[k])).size!==targets.length))
  throw new Error('Distinct module placements required');
 const source=bindSourceModuleNetlist(project,page,endpoints,targets.map(t=>t.sourceComponentId),bytes,profile);
 const ids=source.selections.map(s=>{
  if(!s.export_component_id)throw new Error('Unresolved source component');
  return s.export_component_id;
 });
 if(source.summary.name_disagreements||source.pin_mappings.some(p=>!p.export_pin||p.name_comparison==='different-source-claims'))
  throw new Error('Incomplete or conflicting source pins');
 if(source.export_subgraph.unconnected_pins.length)throw new Error('Explicit open-pin disposition required');
 const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
 const report=await matchEnetLibrary(text,ids,api,profile);
 if(report.source_sha256!==source.export_source.sha256)throw new Error('Different ENET revision');
 const links:Array<{sourceComponentId:string;sourcePinId:string;exportPin:{sha256:string;pointer:string};
  targetComponentId:string;deviceUuid:string;libraryUuid:string;targetPinId:string}>=[];
 const bindings=targets.map(t=>{
  const uid=source.selections.find(s=>s.component_id===t.sourceComponentId)!.export_component_id;
  const c=report.components.find(x=>x.id===uid);
  if(!c?.target||!c.query)throw new Error('No complete library match for '+t.sourceComponentId);
  const {deviceUuid,libraryUuid,pins:matched}=c.target;
  const mapped=source.pin_mappings.filter(p=>p.component_id===t.sourceComponentId);
  if(mapped.length!==matched.length)throw new Error('Source and library pin counts differ');
  const pins=mapped.map(p=>{
   const exp=p.export_pin!;
   const hit=matched.find(m=>m.source_pointer===exp.source.pointer);
   if(!hit||exp.source.sha256!==report.source_sha256)throw new Error('Missing ENET pin link');
   links.push({sourceComponentId:t.sourceComponentId,sourcePinId:p.pin_id,exportPin:exp.source,
    targetComponentId:t.id,deviceUuid,libraryUuid,targetPinId:hit.pinId});
   return {sourcePinId:p.pin_id,number:exp.number,name:exp.name};
  });
  return {...t,deviceUuid,libraryUuid,pins,evidence:`${report.source_sha256}#${c.source_pointer} ${c.query.supplierId}`};
 });
 const candidate=compileModuleConnectivity(source,bindings,destination);
 const inputs=prepareModuleLibraryInputs(candidate,report.observations.map(o=>o.inventory!));
 if(inputs.components.some(c=>c.state!=='inventory-matched-candidate'))throw new Error('Unusable library geometry');
 const padChecks=bindings.map(t=>{
  const binding=source.selections.find(s=>s.component_id===t.sourceComponentId)!.binding!;
  const inventory=inputs.observations.find(o=>o.request.deviceUuid===t.deviceUuid&&o.request.libraryUuid===t.libraryUuid)!;
  return {sourceComponentId:t.sourceComponentId,targetComponentId:t.id,...compareModulePads(binding,inventory)};
 });
 return {candidate,inputs,links,report,padChecks,host_write:report.host_write};
}
