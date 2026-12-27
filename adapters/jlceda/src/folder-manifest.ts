/** Shared folder profile. No filesystem, host or network access. */
import {parseStrictJson} from './strict-json.js';

type ObjectValue=Record<string,unknown>;
const object=(v:unknown):v is ObjectValue=>typeof v==='object'&&v!==null&&!Array.isArray(v);
const text=(v:unknown):v is string=>typeof v==='string'&&v.length>0;
export function safeSegment(value:unknown):string {
  if(!text(value)||value==='.'||value==='..'||/[<>:"/\\|?*\x00-\x1f]/.test(value)||/[. ]$/.test(value)||
     /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(value)) throw new Error('Unsafe project path segment');
  return value;
}
interface Expected {path:string;doc_type:string;uuid:string;board:string|null;parent:string|null;revision_fields?:{version?:string|number;updateTime?:string|number;editVersion?:string|number}|undefined}

export interface Excluded extends Expected {
  reason:'simulation-not-analyzed'|'unassigned-pcb-not-analyzed';
  title:string;
  simType?:number;
}

export function parseFolderManifest(manifestBytes:Buffer, scoped:boolean) {
  const decoded=new TextDecoder('utf-8',{fatal:true}).decode(manifestBytes);
  const manifest=parseStrictJson(decoded);
  if(!object(manifest)||manifest.format!=='folder'||!object(manifest.profile)) throw new Error('Unsupported manifest format/profile');
  const profile=manifest.profile;
  const map=(name:string):ObjectValue=>{
    const result=profile[name]; if(!object(result)) throw new Error('Missing profile map '+name); return result;
  };
  // Simulation documents are identity-scanned and retained as excluded evidence in
  // both strict and scoped observations. They never enter board-level bindings or
  // netlist correspondence. Unknown profile sections still fail closed.
  if(Object.hasOwn(profile,'blockSymbols')&&(!object(profile.blockSymbols)||Object.keys(profile.blockSymbols).length>0)) throw new Error('Unsupported profile section blockSymbols');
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
  return {manifest,profile,boards,pcbs,expected,exclusions,expectedPaths};
}
