import {isDeepStrictEqual} from 'node:util';
import type {ScopedBoundProject} from './source-context.js';
import {bindSourceTree} from './source-tree-bindings.js';

type Context=Parameters<typeof bindSourceTree>[2]&{schematic_uuid:string;pcb_uuid:string};
type Row=Record<string,any>;

export class CensusMismatchError extends Error {
  readonly code='census-mismatch';
  readonly path:string;
  constructor(message:string,path:string) {
    super(message+' at '+path);
    this.name='CensusMismatchError';
    this.path=path;
  }
}
function mismatch(message:string,path:string):never {
  throw new CensusMismatchError(message,path);
}

function ordered(rows:unknown,key='uuid'):Row[]{
  if(!Array.isArray(rows))mismatch('Missing census list','/'+key);
  const ids=new Set<string>();
  for(const row of rows){
    const id=row?.[key];
    if(typeof id!=='string'||!id.trim()||ids.has(id))mismatch('Invalid or repeated census '+key,'/'+key);
    ids.add(id);
  }
  return [...rows].sort((a,b)=>a[key]<b[key]?-1:a[key]>b[key]?1:0);
}
const boards=(rows:unknown):Row[]=>ordered(rows,'name').map(b=>({...b,
  schematic:{...b.schematic,page:ordered(b.schematic?.page)}}));

/** Ignore enumeration order only. Retain the original frame for source pointers. */
export function compareCensus(project:ScopedBoundProject,census:any,context:Context){
  function sample(s:any){
    const tree=bindSourceTree(project,s?.project,context);
    const active=(kind:string,id:string)=>tree.documents.find(d=>d.doc_type===kind&&
      d.uuid===id&&d.board===context.board_uuid);
    if(active('SCH_PAGE',context.page_uuid)?.parent!==context.schematic_uuid||
        !active('PCB',context.pcb_uuid))throw Error('Census selection mismatch');
    const {data,...header}=s.project;
    const items=(kind:string)=>data.filter((r:Row)=>r.itemType===kind);
    const grouped=boards(items('Board'));
    const pages=ordered(grouped.flatMap(b=>b.schematic.page));
    const pcbs=ordered([...items('PCB'),...grouped.flatMap(b=>b.pcb?[b.pcb]:[])]);
    // 4.1.128 board enumeration can expose uuid and zIndex absent from Project.data.
    const listed=boards(s.boards);
    const byName=new Map(tree.boards.map(b=>[b.name,b.uuid]));
    const profile=project.manifest.profile as {boards:Record<string,Row>};
    const board_ids=listed.map((row,i)=>{
      const expected=byName.get(row.name),peer=grouped[i];
      if(!expected||!peer)mismatch('Unexpected census board','/boards/'+String(row.name));
      const declared=profile.boards[expected]!;
      if(Object.hasOwn(row,'uuid')&&(row.uuid!==expected||declared.uuid!==expected))
        mismatch('Census board UUID mismatch','/boards/'+String(row.name)+'/uuid');
      if(Object.hasOwn(row,'zIndex')&&(!Number.isSafeInteger(row.zIndex)||row.zIndex!==declared.zIndex))
        mismatch('Census board index mismatch','/boards/'+String(row.name)+'/zIndex');
      const common={...row};
      if(!Object.hasOwn(peer,'uuid'))delete common.uuid;
      delete common.zIndex;
      if(!isDeepStrictEqual(common,peer))
        mismatch('Board enumeration differs from project tree','/boards/'+String(row.name)+'/nested');
      return {manifest_uuid:expected,enumerated_uuid:row.uuid??null,z_index:row.zIndex??null};
    });
    if(grouped.length!==listed.length||!isDeepStrictEqual(pages,ordered(s.pages))||
        !isDeepStrictEqual(pcbs,ordered(s.pcbs)))mismatch('Independent inventories differ from project tree','/independent-lists');
    return {tree,normalized:{header,grouped,board_ids,pcbs,panels:ordered(items('Panel'))}};
  }
  const {tree,normalized}=sample(census?.before);
  if(!isDeepStrictEqual(normalized,sample(census?.after).normalized))
    mismatch('Project census changed during export','/before-after');
  return {board_ids:normalized.board_ids,summary:tree.summary,manifest_sha256:tree.manifest_sha256,
    manifest_hint_discrepancies:tree.manifest_hint_discrepancies,
    scope:'project-tree-and-independent-lists',atomic_snapshot:false,engineering_verified:false,
    revision_authority:'unknown',enet_page_scope:'unknown'};
}
