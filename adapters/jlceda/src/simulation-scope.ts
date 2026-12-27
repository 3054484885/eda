/** Read-only comparison. A repeated designator never joins electrical identities. */
import {parseStrictJson} from './strict-json.js';
import {observeProjectReadOnly} from './source-project.js';
import {observeSource,type SourceAtom} from './source-snapshot.js';

function claims(attributes:SourceAtom[],key:string) {
  const values=attributes.filter(a=>a.data?.key===key).map(a=>({line:a.line,value:a.data!.value}));
  const value=values[0]?.value;
  const state=values.length===0?'missing':values.length>1?'ambiguous':typeof value!=='string'?'invalid':
    !value.trim()?'blank':value!==value.trim()?'invalid':'observed';
  return {state,values};
}
function component({id,line,attributes}:{id:string;line:number;attributes:SourceAtom[]}) {
  return {id,line,designator:claims(attributes,'Designator'),device:claims(attributes,'Device'),
    unique_id:claims(attributes,'Unique ID')};
}
function names(c:ReturnType<typeof component>) {
  return new Set(c.designator.values.flatMap(({value})=>typeof value==='string'&&value.trim()?[value]:[]));
}

export function auditSimulationScope(manifestPath:string,files:ReadonlyMap<string,Buffer>) {
  const project=observeProjectReadOnly(manifestPath,files);
  const pages=project.bindings.filter(b=>b.doc_type==='SCH_PAGE');
  const byName=new Map<string,number[]>();
  const pageComponents=pages.flatMap(b=>b.observation.views.find(v=>v.uuid===b.uuid)!.components
    .map(c=>({page_uuid:b.uuid,...component(c)})));
  pageComponents.forEach((c,i)=>{
    for(const name of names(c)) {
      const hits=byName.get(name)??[];
      hits.push(i);byName.set(name,hits);
    }
  });
  let references=0;
  const matches=new Set<number>();
  const documents=project.excluded_design_files.filter(e=>e.reason==='simulation-not-analyzed').map(entry=>{
    // Keep original line numbers. Embedded library rows may have non-integer
    // tickets; never relax observeSource or interpret those rows as instances.
    const rows=new TextDecoder('utf-8',{fatal:true}).decode(files.get(entry.path)!).split('\n');
    const unparsed_rows:number[]=[];
    let primary=true;
    const slice=rows.map((row,i)=>{
      if(!row.trim())return '';
      if(primary&&i+1>=entry.head_line) {
        if(i+1===entry.head_line)return row;
        const shell=parseStrictJson(row.slice(0,row.indexOf('||'))) as {type:string};
        if(shell.type!=='DOCHEAD')return row;
        primary=false;
      }
      unparsed_rows.push(i+1);return '';
    });
    const doc=observeSource(Buffer.from(slice.join('\n'))).documents[0]!;
    if(doc.uuid!==entry.uuid||doc.doc_type!==entry.doc_type)throw Error('Unexpected simulation slice');
    const attributes=new Map<string,SourceAtom[]>(),unparsed_atoms:number[]=[],wire_lines:number[]=[];
    const instances=doc.atoms.filter(a=>!a.deleted&&a.type==='COMPONENT');
    for(const a of instances)attributes.set(a.id,[]);
    for(const a of doc.atoms) {
      const parent=a.data?.parentId;
      if(a.deleted)unparsed_atoms.push(a.line);
      else if(a.type==='WIRE')wire_lines.push(a.line);
      else if(a.type==='ATTR'&&typeof parent==='string'&&attributes.has(parent)&&
        ['Designator','Device','Unique ID'].some(key=>key===a.data?.key))attributes.get(parent)!.push(a);
      else if(a.type!=='COMPONENT'&&a.type!=='META')unparsed_atoms.push(a.line);
    }
    const components=instances.map(a=>{
      const c=component({...a,attributes:attributes.get(a.id)!});
      const same=new Set<number>();
      for(const name of names(c))for(const index of byName.get(name)??[]) {
        if(++references>100000)throw Error('Too many simulation designator comparisons');
        same.add(index);matches.add(index);
      }
      return {...c,identity:'unverified',same_designator:[...same]};
    });
    const group=entry.doc_type==='SIMULATION_SCH';
    const profile=project.manifest.profile as Record<string,Record<string,Record<string,unknown>>>;
    const declared=profile[group?'simSchematics':'simulations']![entry.uuid]!.version??null;
    return {...entry,manifest_version:declared,header_version:doc.header.version??null,
      unparsed_rows,unparsed_atoms,components,wire_lines};
  });
  return {schema_version:1,kind:'jlceda-simulation-scope-audit',manifest_path:manifestPath,
    inventory:project.inventory,documents,pages:pages.map(({path,uuid})=>({path,uuid})),
    page_matches:[...matches].map(index=>({index,...pageComponents[index]})),
    summary:{simulation_files:documents.length,components:documents.reduce((n,d)=>n+d.components.length,0),
      electrical_coverage:'unknown',revision_authority:'unknown',simulation:'not-run',engineering_verified:false}};
}
