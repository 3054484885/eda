/** Bind a folder-format manifest to actual source bytes. No host state inferred. */
import { createHash } from 'node:crypto';
import { parseEnvelope } from './probe.js';
import { observeSource } from './source-snapshot.js';
import { buildSourceRevisionWitness } from './source-revision-witness.js';

type ObjectValue=Record<string,unknown>;
const object=(v:unknown):v is ObjectValue=>typeof v==='object'&&v!==null&&!Array.isArray(v);
const text=(v:unknown):v is string=>typeof v==='string'&&v.length>0;
const sha=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
export function safeSegment(value:unknown):string {
  if(!text(value)||value==='.'||value==='..'||/[<>:"/\\|?*\x00-\x1f]/.test(value)||/[. ]$/.test(value)||
     /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(value)) throw new Error('Unsafe project path segment');
  return value;
}
interface Expected {path:string;doc_type:string;uuid:string;board:string|null;parent:string|null;revision_fields?:{version?:string|number;updateTime?:string|number;editVersion?:string|number}|undefined}

interface Excluded extends Expected {
  reason:'simulation-not-analyzed'|'unassigned-pcb-not-analyzed';
  title:string;
  simType?:number;
}

// Audit structural identity only. Non-DOCHEAD and non-primary-META payloads
// are never interpreted, and cannot become electrical evidence.
function observeSimulationIdentity(bytes:Buffer, entry:Excluded) {
  const rows=new TextDecoder('utf-8',{fatal:true}).decode(bytes).split('\n');
  if(rows.length>100001) throw new Error('Simulation identity scan exceeds record limit');
  const identities=new Set<string>();
  let current=false, headLine=0, metaLine=0;
  const parse=(value:string):ObjectValue=>{
    JSON.parse(value);
    const payload=parseEnvelope('{"ok":true,"value":'+value+'}');
    if(!object(payload)) throw new Error('Invalid simulation identity object');
    return payload;
  };
  for(const [index,raw] of rows.entries()) {
    const row=raw.endsWith('\r')?raw.slice(0,-1):raw;
    if(row.trim()==='') continue;
    const sep=row.indexOf('||');
    if(sep<0) throw new Error('Invalid simulation row envelope');
    const shell=parse(row.slice(0,sep));
    if(!text(shell.type)||['EDIT_HEAD','DELETE_DOC'].includes(shell.type)) throw new Error('Unsupported simulation control row');
    if(shell.type!=='DOCHEAD'&&!(current&&(shell.type==='META'||shell.id==='META'))) continue;
    const validTicket=(v:unknown)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
    if(Object.keys(shell).some(key=>!['type','id','ticket','client','firstTicket'].includes(key))||
      (Object.hasOwn(shell,'ticket')&&!validTicket(shell.ticket))||
      (Object.hasOwn(shell,'firstTicket')&&!validTicket(shell.firstTicket))||
      (Object.hasOwn(shell,'client')&&!text(shell.client))) throw new Error('Invalid simulation identity shell');
    const hasTrailer=row.length>sep+2&&row.endsWith('|');
    if(!hasTrailer&&index!==rows.length-1) throw new Error('Invalid simulation identity terminator');
    const payload=parse(row.slice(sep+2,hasTrailer?-1:undefined));
    if(shell.type==='DOCHEAD') {
      if(Object.hasOwn(shell,'id')||!text(payload.uuid)||!text(payload.docType)||!text(payload.client)||identities.has(payload.uuid)) throw new Error('Invalid or duplicate simulation DOCHEAD');
      identities.add(payload.uuid);
      current=!['SYMBOL','FOOTPRINT','DEVICE','BLOB'].includes(payload.docType);
      if(current) {
        if(headLine||payload.docType!==entry.doc_type||payload.uuid!==entry.uuid) throw new Error('Simulation DOCHEAD mismatch');
        headLine=index+1;
      }
    } else {
      if(metaLine||shell.type!=='META'||shell.id!=='META'||!validTicket(shell.ticket)||payload.title!==entry.title||
        (entry.doc_type==='SIMULATION'&&(payload.simSchematic!==entry.parent||payload.docType!==entry.simType))) throw new Error('Simulation META mismatch');
      metaLine=index+1;
    }
  }
  if(!headLine||!metaLine) throw new Error('Missing simulation DOCHEAD or META');
  return {head_line:headLine,meta_line:metaLine};
}

type RevisionWitnessOptions={project_uuid?:string;enet?:{path?:string;bytes:Uint8Array}};

function observeFolder(manifestPath:string, files:ReadonlyMap<string,Buffer>, scoped:boolean, witnessOptions:RevisionWitnessOptions={}) {
  safeSegment(manifestPath);
  if(!manifestPath.endsWith('.eprj3')) throw new Error('Explicit .eprj3 manifest required');
  if(files.size<1||files.size>512) throw new Error('Project file count outside 1..512');
  let total=0; const paths=new Set<string>();
  for(const [path,bytes] of files) {
    path.split('/').forEach(safeSegment);
    const folded=path.toLowerCase();
    if(paths.has(folded)) throw new Error('Case-ambiguous project path'); paths.add(folded);
    if(bytes.length>16*1024*1024||(total+=bytes.length)>128*1024*1024) throw new Error('Project byte limit exceeded');
  }
  const manifestBytes=files.get(manifestPath);
  if(!manifestBytes||manifestBytes.length===0) throw new Error('Missing manifest bytes');
  const decoded=new TextDecoder('utf-8',{fatal:true}).decode(manifestBytes);
  JSON.parse(decoded); // Reject wrapper injection or trailing JSON fragments.
  const manifest=parseEnvelope('{"ok":true,"value":'+decoded+'}');
  if(!object(manifest)||manifest.format!=='folder'||!object(manifest.profile)) throw new Error('Unsupported manifest format/profile');
  const profile=manifest.profile;
  const map=(name:string):ObjectValue=>{
    const result=profile[name]; if(!object(result)) throw new Error('Missing profile map '+name); return result;
  };
  // Simulation documents are identity-scanned and retained as excluded evidence in
  // both strict and scoped observations. They never enter board-level bindings or
  // netlist correspondence. Unknown profile sections still fail closed.
  const blockSymbols=Object.hasOwn(profile,'blockSymbols')?profile.blockSymbols:{};
  if(!object(blockSymbols)||(Object.keys(blockSymbols).length>0&&(!scoped||manifest.cbb_project!==true)))
    throw new Error('Unsupported profile section blockSymbols');
  const boards=map('boards'),schematics=map('schematics'),sheets=map('sheets'),pcbs=map('pcbs'),panels=map('panels');
  const groups=Object.hasOwn(profile,'simSchematics')?map('simSchematics'):{};
  const pages=Object.hasOwn(profile,'simulations')?map('simulations'):{};
  const validateEntry=(id:string,value:unknown):ObjectValue=>{
    if(!text(id)||!object(value)||value.uuid!==id) throw new Error('Profile key/UUID mismatch');
    return value;
  };
  const identities=new Set<string>();
  const remember=(id:string)=>{if(identities.has(id)) throw new Error('Duplicate primary project UUID');identities.add(id);};
  for(const [id,value] of Object.entries(boards)) {validateEntry(id,value);remember(id);}
  const expected:Expected[]=[], exclusions:Excluded[]=[], expectedPaths=new Set<string>();
  const reserve=(entry:Expected)=>{
    remember(entry.uuid);
    const folded=entry.path.toLowerCase();
    if(expectedPaths.has(folded)) throw new Error('Duplicate mapped project path');
    expectedPaths.add(folded);
  };
  const add=(entry:Expected)=>{reserve(entry);expected.push(entry);};
  const exclude=(entry:Excluded)=>{reserve(entry);exclusions.push(entry);};
  for(const [uuid,value] of Object.entries(groups)) {
    const entry=validateEntry(uuid,value),title=safeSegment(entry.title);
    if(Object.hasOwn(entry,'board')) throw new Error('Simulation group board unsupported');
    exclude({path:`sch/${title}/${title}.ecfg`,doc_type:'SIMULATION_SCH',uuid,board:null,parent:null,title,reason:'simulation-not-analyzed'});
  }
  for(const [uuid,value] of Object.entries(pages)) {
    const entry=validateEntry(uuid,value),title=safeSegment(entry.title),parent=entry.simSchematic;
    if(!text(parent)||!Object.hasOwn(groups,parent)) throw new Error('Unknown simulation parent');
    if((entry.docType!==8&&entry.docType!==9)||Object.hasOwn(entry,'board')) throw new Error('Unsupported simulation page profile');
    const group=safeSegment((groups[parent] as ObjectValue).title);
    exclude({path:`sch/${group}/${title}.esch2`,doc_type:'SIMULATION',uuid,board:null,parent,title,simType:entry.docType,reason:'simulation-not-analyzed'});
  }
  const boardOf=(entry:ObjectValue):string=>{
    if(!text(entry.board)||!Object.hasOwn(boards,entry.board)) throw new Error('Unknown board reference');
    return entry.board;
  };
  const revisionFields=(entry:ObjectValue)=>{
    const fields:{version?:string|number;updateTime?:string|number;editVersion?:string|number}={};
    for(const key of ['version','updateTime','editVersion'] as const) {
      if(typeof entry[key]==='string'||typeof entry[key]==='number') fields[key]=entry[key] as string|number;
    }
    return Object.keys(fields).length ? fields : undefined;
  };
  for(const [uuid,value] of Object.entries(schematics)) {
    const entry=validateEntry(uuid,value),name=safeSegment(entry.name);
    add({path:`sch/${name}/${name}.ecfg`,doc_type:'SCH',uuid,board:boardOf(entry),parent:null,...(revisionFields(entry)===undefined?{}:{revision_fields:revisionFields(entry)})});
  }
  for(const [uuid,value] of Object.entries(sheets)) {
    const entry=validateEntry(uuid,value),title=safeSegment(entry.title);
    const parent=entry.schematic_uuid;
    if(!text(parent)||!Object.hasOwn(schematics,parent)) throw new Error('Unknown schematic parent');
    const sch=schematics[parent]; if(!object(sch)) throw new Error('Invalid schematic parent');
    add({path:`sch/${safeSegment(sch.name)}/${title}.esch2`,doc_type:'SCH_PAGE',uuid,board:boardOf(sch),parent,...(revisionFields(entry)===undefined?{}:{revision_fields:revisionFields(entry)})});
  }
  for(const [uuid,value] of Object.entries(pcbs)) {
    const entry=validateEntry(uuid,value);
    if(Object.hasOwn(entry,'parent_uuid')&&entry.parent_uuid!=='') throw new Error('Nested PCB parent unsupported');
    if(scoped&&entry.board===''&&entry.parent_uuid==='') {
      const title=safeSegment(entry.title);
      exclude({path:`pcb/${title}.epcb2`,doc_type:'PCB',uuid,board:null,parent:null,title,reason:'unassigned-pcb-not-analyzed',...(revisionFields(entry)===undefined?{}:{revision_fields:revisionFields(entry)})});
      continue;
    }
    add({path:`pcb/${safeSegment(entry.title)}.epcb2`,doc_type:'PCB',uuid,board:boardOf(entry),parent:null,...(revisionFields(entry)===undefined?{}:{revision_fields:revisionFields(entry)})});
  }
  for(const [uuid,value] of Object.entries(panels)) {
    const entry=validateEntry(uuid,value);
    add({path:`panel/${safeSegment(entry.title)}.epan2`,doc_type:'PANEL',uuid,board:null,parent:null,...(revisionFields(entry)===undefined?{}:{revision_fields:revisionFields(entry)})});
  }
  const bindings=expected.map(entry=>{
    const bytes=files.get(entry.path); if(!bytes) throw new Error('Missing mapped source: '+entry.path);
    const observation=observeSource(bytes);
    const primary=observation.documents.filter(d=>['SCH','SCH_PAGE','PCB','PANEL'].includes(d.doc_type));
    if(primary.length!==1||primary[0]!.doc_type!==entry.doc_type||primary[0]!.uuid!==entry.uuid) throw new Error('Source document identity mismatch: '+entry.path);
    if(entry.doc_type==='SCH') {
      const metadata=primary[0]!.atoms.filter(a=>!a.deleted&&a.type==='META');
      if(metadata.length!==1||metadata[0]!.data?.board!==entry.board) throw new Error('Schematic board metadata mismatch');
    }
    return {...entry,observation};
  });
  // A native CBB symbol shares the .ecfg with the SCH document. Bind the
  // manifest entry to this specific embedded document, without using its atoms
  // as board, pin, model or geometry evidence.
  const excludedBlockSymbols=Object.entries(blockSymbols).map(([uuid,value])=>{
    const entry=validateEntry(uuid,value),title=safeSegment(entry.title);
    remember(uuid);
    if(entry.docType!==17||entry.source!==''||Object.hasOwn(entry,'board')) throw new Error('Unsupported CBB block symbol profile');
    const matches=bindings.flatMap(binding=>binding.observation.documents.filter(d=>d.uuid===uuid).map(doc=>({binding,doc})));
    const match=matches[0];
    if(matches.length!==1||!match||match.binding.doc_type!=='SCH'||match.doc.doc_type!=='SYMBOL')
      throw new Error('CBB block symbol requires one exact embedded SCH config document');
    const metadata=match.doc.atoms.filter(a=>a.type==='META'&&!a.deleted),meta=metadata[0];
    if(metadata.length!==1||!meta||meta.id!=='META'||meta.data?.title!==title||meta.data?.docType!==17||meta.data?.source!==entry.source)
      throw new Error('CBB block symbol META mismatch');
    for(const field of ['version','updateTime'] as const){
      if((typeof entry[field]!=='string'&&typeof entry[field]!=='number')||match.doc.header[field]!==entry[field])
        throw new Error('CBB block symbol revision field mismatch: '+field);
    }
    const {path,observation}=match.binding;
    return {path,doc_type:'SYMBOL',uuid,board:null,parent:null,reason:'cbb-block-symbol-not-analyzed' as const,
      manifest_title:title,manifest_doc_type:17,head_line:match.doc.start_line,meta_line:meta.line,
      bytes:observation.source.bytes,sha256:observation.source.sha256};
  });
  const excluded=exclusions.map(({title,simType,...entry})=>{
    try {
      const bytes=files.get(entry.path);
      if(!bytes?.length) throw new Error('Missing excluded source');
      let identity:{head_line:number;meta_line:number};
      if(entry.reason==='unassigned-pcb-not-analyzed') {
        const primary=observeSource(bytes).documents.filter(d=>!['SYMBOL','FOOTPRINT','DEVICE','FONT'].includes(d.doc_type));
        const doc=primary[0];
        if(primary.length!==1||!doc||doc.doc_type!=='PCB'||doc.uuid!==entry.uuid) throw new Error('Unassigned PCB DOCHEAD mismatch');
        const meta=doc.atoms.filter(a=>a.type==='META'&&!a.deleted),row=meta[0];
        if(meta.length!==1||!row||row.id!=='META'||row.data?.title!==title||row.data?.board!==''||row.data?.parent!=='') throw new Error('Unassigned PCB META mismatch');
        identity={head_line:doc.start_line,meta_line:row.line};
      } else identity=observeSimulationIdentity(bytes,{...entry,title,...(simType===undefined?{}:{simType})});
      return {...entry,manifest_title:title,...(simType===undefined?{}:{manifest_doc_type:simType}),...identity,bytes:bytes.length,sha256:sha(bytes)};
    } catch(error) { throw new Error('Excluded design identity failed: '+entry.path+': '+(error instanceof Error?error.message:String(error))); }
  });
  // Unmapped source files cannot disappear from reported coverage. Ancillary files
  // remain inventoried, but unknown design extensions prevent a supported report.
  const auxiliary=[];
  for(const path of files.keys()) {
    if(path===manifestPath||expectedPaths.has(path.toLowerCase())) continue;
    if(/\.(eprj3|esch2|epcb2|epan2|ecfg)$/i.test(path)||/^(sch|pcb|panel)\//i.test(path)) throw new Error('Unmapped project design file: '+path);
    auxiliary.push(path);
  }
  const inventory=[...files].map(([path,bytes])=>({path,bytes:bytes.length,sha256:sha(bytes)})).sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
  const manifestSha=sha(manifestBytes);
  const revisionBindings=bindings.map(binding=>{
    const doc=binding.observation.documents.find(d=>d.uuid===binding.uuid&&d.doc_type===binding.doc_type);
    const observedRevision=doc ? {
      uuid:doc.uuid,
      doc_type:doc.doc_type,
      ...(doc.header.version===undefined?{}:{version:doc.header.version as string|number}),
      ...(doc.header.updateTime===undefined?{}:{updateTime:doc.header.updateTime as string|number}),
      ...(doc.header.editVersion===undefined?{}:{editVersion:doc.header.editVersion as string|number})
    } : undefined;
    return {path:binding.path,doc_type:binding.doc_type,uuid:binding.uuid,board:binding.board,parent:binding.parent,source_sha256:binding.observation.source.sha256,source_bytes:binding.observation.source.bytes,...(binding.revision_fields===undefined?{}:{revision_fields:binding.revision_fields}),observation:{source:binding.observation.source,...(observedRevision===undefined?{}:{documents:[observedRevision]})}};
  });
  const revisionWitness=buildSourceRevisionWitness({manifest_path:manifestPath,manifest_sha256:manifestSha,inventory,inventory_sha256:sha(Buffer.from(JSON.stringify(inventory))),bindings:revisionBindings,
    ...(witnessOptions.project_uuid===undefined?{}:{project_uuid:witnessOptions.project_uuid}),
    ...(witnessOptions.enet===undefined?{}:{enet:witnessOptions.enet})});
  return {manifest_path:manifestPath,manifest,excluded:[...excluded,...excludedBlockSymbols],revision_witness:revisionWitness,
    inventory,
    bindings,auxiliary_files:auxiliary.sort(),
    summary:{files:files.size,bytes:total,bound_documents:bindings.length,
      host_verification:'not-run',electrical_verification:'not-run',connectivity:'not-inferred'},
    limits:['Folder-profile naming subset only; unsupported design categories, unmapped sources and identity conflicts reject.',
      'Manifest board/page membership is a source claim, not verified electrical connectivity or host state.',
      'Embedded libraries stay file scoped; no cross-file inheritance, instance transforms, pin-pad matching or module certification.',
      'Inventory is an observation, not an atomic project snapshot; preserve original folder with existing snapshot-project ingestion.']};
}

/** Existing strict project gate used by business and host callers. */
export function observeProject(manifestPath:string, files:ReadonlyMap<string,Buffer>) {
  const {summary,...report}=observeFolder(manifestPath,files,false);
  return {schema_version:1,kind:'jlceda-source-project-observation' as const,...report,
    excluded_design_files:report.excluded,
    summary:{state:'observed-supported-folder',...summary}};
}

/** Explicit static coverage report, not accepted as a full v1 observation. */
export function observeProjectReadOnly(manifestPath:string, files:ReadonlyMap<string,Buffer>, witnessOptions:RevisionWitnessOptions={}) {
  const {excluded,summary,limits,...report}=observeFolder(manifestPath,files,true,witnessOptions);
  return {schema_version:1,kind:'jlceda-source-project-scoped-observation' as const,...report,
    excluded_design_files:excluded,
    summary:{state:'observed-scoped-folder',...summary,excluded_design_files:excluded.length},
    limits:[...limits,'Excluded design files are identity-bound bytes only, with no simulation, PCB or electrical conclusions. This report cannot authorize host operations or migration.']};
}

/** Derive a private structural checkpoint from the producer's frozen project bytes. */
export function auditFrozenCbbBlocks(manifestPath:string, files:ReadonlyMap<string,Buffer>, expectedInventorySha256:string) {
  const manifestBytes=files.get(manifestPath);
  const blocked=(code:string)=>({status:'blocked' as const,code,inventory_sha256:expectedInventorySha256});
  if (!manifestBytes) return blocked('manifest-missing');
  try {
    const text=new TextDecoder('utf-8',{fatal:true}).decode(manifestBytes);
    JSON.parse(text);
    const manifest=parseEnvelope('{"ok":true,"value":'+text+'}');
    if (!object(manifest)||!object(manifest.profile)) return blocked('invalid-profile');
    const blocks=manifest.profile.blockSymbols;
    if (blocks===undefined) return {status:'not-applicable' as const};
    if (!object(blocks)) return blocked('invalid-block-symbol-section');
    if (!Object.keys(blocks).length) return {status:'not-applicable' as const};
    const inventory=[...files].map(([path,bytes])=>({path,bytes:bytes.length,sha256:sha(bytes)})).sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
    if (sha(Buffer.from(JSON.stringify(inventory)))!==expectedInventorySha256) return blocked('frozen-inventory-mismatch');
    const source=observeProjectReadOnly(manifestPath,files);
    const documents=source.excluded_design_files.filter(row=>row.reason==='cbb-block-symbol-not-analyzed');
    if (documents.length!==Object.keys(blocks).length) return blocked('incomplete-block-symbol-coverage');
    return {status:'observed-excluded' as const,inventory_sha256:expectedInventorySha256,
      manifest_sha256:sha(manifestBytes),documents};
  } catch {
    return blocked('block-symbol-identity-unverified');
  }
}
