/** Compare declarations only. A catalog row is not a host pin-to-pad witness. */
import {createHash} from 'node:crypto';
import {parseStrictJson} from './probe.js';
import {observeSource} from './source-snapshot.js';
import {observeBundle} from './source-bundle.js';
import {observeNetlistBinding} from './source-netlist.js';
import {sourcePadEvidence} from './module-pads.js';

const fields = ['layerId','centerX','centerY','padAngle','hole','padType','width','height','radius',
  'topSolderExpansion','bottomSolderExpansion','topPasteExpansion','bottomPasteExpansion'] as const;
type Pad = {id:string; line:number; values:unknown[]};
const digest = (bytes:Buffer) => createHash('sha256').update(bytes).digest('hex');

function add(index:Map<string,Pad>, number:unknown, pad:Pad) {
  if (typeof number !== 'string' || !number || number.trim() !== number || index.has(number))
    throw Error('Missing or duplicate pad number');
  if (typeof pad.id !== 'string' || !pad.id.trim() || pad.values.some((v,i) =>
    v !== undefined && !(i>=9 && v===null) && (i===4 ? v!==null : i===5 ? typeof v!=='string'||!v.trim() :
      typeof v!=='number'||!Number.isFinite(v))))
    throw Error('Unsupported pad declaration');
  index.set(number,pad);
}

export function compareCatalogPads(epru:Buffer, sourceUuid:string, catalog:Buffer) {
  return compareFootprint(observeSource(epru),sourceUuid,catalog);
}

function compareFootprint(source:ReturnType<typeof observeSource>,sourceUuid:string,catalog:Buffer) {
  const doc = source.documents.find(d=>d.uuid===sourceUuid && d.doc_type==='FOOTPRINT');
  if (!doc) throw Error('Source footprint missing');
  const left=new Map<string,Pad>(), right=new Map<string,Pad>();
  for (const atom of doc.atoms) {
    if (atom.type!=='PAD') continue;
    const p=atom.data, shape=p?.defaultPad;
    if (atom.deleted || !p || !shape || typeof shape!=='object' || Array.isArray(shape))
      throw Error('Unsupported source pad');
    const rect=shape as Record<string,unknown>;
    add(left,p.num,{id:atom.id,line:atom.line,values:[p.layerId,p.centerX,p.centerY,p.padAngle,p.hole,
      rect.padType,rect.width,rect.height,rect.radius,p.topSolderExpansion,p.bottomSolderExpansion,
      p.topPasteExpansion,p.bottomPasteExpansion]});
  }
  if (!catalog.length || catalog.length>1048576) throw Error('Catalog size out of bounds');
  const lines=new TextDecoder('utf-8',{fatal:true}).decode(catalog).split('\n');
  if (lines.length>100000) throw Error('Catalog row limit');
  let header=false;
  const ids=new Set<string>();
  for (const [i,line] of lines.entries()) {
    if (!line.trim()) continue;
    const row=parseStrictJson(line);
    if (!Array.isArray(row)) throw Error('Expected catalog array');
    if (!row.length) continue;
    if (!header) {
      if (JSON.stringify(row)!=='["DOCTYPE","FOOTPRINT","1.3"]') throw Error('Unsupported catalog header');
      header=true;
      continue;
    }
    if (typeof row[0]!=='string'||!row[0]||['DOCTYPE','DOCHEAD','EDIT_HEAD','DELETE_DOC'].includes(row[0]))
      throw Error('Ambiguous catalog document');
    if (row[0]!=='PAD') continue;
    const shape=row[10];
    if (row.length!==22 || !Array.isArray(shape) || ![3,4].includes(shape.length) || ids.has(row[1]))
      throw Error('Unsupported or duplicate catalog pad');
    ids.add(row[1]);
    add(right,row[5],{id:row[1],line:i+1,values:[row[4],...row.slice(6,10),shape[0],shape[1],shape[2],
      shape[3],...row.slice(17,21)]});
  }
  if (!left.size || !right.size) throw Error('Empty pad inventory');
  const pads=[...new Set([...left.keys(),...right.keys()])].sort().map(number=>{
    const a=left.get(number), b=right.get(number);
    const comparison=fields.map((field,i)=>{
      const x=a?.values[i], y=b?.values[i];
      const unknown=x===undefined||y===undefined||(i>=9&&(x===null||y===null));
      return {field,source:x,target:y,state:unknown?'unknown':x===y?'equal':'different'};
    });
    return {number,source:a?{id:a.id,line:a.line}:null,target:b?{id:b.id,line:b.line}:null,comparison};
  });
  const states=pads.flatMap(p=>p.comparison.map(f=>f.state));
  return {schema_version:1,kind:'jlceda-catalog-pad-declarations',source_uuid:sourceUuid,
    source_sha256:source.source.sha256,catalog_sha256:digest(catalog),pads,
    state:states.includes('different')?'different':states.includes('unknown')?'incomplete':'matched-declarations',
    pin_pad_verified:false,engineering_verified:false,write_authorized:false};
}

