/** Resolve a missing canvas library namespace from exact ENET supplier identity.
 * The result is a candidate only; it never mutates the observed canvas object. */
export type LibraryResolutionQuery = {supplierId:string; manufacturerId:string};
export type LibraryResolutionExpected = {device_uuid:string;symbol_uuid:string;footprint_uuid:string};
export type LibraryResolution = {
 state:'resolved-candidate'|'unresolved'|'ambiguous';
 query:LibraryResolutionQuery|null;
 resolved_library_uuid:string|null;
 source_device_uuid:string|null;
 device_uuid:string|null;
 symbol_uuid:string|null;
 footprint_uuid:string|null;
 source:'enet-exact-lcsc-lookup';
 reason:string|null;
 examined_count:number;
 device_match_count:number;
 library_match_count:number;
};
type Obj=Record<string,unknown>;
type Api={
 lib_Device?: {
  getByLcscIds?:(ids:string[],library:undefined,multi:boolean)=>Promise<unknown>;
  get?:(deviceUuid:string,libraryUuid:string)=>Promise<unknown>;
 };
};
export async function resolveMissingCanvasLibrary(
 props:Obj|undefined, expected:LibraryResolutionExpected, api:Api,
):Promise<LibraryResolution>{
 const object=(v:unknown):v is Obj=>!!v&&typeof v==='object'&&!Array.isArray(v);
const identity=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}(?![\s\S])/u.test(v);
const unresolved=(query:LibraryResolutionQuery|null,reason:string):LibraryResolution=>({
 state:'unresolved',query,resolved_library_uuid:null,source_device_uuid:null,device_uuid:null,symbol_uuid:null,footprint_uuid:null,
 source:'enet-exact-lcsc-lookup',reason,examined_count:0,device_match_count:0,library_match_count:0,
});
 const supplier=props?.Supplier, supplierId=props?.['Supplier Part'], manufacturerId=props?.['Manufacturer Part'];
 if(supplier!=='LCSC'||typeof supplierId!=='string'||!/^C[1-9][0-9]{0,15}(?![\s\S])/u.test(supplierId)||
    typeof manufacturerId!=='string'||!manufacturerId||manufacturerId!==manufacturerId.trim()||
    manufacturerId.length>256||/[\u0000-\u001f]/u.test(manufacturerId))
  return unresolved(null,'missing-or-invalid-exact-lcsc-query');
 const query={supplierId,manufacturerId};
 const device=api.lib_Device;
 if(typeof device?.getByLcscIds!=='function'||typeof device.get!=='function')
  return unresolved(query,'library-query-api-unavailable');
 let rows: unknown;
 try { rows=await device.getByLcscIds([supplierId],undefined,true); }
 catch { return unresolved(query,'library-query-failed'); }
 if(!Array.isArray(rows)||rows.length>32)return unresolved(query,'library-query-result-invalid');
 const candidates:{device_uuid:string;library_uuid:string;symbol_uuid:string;footprint_uuid:string}[]=[];
 const seen=new Set<string>();
 let deviceMatches=0, detailUnavailable=false, propertyMismatch=false, associationMismatch=false;
 for(const row of rows){
  if(!object(row)||!identity(row.uuid)||!identity(row.libraryUuid))return unresolved(query,'library-query-identity-invalid');
  const key=JSON.stringify([row.uuid,row.libraryUuid]);
  if(seen.has(key))return unresolved(query,'library-query-duplicate');
  seen.add(key);
  deviceMatches++;
  let full: unknown;
  try { full=await device.get(row.uuid,row.libraryUuid); }
  catch { detailUnavailable=true; continue; }
  if(!object(full)||full.uuid!==row.uuid||full.libraryUuid!==row.libraryUuid||full.libraryType!=='3'){detailUnavailable=true;continue;}
  if(!object(full.property)||full.property.supplier!=='LCSC'||full.property.supplierId!==supplierId||full.property.manufacturerId!==manufacturerId){propertyMismatch=true;continue;}
  if(!object(full.association)||!object(full.association.symbol)||!identity(full.association.symbol.uuid)||!object(full.association.footprint)||!identity(full.association.footprint.uuid)||
     full.association.symbol.uuid!==expected.symbol_uuid||full.association.footprint.uuid!==expected.footprint_uuid){associationMismatch=true;continue;}
  candidates.push({device_uuid:row.uuid,library_uuid:row.libraryUuid,symbol_uuid:full.association.symbol.uuid,footprint_uuid:full.association.footprint.uuid});
 }
 if(detailUnavailable||propertyMismatch||associationMismatch)return {...unresolved(query,detailUnavailable?'candidate-detail-unavailable':propertyMismatch?'candidate-property-mismatch':'candidate-association-mismatch'),examined_count:rows.length,device_match_count:deviceMatches,library_match_count:candidates.length};
 if(candidates.length!==1)return candidates.length?{
  state:'ambiguous',query,resolved_library_uuid:null,source_device_uuid:null,device_uuid:null,symbol_uuid:null,footprint_uuid:null,
  source:'enet-exact-lcsc-lookup',reason:'multiple-exact-library-candidates',
  examined_count:rows.length,device_match_count:deviceMatches,library_match_count:candidates.length,
 }:{...unresolved(query,rows.length?'candidate-device-mismatch':'no-exact-library-candidate'),examined_count:rows.length};
 return {state:'resolved-candidate',query,resolved_library_uuid:candidates[0]!.library_uuid,
  source_device_uuid:expected.device_uuid,device_uuid:candidates[0]!.device_uuid,
  symbol_uuid:candidates[0]!.symbol_uuid,footprint_uuid:candidates[0]!.footprint_uuid,
  source:'enet-exact-lcsc-lookup',reason:null,
  examined_count:rows.length,device_match_count:deviceMatches,library_match_count:candidates.length};
}
