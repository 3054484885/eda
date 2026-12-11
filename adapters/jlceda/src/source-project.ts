/** Bind a folder-format manifest to actual source bytes. No host state inferred. */
import { createHash } from 'node:crypto';
import { parseEnvelope } from './probe.js';
import { observeSource } from './source-snapshot.js';

type ObjectValue=Record<string,unknown>;
const object=(v:unknown):v is ObjectValue=>typeof v==='object'&&v!==null&&!Array.isArray(v);
const text=(v:unknown):v is string=>typeof v==='string'&&v.length>0;
const sha=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
export function safeSegment(value:unknown):string {
  if(!text(value)||value==='.'||value==='..'||/[<>:"/\\|?*\x00-\x1f]/.test(value)||/[. ]$/.test(value)||
     /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(value)) throw new Error('Unsafe project path segment');
  return value;
}
interface Expected {path:string;doc_type:string;uuid:string;board:string|null;parent:string|null}

export function observeProject(manifestPath:string, files:ReadonlyMap<string,Buffer>) {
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
  for(const name of ['blockSymbols','simSchematics','simulations']) {
    if(Object.hasOwn(profile,name)&&(!object(profile[name])||Object.keys(profile[name]).length>0)) throw new Error('Unsupported profile section '+name);
  }
  const boards=map('boards'),schematics=map('schematics'),sheets=map('sheets'),pcbs=map('pcbs'),panels=map('panels');
  const validateEntry=(id:string,value:unknown):ObjectValue=>{
    if(!text(id)||!object(value)||value.uuid!==id) throw new Error('Profile key/UUID mismatch');
    return value;
  };
  const identities=new Set<string>();
  const remember=(id:string)=>{if(identities.has(id)) throw new Error('Duplicate primary project UUID');identities.add(id);};
  for(const [id,value] of Object.entries(boards)) {validateEntry(id,value);remember(id);}
  const expected:Expected[]=[], expectedPaths=new Set<string>();
  const add=(entry:Expected)=>{
    remember(entry.uuid);
    const folded=entry.path.toLowerCase();
    if(expectedPaths.has(folded)) throw new Error('Duplicate mapped project path');
    expectedPaths.add(folded);expected.push(entry);
  };
  const boardOf=(entry:ObjectValue):string=>{
    if(!text(entry.board)||!Object.hasOwn(boards,entry.board)) throw new Error('Unknown board reference');
    return entry.board;
  };
  for(const [uuid,value] of Object.entries(schematics)) {
    const entry=validateEntry(uuid,value),name=safeSegment(entry.name);
    add({path:`sch/${name}/${name}.ecfg`,doc_type:'SCH',uuid,board:boardOf(entry),parent:null});
  }
  for(const [uuid,value] of Object.entries(sheets)) {
    const entry=validateEntry(uuid,value),title=safeSegment(entry.title);
    const parent=entry.schematic_uuid;
    if(!text(parent)||!Object.hasOwn(schematics,parent)) throw new Error('Unknown schematic parent');
    const sch=schematics[parent]; if(!object(sch)) throw new Error('Invalid schematic parent');
    add({path:`sch/${safeSegment(sch.name)}/${title}.esch2`,doc_type:'SCH_PAGE',uuid,board:boardOf(sch),parent});
  }
  for(const [uuid,value] of Object.entries(pcbs)) {
    const entry=validateEntry(uuid,value);
    if(Object.hasOwn(entry,'parent_uuid')&&entry.parent_uuid!=='') throw new Error('Nested PCB parent unsupported');
    add({path:`pcb/${safeSegment(entry.title)}.epcb2`,doc_type:'PCB',uuid,board:boardOf(entry),parent:null});
  }
  for(const [uuid,value] of Object.entries(panels)) {
    const entry=validateEntry(uuid,value);
    add({path:`panel/${safeSegment(entry.title)}.epan2`,doc_type:'PANEL',uuid,board:null,parent:null});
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
  // Unmapped source files cannot disappear from reported coverage. Ancillary files
  // remain inventoried, but unknown design extensions prevent a supported report.
  const auxiliary=[];
  for(const path of files.keys()) {
    if(path===manifestPath||expectedPaths.has(path.toLowerCase())) continue;
    if(/\.(eprj3|esch2|epcb2|epan2|ecfg)$/i.test(path)||/^(sch|pcb|panel)\//i.test(path)) throw new Error('Unmapped project design file: '+path);
    auxiliary.push(path);
  }
  return {schema_version:1,kind:'jlceda-source-project-observation',manifest_path:manifestPath,manifest,
    inventory:[...files].map(([path,bytes])=>({path,bytes:bytes.length,sha256:sha(bytes)})).sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0),
    bindings,auxiliary_files:auxiliary.sort(),
    summary:{state:'observed-supported-folder',files:files.size,bytes:total,bound_documents:bindings.length,
      host_verification:'not-run',electrical_verification:'not-run',connectivity:'not-inferred'},
    limits:['Folder-profile naming subset only; unsupported design categories, unmapped sources and identity conflicts reject.',
      'Manifest board/page membership is a source claim, not verified electrical connectivity or host state.',
      'Embedded libraries stay file scoped; no cross-file inheritance, instance transforms, pin-pad matching or module certification.',
      'Inventory is an observation, not an atomic project snapshot; preserve original folder with existing snapshot-project ingestion.']};
}
