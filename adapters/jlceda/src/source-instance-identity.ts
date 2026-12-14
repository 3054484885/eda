/** Stable instance declaration projection shared across native source containers. */
import {createHash} from 'node:crypto';
import {stableJson} from './project-tree.js';
import type {SourceDocument} from './source-snapshot.js';

export function sourceInstanceIdentity(document:SourceDocument,componentId:string){
 if(document.doc_type!=='SCH_PAGE'||!componentId)throw Error('Bound schematic page and component required');
 const components=document.atoms.filter(a=>!a.deleted&&a.type==='COMPONENT'&&a.id===componentId);
 if(components.length!==1||typeof components[0]!.data?.partId!=='string'||!components[0]!.data!.partId)
  throw Error('Unique selected component and explicit subpart required');
 const componentData=components[0]!.data!;
 const attributes=document.atoms.filter(a=>!a.deleted&&a.type==='ATTR'&&a.data?.parentId===componentId);
 if(attributes.length>4096||attributes.some(a=>typeof a.data?.key!=='string'||!a.data.key))
  throw Error('Bounded keyed instance attributes required');
 const projection={schema_version:1,document_uuid:document.uuid,component_id:componentId,part_id:componentData.partId,
  embedded_attrs_present:Object.hasOwn(componentData,'attrs'),embedded_attrs:componentData.attrs??null,
  attributes:attributes.map(a=>({id:a.id,key:a.data!.key,value_present:Object.hasOwn(a.data!,'value'),value:a.data!.value??null}))
   .sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0)};
 const bytes=stableJson(projection);
 return {sha256:createHash('sha256').update(bytes).digest('hex'),component_id:componentId,part_id:projection.part_id,
  attribute_count:attributes.length,projection};
}
