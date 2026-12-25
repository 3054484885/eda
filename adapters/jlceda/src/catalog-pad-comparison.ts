/** Compare declarations only. A catalog row is not a host pin-to-pad witness. */
import {createHash} from 'node:crypto';
import {parseStrictJson} from './probe.js';
import {observeSource} from './source-snapshot.js';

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
  const source = observeSource(epru);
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
    source_sha256:digest(epru),catalog_sha256:digest(catalog),pads,
    state:states.includes('different')?'different':states.includes('unknown')?'incomplete':'matched-declarations',
    pin_pad_verified:false,engineering_verified:false,write_authorized:false};
}
