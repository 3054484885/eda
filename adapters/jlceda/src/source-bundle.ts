/** Bind explicit metadata in one EPRU bundle; never synthesize a folder manifest. */
import { observeSource } from './source-snapshot.js';
import { safeSegment } from './source-project.js';
import type { SourceDocument } from './source-snapshot.js';

export function observeBundle(path:string,bytes:Buffer) {
  safeSegment(path);
  if(!path.endsWith('.epru')) throw new Error('Explicit .epru bundle required');
  const observation=observeSource(bytes),documents=observation.documents;
  const supported=new Set(['FOOTPRINT','SYMBOL','DEVICE','FONT','BLOB','CONFIG','BOARD','SCH','SCH_PAGE','PCB','PANEL']);
  for(const doc of documents) if(!supported.has(doc.doc_type)) throw new Error('Unsupported bundle document type: '+doc.doc_type);
  const primary=documents.filter(d=>['BOARD','SCH','SCH_PAGE','PCB'].includes(d.doc_type));
  const metadata=new Map(primary.map(d=>{
    const records=d.atoms.filter(a=>!a.deleted&&a.type==='META');
    if(records.length!==1||!records[0]!.data||typeof records[0]!.data.title!=='string'||records[0]!.data.title.length===0) throw new Error('Bundle requires unique explicit primary metadata');
    return [d.uuid,records[0]!] as const;
  }));
  const boards=primary.filter(d=>d.doc_type==='BOARD');
  if(boards.length===0) throw new Error('Bundle board metadata required');
  const boardIds=new Set(boards.map(d=>d.uuid));
  const schemas=new Map(primary.filter(d=>d.doc_type==='SCH').map(d=>[d.uuid,d]));
  function boardOf(d:SourceDocument) {
    const board=metadata.get(d.uuid)!.data!.board;
    if(typeof board!=='string'||!boardIds.has(board)) throw new Error('Unknown explicit bundle board reference');
    return board;
  }
  // Validate every schematic, including those with no sheets, before resolving sheet parents.
  for(const sch of schemas.values()) boardOf(sch);
  const bindings=primary.filter(d=>d.doc_type!=='BOARD').map(d=>{
    const meta=metadata.get(d.uuid)!;
    let board:string,parent:string|null=null;
    if(d.doc_type==='SCH_PAGE') {
      const id=meta.data!.schematic;
      if(typeof id!=='string'||!schemas.has(id)) throw new Error('Unknown explicit bundle schematic parent');
      parent=id;board=boardOf(schemas.get(id)!);
    } else {
      board=boardOf(d);
      if(d.doc_type==='PCB'&&meta.data!.parent!=='') throw new Error('Nested/unknown bundle PCB parent unsupported');
    }
    return {path,doc_type:d.doc_type,uuid:d.uuid,board,parent,metadata_source:{line:meta.line,atom_id:meta.id}};
  });
  return {schema_version:1,kind:'jlceda-source-bundle-observation',path,observation,
    board_ids:[...boardIds],bindings,
    summary:{state:'observed-supported-bundle',documents:documents.length,boards:boardIds.size,bound_documents:bindings.length,
      host_verification:'not-run',electrical_verification:'not-run',connectivity:'not-inferred'},
    limits:['Observed EPRU metadata profile only; no archive unpacking, format conversion or synthetic folder manifest.',
      'Libraries share the original single-file scope; all original line numbers and the whole EPRU hash remain attached.',
      'BOARD/SCH/SCH_PAGE/PCB associations require explicit metadata. Unsupported document types, parents and references reject.',
      'PANEL/CONFIG/BLOB/FONT and library data are retained but not semantically validated; external archive images are outside this input.',
      'Distinct-ID observation only; firstTicket is opaque metadata, not replay/arbitration support.',
      'No host acceptance, pin-map, physical connectivity, module migration, save/reload, ERC or DRC validation.']};
}