/** Offline projection of devices, attributes and components. Preserve duplicate
 * attribute rows so the caller cannot accidentally select the last association. */
export interface CatalogDeviceCandidate {
  device_uuid:string;
  attributes:{device_uuid:string;key:string;value:string}[];
  footprint:{uuid:string;sha256:string;bytes:Buffer};
}

/** Cross-check only the supplied candidates. The catalog search scope, versions,
 * symbol semantics, units, origin and physical mapping remain unverified. */
export function compareCatalogModulePads(path:string,epru:Buffer,enet:Buffer,board:string,uniqueId:string,
  candidates:readonly CatalogDeviceCandidate[]) {
  if (!Array.isArray(candidates)||candidates.length!==1) throw Error('One catalog device candidate required');
  const candidate:CatalogDeviceCandidate=candidates[0]!;
  const {device_uuid,attributes,footprint}=candidate;
  const id=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}(?![\s\S])/u.test(v);
  if (!id(device_uuid)||!Array.isArray(attributes)||attributes.length>512||
      attributes.some(a=>a.device_uuid!==device_uuid)||!id(footprint?.uuid)||
      !Buffer.isBuffer(footprint.bytes)||footprint.bytes.length>1048576||digest(footprint.bytes)!==footprint.sha256)
    throw Error('Catalog device or footprint identity mismatch');
  function attribute(key:string) {
    const rows=attributes.filter(a=>a.key===key);
    if (rows.length!==1) throw Error('Missing or ambiguous catalog attribute: '+key);
    return rows[0]!.value;
  }
  const symbol=attribute('Symbol');
  if (!id(symbol)||attribute('Footprint')!==footprint.uuid||new Set([device_uuid,symbol,footprint.uuid]).size!==3)
    throw Error('Catalog library association mismatch');

  const bundle=observeBundle(path,epru);
  const observation=observeNetlistBinding(bundle,enet,board,'observed-v2');
  const binding=observation.bindings.find(b=>b.unique_id===uniqueId);
  const props=observation.enet.graph?.components.find(c=>c.id===uniqueId)?.props;
  if (!binding||!props||props['Unique ID']!==uniqueId||!id(props.Device)||!id(props.Symbol)||!id(props.Footprint)||
      binding.property_comparisons.schematic.designator!=='equal-source-claims'||
      binding.property_comparisons.pcb.designator!=='equal-source-claims')
    throw Error('Source instance identity mismatch');
  const evidence=sourcePadEvidence(binding);
  const instance=observation.correspondence.components.find(c=>c.board===board&&
    c.source.document_type==='SCH_PAGE'&&c.identifiers.unique_id.value===uniqueId);
  if (!instance||!evidence.rows.length||instance.pins.orphan_pins.length||instance.pins.other_part_pins.length||
      binding.pin_candidates.some(p=>p.name_comparison!=='equal-source-claims'||!p.export_pin?.name.trim()))
    throw Error('Incomplete or conflicting pin, pad or net declarations');
  const meta=instance.device.metadata;
  const raw=meta[0]?.atom.data?.attributes;
  if (meta.length!==1||!raw||typeof raw!=='object'||Array.isArray(raw))
    throw Error('Unique source device metadata required');
  const source=raw as Record<string,unknown>;
  const mpn=props['Manufacturer Part'],supplier=props['Supplier Part'];
  if (source.Symbol!==props.Symbol||source.Footprint!==props.Footprint||
      props.Supplier!=='LCSC'||!supplier||!/^C[1-9][0-9]{0,15}(?![\s\S])/u.test(supplier)||
      !mpn||mpn!==mpn.trim()||mpn.length>256||/[\x00-\x1f]/u.test(mpn)||
      ['Supplier','Supplier Part','Manufacturer Part'].some(k=>source[k]!==props[k]||attribute(k)!==props[k]))
    throw Error('Source device, ENET and catalog properties disagree');

  const comparison=compareFootprint(bundle.observation,props.Footprint,footprint.bytes);
  const byNumber=new Map(comparison.pads.map(p=>[p.number,p]));
  const pins=new Map(binding.pin_candidates.map(p=>[p.number,p]));
  const rows=evidence.rows.map(row=>{
    const pad=byNumber.get(row.number);
    if (pad?.source?.id!==row.sourcePad.atom_id) throw Error('Template pad identity mismatch');
    return {...row,sourcePin:pins.get(row.number)!.source_pins[0]!.source,catalogPad:pad.target};
  });
  return {schema_version:1,kind:'jlceda-module-catalog-pad-candidate',board,unique_id:uniqueId,
    source:{device_uuid:props.Device,symbol_uuid:props.Symbol,footprint_uuid:props.Footprint,
      metadata:meta[0]!.source,schematic:binding.schematic[0],pcb:binding.pcb[0]},
    catalog:{device_uuid,symbol_uuid:symbol,footprint_uuid:footprint.uuid,manufacturer_part:mpn,supplier_part:supplier},
    comparison,rows,state:comparison.state,revision_verified:false,library_identity_verified:false,
    pin_pad_verified:false,engineering_verified:false,write_authorized:false};
}
