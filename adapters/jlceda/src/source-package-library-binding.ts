/** Equality for selected library declarations, not a project/host identity proof. */
import type {verifyLibraryImportEvidence} from './library-import-evidence.js';
import type {SourceDocument} from './source-snapshot.js';
import {stableJson} from './project-tree.js';

type Obj=Record<string,unknown>;
type Row={type:string;id:string;shell:Obj;data:Obj|null};
type Evidence=ReturnType<typeof verifyLibraryImportEvidence>;
const yFields:Readonly<Record<string,readonly string[]>>={CANVAS:[],PIN:['y'],ATTR:['y'],RECT:['dotY1','dotY2']};
function rowProjection(row:Row,symbol:boolean){
 const {ticket:_ticket,...shell}=row.shell;
 if(!row.data)throw Error('Package witness cannot bind a deleted library declaration');
 const data={...row.data};
 if(symbol&&Object.hasOwn(data,'yAxisDirection')){
  const fields=Object.hasOwn(yFields,row.type)?yFields[row.type]:undefined;
  if(!fields||!['up','down'].includes(data.yAxisDirection as string))throw Error('Unsupported library axis declaration');
  if(row.type==='CANVAS'&&data.originY!==0)throw Error('Unsupported library canvas origin');
  if(Object.hasOwn(data,'rotation')&&![0,180].includes(data.rotation as number))throw Error('Unsupported library axis rotation');
  for(const field of fields){
   const value=data[field];
   if(row.type==='ATTR'&&value===null&&data.x===null)continue;
   if(typeof value!=='number'||!Number.isFinite(value))throw Error('Unsupported library axis coordinate');
   if(data.yAxisDirection==='up')data[field]=-value;
  }
  delete data.yAxisDirection;
 }
 return {shell,data};
}
function headerProjection(header:Obj){
 const {client:_client,...rest}=header;
 return rest;
}
export function compareBoundPackageLibrary(documents:SourceDocument[],evidence:Evidence){
 const device=evidence.device.target_document;
 const sourceLibraries=[{type:'DEVICE',uuid:device.uuid,header:device.header,rows:device.atoms},
  ...evidence.libraries.map(l=>({type:l.binding.docType,uuid:l.binding.targetUuid,header:l.target.headers[0]?.data,rows:l.target.rows}))];
 for(const library of sourceLibraries){
  const matches=documents.filter(doc=>doc.uuid===library.uuid&&doc.doc_type===library.type);
  const local=matches[0];
  if(matches.length!==1||!local||!library.header)throw Error('Package witness requires selected local '+library.type+' document');
  const expected=new Map(library.rows.map(row=>[row.id,row]));
  const symbol=library.type==='SYMBOL';
  if(stableJson(headerProjection(local.header))!==stableJson(headerProjection(library.header))||
   local.atoms.length!==expected.size||local.atoms.some(atom=>{
    const other=expected.get(atom.id);
    return !other||stableJson(rowProjection(atom,symbol))!==stableJson(rowProjection(other,symbol));
   }))throw Error('Package witness selected local '+library.type+' declarations differ from archive');
 }
}
