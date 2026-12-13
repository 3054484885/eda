/** Compare official extraction metadata without changing source or target data. */
import {stableJson} from './project-tree.js';
import {parseEnvelope} from './probe.js';
type Obj=Record<string,unknown>;
const object=(v:unknown):v is Obj=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const id=(v:unknown):v is string=>typeof v==='string'&&/^(?:[a-f0-9]{16}|[a-f0-9]{32}|[a-f0-9]{64})$/.test(v);
const descriptor=(s:string):unknown=>{JSON.parse(s);return parseEnvelope('{"ok":true,"value":'+s+'}');};
export function compareLibraryMetadata(source:unknown,target:unknown,mapping:unknown){
  if(!Array.isArray(mapping)||mapping.length!==3||mapping.some(m=>!object(m)||Object.keys(m).sort().join(',')!=='kind,source_uuid,target_uuid'||
    !['device','symbol','footprint'].includes(m.kind as string)||!id(m.source_uuid)||!id(m.target_uuid))||
    new Set(mapping.map(m=>m.kind)).size!==3||new Set(mapping.map(m=>m.source_uuid)).size!==3||new Set(mapping.map(m=>m.target_uuid)).size!==3)
    throw Error('Complete explicit device/symbol/footprint mapping required');
  const map=Object.fromEntries(mapping.map(m=>[m.kind,m]));
  const check=(value:unknown,side:'source'|'target')=>{
    if(!object(value)||Buffer.byteLength(JSON.stringify(value))>262144||
      Object.keys(value).some(k=>!['devices','symbols','footprints','panelLibs','simModels'].includes(k))||
      ['devices','symbols','footprints'].some(k=>!Array.isArray(value[k])||(value[k] as unknown[]).length!==1)||
      ['panelLibs','simModels'].some(k=>Object.hasOwn(value,k)&&(!Array.isArray(value[k])||(value[k] as unknown[]).length)))
      throw Error('Single complete library metadata required; extra dependencies unsupported');
    const device=(value.devices as unknown[])[0],symbol=(value.symbols as unknown[])[0],footprint=(value.footprints as unknown[])[0];
    if(!object(device)||!object(symbol)||!object(footprint)||!object(device.attributes))throw Error('Library objects or attributes missing');
    for(const [kind,item] of [['device',device],['symbol',symbol],['footprint',footprint]] as const)
      if(item.uuid!==map[kind][side+'_uuid'])throw Error('Library mapping identity mismatch');
    const attrs=device.attributes;
    if(attrs.Symbol!==symbol.uuid||attrs.Footprint!==footprint.uuid||
      Object.entries(attrs).some(([key,v])=>!key||typeof v!=='string'))throw Error('Device association or property types mismatch');
    for(const [key,kind] of [['SymbolName','symbol'],['FootprintName','footprint']] as const){
      if(!Object.hasOwn(attrs,key))throw Error('Complete association descriptor required');
      let ref:unknown;try{ref=descriptor(attrs[key] as string);}catch{throw Error('Invalid association descriptor');}
      if(!object(ref)||Object.keys(ref).sort().join(',')!=='name,source,uuid'||ref.uuid!==map[kind][side+'_uuid']||
        typeof ref.name!=='string'||!ref.name||typeof ref.source!=='string')throw Error('Association descriptor identity mismatch');
    }
    return {device,symbol,footprint};
  };
  const before=check(source,'source'),after=check(target,'target');
  const normalize=(value:ReturnType<typeof check>)=>{
    const result=structuredClone(value);
    for(const kind of ['device','symbol','footprint'] as const)result[kind].uuid=map[kind].source_uuid;
    const attrs=result.device.attributes as Obj;
    attrs.Symbol=map.symbol.source_uuid;attrs.Footprint=map.footprint.source_uuid;
    for(const [key,kind] of [['SymbolName','symbol'],['FootprintName','footprint']] as const){
      const ref=JSON.parse(attrs[key] as string);ref.uuid=map[kind].source_uuid;attrs[key]=stableJson(ref);
    }
    return result;
  };
  const matched=stableJson(normalize(before))===stableJson(normalize(after));
  return {schema_version:1,kind:'jlceda-library-metadata-comparison',status:matched?'library-metadata-matched':'library-metadata-differ',
    metadata_matched:matched,mapping:structuredClone(mapping),source:structuredClone(source),target:structuredClone(target),
    engineering_verified:false,content_equivalence_verified:false,
    limits:['Only UUID and two descriptor UUIDs normalized under explicit mapping; every other extracted metadata property compared.',
      'Metadata extraction is not archive byte validation, full library content, 3D dependency resolution, persistence or electrical verification.']};
}
