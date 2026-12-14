/** Equality for selected library declarations, not a project/host identity proof. */
import type {verifyLibraryImportEvidence} from './library-import-evidence.js';
import type {SourceDocument} from './source-snapshot.js';
import {stableJson} from './project-tree.js';

type Obj=Record<string,unknown>;
type Row={type:string;id:string;shell:Obj;data:Obj|null};
type Evidence=ReturnType<typeof verifyLibraryImportEvidence>;
const yFields:Readonly<Record<string,readonly string[]>>={CANVAS:[],PIN:['y'],ATTR:['y'],RECT:['dotY1','dotY2']};
const finite=(value:unknown):value is number=>typeof value==='number'&&Number.isFinite(value);
function rowProjection(row:Row,normalizeAxis:boolean){
 const {ticket:_ticket,...shell}=row.shell;
 if(!row.data)throw Error('Package witness cannot bind a deleted library declaration');
 const data={...row.data};
 if(normalizeAxis){
  const fields=Object.hasOwn(yFields,row.type)?yFields[row.type]:undefined;
  const axis=Object.hasOwn(data,'yAxisDirection')?data.yAxisDirection:'down';
  if(!fields||(axis!=='up'&&axis!=='down'))throw Error('Unsupported library axis declaration');
  if(row.type==='CANVAS'&&(data.originX!==0||data.originY!==0))throw Error('Unsupported library canvas origin');
  if(Object.hasOwn(data,'rotation')&&data.rotation!==0&&data.rotation!==180)throw Error('Unsupported library axis rotation');
  const pairedNull=row.type==='ATTR'&&data.x===null&&data.y===null;
  const xFields=row.type==='RECT'?['dotX1','dotX2']:row.type==='CANVAS'?[]:['x'];
  if(!pairedNull&&xFields.some(field=>!finite(data[field])))throw Error('Unsupported library axis coordinate');
  for(const field of fields){
   if(pairedNull)continue;
   const value=data[field];
   if(!finite(value))throw Error('Unsupported library axis coordinate');
   if(axis==='up')data[field]=-value;
  }
  delete data.yAxisDirection;
 }
 return {shell,data};
}
function equivalentRow(local:Row,archive:Row,symbol:boolean){
 const localAxis=local.data!==null&&Object.hasOwn(local.data,'yAxisDirection');
 const archiveAxis=archive.data!==null&&Object.hasOwn(archive.data,'yAxisDirection');
 const normalize=symbol&&(localAxis||archiveAxis);
 // The axis-less side of the observed conversion is the official archive.
 if(normalize&&!localAxis)throw Error('Unsupported library axis declaration');
 return stableJson(rowProjection(local,normalize))===stableJson(rowProjection(archive,normalize));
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
    return !other||!equivalentRow(atom,other,symbol);
   }))throw Error('Package witness selected local '+library.type+' declarations differ from archive');
 }
}
