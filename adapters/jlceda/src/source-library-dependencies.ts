/** Known DEVICE META library dependencies only; never apply instance inheritance. */
import type {SourceBinding} from './source-context.js';

const object=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v);
export function observeLibraryDependencies(binding:SourceBinding,rootIds:string[]){
 const documents=new Map(binding.observation.documents.map(d=>[d.uuid,d]));
 const included=new Set<string>(),pending=[...new Set(rootIds)];
 const edges:Array<{from:string;key:string;value:unknown;state:string;source:{path:string;sha256:string;document_uuid:string;document_type:string;line:number;atom_id:string;field:string}}>=[];
 const issues:Array<{document_uuid:string;state:string}>=[];
 for(let i=0;i<pending.length;i++){
  const id=pending[i]!;if(included.has(id))continue;
  const doc=documents.get(id);if(!doc)throw new Error('Dependency root document absent');
  included.add(id);
  if(included.size>4096)throw new Error('Library dependency document limit exceeded');
  if(doc.doc_type!=='DEVICE')continue;
  const metadata=doc.atoms.filter(a=>!a.deleted&&a.type==='META');
  if(metadata.length!==1)issues.push({document_uuid:id,state:metadata.length?'ambiguous-device-metadata':'missing-device-metadata'});
  for(const meta of metadata){
   const attrs=meta.data?.attributes;
   if(!object(attrs)){issues.push({document_uuid:id,state:'invalid-device-attributes'});continue;}
   for(const [key,expected] of [['Symbol','SYMBOL'],['Footprint','FOOTPRINT']] as const){
    if(!Object.hasOwn(attrs,key)){issues.push({document_uuid:id,state:'missing-'+key});continue;}
    const value=attrs[key],target=typeof value==='string'?documents.get(value):undefined;
    const state=typeof value!=='string'?'invalid-reference':value===''?'empty-reference':!target?'missing-document':target.doc_type!==expected?'wrong-document-type':'observed-reference';
    edges.push({from:id,key,value,state,source:{path:binding.path,sha256:binding.observation.source.sha256,
     document_uuid:id,document_type:doc.doc_type,line:meta.line,atom_id:meta.id,field:'/attributes/'+key}});
    if(state==='observed-reference'&&!included.has(value as string))pending.push(value as string);
    if(edges.length>8192)throw new Error('Library dependency edge limit exceeded');
   }
  }
 }
 return {schema_version:1,kind:'jlceda-known-library-dependencies',roots:[...new Set(rootIds)],edges,issues,
  documents:binding.observation.documents.filter(d=>included.has(d.uuid)).map(d=>({
   source:{path:binding.path,sha256:binding.observation.source.sha256,document_uuid:d.uuid,document_type:d.doc_type,line:d.start_line},document:d})),
  summary:{documents:included.size,edges:edges.length,unresolved_edges:edges.filter(e=>e.state!=='observed-reference').length,metadata_issues:issues.length},
  scope:'known-device-meta-symbol-footprint-only',closure:'not-verified',inheritance:'not-applied',pin_mapping:'not-verified',
  limits:['All META claims retained even when metadata is ambiguous; resolved edges only establish source references, not effective inheritance.',
   'Unknown dependency fields, external assets, source revisions and native pin-map semantics are not resolved. Full library source documents remain attached.',
   'No host import, editable generation, persistence or electrical/physical validation.']};
}
