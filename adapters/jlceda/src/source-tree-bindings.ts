import type {ScopedBoundProject} from './source-context.js';

type Context={project_uuid:string;board_uuid:string;page_uuid:string;board_identity:string};
type Fields=Record<string,unknown>;
function check(ok:unknown,where:string):asserts ok {
  if(!ok)throw Error('Unsupported or inconsistent project tree at '+where);
}
function node(value:unknown,where:string,keys:string[]) {
  check(value!==null&&typeof value==='object'&&!Array.isArray(value)&&
    Object.keys(value).every(k=>['itemType','uuid','name',...keys].includes(k)),where);
  return value as Fields;
}
const documentMaps=new Map([['SCH','schematics'],['SCH_PAGE','sheets'],['PCB','pcbs'],['PANEL','panels']]);

/** Compare only an in-process folder observation and the verified reader frame.
 * Tree membership is independent of the set of pages consumed by an exporter. */
export function bindSourceTree(project:ScopedBoundProject,hostTree:unknown,context:Context) {
  const tree=node(hostTree,'/project',['friendlyName','teamUuid','description','data']);
  const id=context.project_uuid;
  check(typeof id==='string'&&id.trim()&&tree.itemType==='Project'&&tree.uuid===id&&Array.isArray(tree.data)&&
    project.revision_witness.project_uuid===id,'/project/uuid');
  const title=project.manifest.name;
  check(typeof title==='string'&&title.trim()&&tree.friendlyName===title&&tree.name==='/'+title,'/project/name');
  const profile=project.manifest.profile as Record<string,Record<string,Fields>>;
  const sections=['boards',...documentMaps.values(),'simSchematics','simulations','blockSymbols','owner'];
  check(Object.keys(profile).every(k=>sections.includes(k)),'profile sections');
  const boardNames=new Map<string,string>();
  for(const [uuid,b] of Object.entries(profile.boards!)){
    check(typeof b.title==='string'&&b.title.trim()&&!boardNames.has(b.title),'profile/boards/'+uuid);
    boardNames.set(b.title,uuid);
  }
  const entries=project.bindings.map(({doc_type,uuid,board,parent,path,observation})=>{
    const declared=profile[documentMaps.get(doc_type)!]![uuid]!;
    const name=doc_type==='SCH'?declared.name:declared.title;
    const doc=observation.documents.find(d=>d.uuid===uuid&&d.doc_type===doc_type)!;
    const meta=doc.atoms.filter(a=>a.type==='META'&&!a.deleted),fields=meta[0]?.data;
    check(meta.length===1&&meta[0]?.id==='META'&&fields&&fields.title===name&&
      (doc_type!=='SCH_PAGE'||fields.schematic===parent)&&
      (doc_type!=='PCB'||(fields.board===board&&fields.parent==='')),path+' META');
    return {doc_type,uuid,board,parent,path,name,bytes:observation.source.bytes,sha256:observation.source.sha256,
      head_line:doc.start_line,meta_line:meta[0].line,reason:null as string|null};
  });
  const simulations=project.excluded_design_files.filter(e=>e.reason==='simulation-not-analyzed');
  for(const e of project.excluded_design_files)if(e.reason==='unassigned-pcb-not-analyzed'){
    const {doc_type,uuid,board,parent,path,manifest_title:name,bytes,sha256,head_line,meta_line,reason}=e;
    entries.push({doc_type,uuid,board,parent,path,name,bytes,sha256,head_line,meta_line,reason});
  }
  const remaining=new Map(entries.map(e=>[e.uuid,e]));
  const boards=[],documents=[];
  function match(n:Fields,at:string,type:string,board:string|null,parent:string|null=null) {
    const e=typeof n.uuid==='string'?remaining.get(n.uuid):undefined;
    check(e&&e.doc_type===type&&e.name===n.name&&e.board===board&&e.parent===parent,at);
    remaining.delete(e.uuid);
    return {...e,host_pointer:at};
  }
  function pcb(value:unknown,at:string,board:string|null,name:string){
    const n=node(value,at,['parentBoardName','parentProjectUuid']);
    check(n.itemType==='PCB'&&n.parentProjectUuid===id&&n.parentBoardName===name,at);
    return match(n,at,'PCB',board);
  }
  for(const [i,value] of tree.data.entries()){
    const at='/project/data/'+i;
    if(value?.itemType==='Panel'){
      const panel=node(value,at,['parentProjectUuid']);
      check(panel.parentProjectUuid===id,at);
      documents.push(match(panel,at,'PANEL',null));
      continue;
    }
    if(value?.itemType==='PCB'){
      documents.push(pcb(value,at,null,''));
      continue;
    }
    const b=node(value,at,['parentProjectUuid','schematic','pcb']);
    check(b.itemType==='Board'&&b.parentProjectUuid===id&&typeof b.name==='string',at);
    const board=boardNames.get(b.name);
    check(board&&(!Object.hasOwn(b,'uuid')||b.uuid===board),at+'/uuid');
    boardNames.delete(b.name);
    const basis=Object.hasOwn(b,'uuid')?'host-board-uuid':'manifest-bound-host-board-uuid-unavailable';
    if(board===context.board_uuid)check(context.board_identity===basis,at+' board identity');
    boards.push({uuid:board,name:b.name,board_identity:basis,host_pointer:at});
    const schAt=at+'/schematic',sch=node(b.schematic,schAt,['parentBoardName','parentProjectUuid','page']);
    check(sch.itemType==='Schematic'&&sch.parentProjectUuid===id&&sch.parentBoardName===b.name&&Array.isArray(sch.page),schAt);
    const bound=match(sch,schAt,'SCH',board);
    documents.push(bound);
    for(const [j,p] of sch.page.entries()){
      const pageAt=schAt+'/page/'+j,page=node(p,pageAt,['parentSchematicUuid','showTitleBlock','titleBlockData']);
      check(page.itemType==='Schematic Page'&&page.parentSchematicUuid===bound.uuid,pageAt);
      documents.push(match(page,pageAt,'SCH_PAGE',board,bound.uuid));
    }
    if(b.pcb!=null)documents.push(pcb(b.pcb,at+'/pcb',board,b.name));
  }
  check(!boardNames.size&&!remaining.size,'missing board or document '+(boardNames.values().next().value??remaining.keys().next().value));
  check(documents.some(d=>d.doc_type==='SCH_PAGE'&&d.uuid===context.page_uuid&&d.board===context.board_uuid),'active page');
  // These top-level hints do not define the folder inventory. Keep discrepancies visible.
  const hints=[];
  const {pcb_count,default_sheet}=project.manifest;
  if(Object.hasOwn(project.manifest,'pcb_count')&&pcb_count!==Object.keys(profile.pcbs!).length)
    hints.push('pcb_count-differs-from-profile');
  if(default_sheet!==undefined&&default_sheet!==''&&(typeof default_sheet!=='string'||!Object.hasOwn(profile.sheets!,default_sheet)))
    hints.push('default_sheet-not-in-profile');
  return {schema_version:1,kind:'native-e5-project-tree',state:'candidate',scope:'reader-tree-and-folder-identities',
    manifest_hint_discrepancies:hints,
    manifest_sha256:project.revision_witness.manifest.sha256,boards,documents,
    summary:{boards:boards.length,schematics:documents.filter(d=>d.doc_type==='SCH').length,
      pages:documents.filter(d=>d.doc_type==='SCH_PAGE').length,assigned_pcbs:documents.filter(d=>d.doc_type==='PCB'&&d.board).length,
      unassigned_pcbs:documents.filter(d=>d.reason==='unassigned-pcb-not-analyzed').length,
      panels:documents.filter(d=>d.doc_type==='PANEL').length,simulation_files_outside_tree:simulations.length},
    outside_tree:simulations,auxiliary_files:project.auxiliary_files,
    engineering_gate:'blocked',engineering_verified:false,producer_authenticated:false,
    revision_authority:'unknown',enet_page_scope:'unknown',hierarchy_coverage:'unknown',simulation_coverage:'unknown',
    design_wide_coverage:'unverified',electrical_verification:'not-run'};
}
