import {normalizeEnet} from './enet.js';
import {normalizeEnetV2} from './enet-v2.js';
import type {SourceEnetProfile} from './source-netlist.js';
import {readLibraryHost,validateLibraryObservation} from './library-observation.js';

type Query={supplierId:string;manufacturerId:string};
type Api=NonNullable<Parameters<typeof readLibraryHost>[1]> & {
 lib_Device?:{getByLcscIds?:(ids:string[],library:undefined,multi:boolean)=>Promise<unknown>};
};
declare const eda:Api;

export function planLibraryLookup(source:string,profile:SourceEnetProfile='strict-v1'){
 if(profile!=='strict-v1'&&profile!=='observed-v2')throw new Error('Unsupported ENET profile');
 const report=profile==='observed-v2'?normalizeEnetV2(source):normalizeEnet(source);
 if(!report.graph||report.state!=='normalized')throw new Error('Normalized ENET required');
 const groups=new Map<string,Set<string>>();
 for(const {props:p} of report.graph.components){
  const code=p['Supplier Part'],mpn=p['Manufacturer Part'];
  if(p.Supplier!=='LCSC'||!code)continue;
  if(!groups.has(code))groups.set(code,new Set());
  if(mpn)groups.get(code)!.add(mpn);
 }
 const components=report.graph.components.map(({id,source_pointer,props:p,pins})=>{
  const code=p['Supplier Part'],mpn=p['Manufacturer Part'];
  const reason=p.Supplier!=='LCSC'?'supplier-unresolved':!code||!/^C[1-9][0-9]{0,15}$/.test(code)?'invalid-code':
   !mpn||mpn.trim()!==mpn||mpn.length>256||/[\u0000-\u001f]/u.test(mpn)?'invalid-mpn':
   groups.get(code)!.size!==1?'conflicting-mpn':null;
  return {id,source_pointer,reason,query:reason?null:{supplierId:code!,manufacturerId:mpn!},
   pins:pins.map(({id,source_pointer,number,name,net,intentional_nc})=>({id,source_pointer,number,name,net,intentional_nc}))};
 });
 const queries=[...new Map(components.flatMap(c=>c.query?[[c.query.supplierId,c.query] as const]:[])).values()];
 return {source_sha256:report.source_sha256,components,queries};
}

// Serialized for the professional host; query data is passed separately from the script.
export async function lookupLibraryHost(query:Query,api:Api=eda){
 if(!query||Object.keys(query).sort().join(',')!=='manufacturerId,supplierId'||
    typeof query.supplierId!=='string'||!/^C[1-9][0-9]{0,15}$/.test(query.supplierId)||
    typeof query.manufacturerId!=='string'||!query.manufacturerId||query.manufacturerId.length>256||
    query.manufacturerId.trim()!==query.manufacturerId||/[\u0000-\u001f]/u.test(query.manufacturerId))throw new Error('Invalid exact lookup');
 const {supplierId,manufacturerId}=query,device=api.lib_Device;
 const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
 const id=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
 if(typeof device?.getByLcscIds!=='function'||typeof device.get!=='function')throw new Error('Library lookup unavailable');
 const results=await device.getByLcscIds([supplierId],undefined,true);
 if(!Array.isArray(results)||results.length>32)throw new Error('Invalid or oversized library result');
 const matches=[],seen=new Set<string>();
 for(const row of results){
  if(!object(row)||!id(row.uuid)||!id(row.libraryUuid))throw new Error('Invalid library result identity');
  const {uuid,libraryUuid}=row,key=JSON.stringify([uuid,libraryUuid]);
  if(seen.has(key))throw new Error('Duplicate library result');
  seen.add(key);
  const full=await device.get(uuid,libraryUuid);
  if(!object(full)||full.uuid!==uuid||full.libraryUuid!==libraryUuid||full.libraryType!=='3'||!object(full.property))
   throw new Error('Incomplete device read');
  const p=full.property;
  if(p.supplier!=='LCSC'||p.supplierId!==supplierId||typeof p.manufacturerId!=='string'||!p.manufacturerId.trim())
   throw new Error('Inconsistent or missing supplier identity');
  if(p.manufacturerId!==manufacturerId)continue;
  const parts=full.subPartNames;
  if(!Array.isArray(parts)||parts.length>32||parts.some(x=>typeof x!=='string'||!x||x.length>4096||/[\u0000-\u001f]/u.test(x))||new Set(parts).size!==parts.length)
   throw new Error('Invalid device part list');
  matches.push({deviceUuid:uuid,libraryUuid,subParts:[...parts] as string[]});
 }
 return {query:{supplierId,manufacturerId},examined:results.length,matches,
  state:matches.length===1?'unique-candidate':matches.length?'ambiguous':'no-exact-match'};
}
export const LOOKUP_SOURCE=`return await (${lookupLibraryHost.toString()})(__CLI__.args);`;

export async function observeExactLibrary(query:Query,api:Api=eda){
 const lookup=await lookupLibraryHost(query,api);
 const host_write='not-authorized-by-this-result';
 if(lookup.matches.length!==1)return {lookup,inventory:null,host_write};
 const request=lookup.matches[0]!;
 const capture=await readLibraryHost(request,api);
 const inventory=validateLibraryObservation(capture,request);
 const device=capture.before.device;
 const data=device.state==='value'?device.value as {property:Record<string,unknown>}:undefined;
 if(!data||data.property.supplier!=='LCSC'||data.property.supplierId!==lookup.query.supplierId||
    data.property.manufacturerId!==lookup.query.manufacturerId)throw new Error('Device changed after exact lookup');
 return {lookup,inventory,host_write};
}

export function compareEnetPins(pins:ReturnType<typeof planLibraryLookup>['components'][number]['pins'],
 symbol:Array<{number:string;name:string;pinId:string}>){
 const reasons:string[]=[];
 const target=new Map(symbol.map(p=>[p.number,p]));
 if(!pins.length||new Set(pins.map(p=>p.number)).size!==pins.length||target.size!==symbol.length||
    target.size!==pins.length||new Set(symbol.map(p=>p.pinId)).size!==symbol.length||symbol.some(p=>!p.pinId.trim()))
  reasons.push('incomplete-or-duplicate-pin-inventory');
 for(const p of pins){
  if(!p.number.trim()||!p.name.trim()||target.get(p.number)?.name!==p.name)reasons.push('pin-identity-mismatch:'+p.source_pointer);
 }
 return {reasons,mapping:reasons.length?null:pins.map(p=>({source_pointer:p.source_pointer,pinId:target.get(p.number)!.pinId}))};
}

/** Resolve selected ENET instances serially. A shared query does not imply shared pin evidence. */
export async function matchEnetLibrary(source:string,selection:string[],api:Api=eda,profile:SourceEnetProfile='strict-v1'){
 const plan=planLibraryLookup(source,profile);
 const ids=new Set(selection);
 const selected=plan.components.filter(c=>ids.has(c.id));
 if(!Array.isArray(selection)||!ids.size||ids.size!==selection.length||selected.length!==ids.size||ids.size>2048)
  throw new Error('Expected distinct known ENET component IDs');
 const reads=new Map<string,Awaited<ReturnType<typeof observeExactLibrary>>>();
 for(const {query} of selected){
  if(query&&!reads.has(query.supplierId))reads.set(query.supplierId,await observeExactLibrary(query,api));
 }
 const components=selected.map(c=>{
  const result=c.query?reads.get(c.query.supplierId):undefined;
  const inventory=result?.inventory;
  const {reasons,mapping}=!inventory?{reasons:[c.reason??result?.lookup.state??'missing-observation'],mapping:null}:
   inventory.request.subParts.length?{reasons:['multipart-placement-binding-not-supported'],mapping:null}:compareEnetPins(c.pins,inventory.pins);
  const matched=inventory&&mapping;
  return {...c,state:matched?'inventory-matched-candidate':'unavailable',reasons,
   target:matched?{...inventory.request,pins:mapping}:null,
   open_pins:c.pins.filter(p=>p.net==='').map(p=>p.source_pointer),blockers:inventory?.blockers??[]};
 });
 return {schema_version:1,kind:'jlceda-enet-library-candidates',source_sha256:plan.source_sha256,
  components,observations:[...reads.values()],host_write:'not-authorized-by-this-result'};
}
