import {createHash} from 'node:crypto';

type JsonObject=Record<string,unknown>;
export interface EpruSemanticDiff {path:string;reason:string;before:unknown;after:unknown;}
export interface EpruSemanticComparison {
 schema_version:1; kind:'jlceda-epru-semantic-comparison'|'jlceda-epru-cross-process-comparison'; state:'unchanged'|'allowed-container-revision'|'changed';
 before_sha256:string; after_sha256:string; differences:EpruSemanticDiff[];
 allowed_paths:string[]; limits:string[];
}

export interface EpruArchiveSemanticComparison extends EpruSemanticComparison {
 before_archive_sha256:string; after_archive_sha256:string;
 before_archive_size:number; after_archive_size:number;
}

const sha=(text:string)=>createHash('sha256').update(Buffer.from(text,'utf8')).digest('hex');
const object=(v:unknown):v is JsonObject=>typeof v==='object'&&v!==null&&!Array.isArray(v);
const canonical=(v:unknown):unknown=>Array.isArray(v)?v.map(canonical):object(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
const equal=(a:unknown,b:unknown)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b));

function parseRow(raw:string,line:number,allowFinalUnterminated=false){
 const text=raw.endsWith('\r')?raw.slice(0,-1):raw;
 if(!text) return null;
 const terminated=text.endsWith('|');
 if(!terminated&&(!allowFinalUnterminated||!text.endsWith('}'))) throw Error(`EPRU row ${line} missing terminator`);
 const row=terminated?text.slice(0,-1):text;
 const sep=row.indexOf('||');
 if(sep<0) throw Error(`EPRU row ${line} missing separator`);
 let shell:unknown,data:unknown;
 try{shell=JSON.parse(row.slice(0,sep));data=row.slice(sep+2)===''?null:JSON.parse(row.slice(sep+2));}
 catch{throw Error(`EPRU row ${line} invalid JSON`);}
 if(!object(shell)||typeof shell.type!=='string') throw Error(`EPRU row ${line} invalid shell`);
 if(data!==null&&!object(data)) throw Error(`EPRU row ${line} invalid payload`);
 return {shell,data,line};
}

function diffValue(before:unknown,after:unknown,path:string,diffs:EpruSemanticDiff[],allowed:string[],
  allowedPaths:ReadonlySet<string>|undefined){
 if(equal(before,after)) return;
 // The allow-list is supplied only for the payload of a SCH DOCHEAD.  Keep
 // exact absolute paths here so a COMPONENT/ATTR/WIRE field named version or
 // updateTime cannot inherit the document-header exception.
 if(allowedPaths?.has(path)){allowed.push(path);return;}
 if(object(before)&&object(after)){
  const keys=new Set([...Object.keys(before),...Object.keys(after)]);
  for(const key of [...keys].sort()) diffValue(before[key],after[key],path+'.'+key,diffs,allowed,allowedPaths);
  return;
 }
 diffs.push({path,reason:'semantic-content-changed',before,after});
}

/** Compare two decoded EPRU source texts. Only SCH DOCHEAD revision metadata may vary. */
export function compareEpruSemantic(beforeText:string,afterText:string):EpruSemanticComparison{
 if(typeof beforeText!=='string'||typeof afterText!=='string') throw Error('EPRU source text must be strings');
 if(Buffer.byteLength(beforeText,'utf8')>8*1024*1024||Buffer.byteLength(afterText,'utf8')>8*1024*1024)
  throw Error('EPRU source text exceeds bounded comparison size');
 const beforeLines=beforeText.split('\n').filter(line=>line.trim()!=='');
 const afterLines=afterText.split('\n').filter(line=>line.trim()!=='');
 if(beforeLines.length>100000||afterLines.length>100000) throw Error('EPRU record count exceeds bounded comparison size');
 const differences:EpruSemanticDiff[]=[],allowed_paths:string[]=[];
 if(beforeLines.length!==afterLines.length) differences.push({path:'$',reason:'record-count-changed',before:beforeLines.length,after:afterLines.length});
 const n=Math.max(beforeLines.length,afterLines.length);
 for(let i=0;i<n;i++){
  const left=parseRow(beforeLines[i]??'',i+1),right=parseRow(afterLines[i]??'',i+1);
  if(!left||!right){differences.push({path:`$[${i}]`,reason:'record-missing',before:left,after:right});continue;}
  if(left.shell.type==='DOCHEAD'&&right.shell.type==='DOCHEAD'){
   const lb=object(left.data)?left.data:{};const rb=object(right.data)?right.data:{};
   const bType=typeof lb.docType==='string'?lb.docType:'';const aType=typeof rb.docType==='string'?rb.docType:'';
   if(bType!==aType) differences.push({path:`$[${i}].docType`,reason:'document-type-changed',before:bType,after:aType});
   diffValue(left.shell,right.shell,`$[${i}].shell`,differences,allowed_paths,undefined);
   const allowed = bType==='SCH' ? new Set([`$[${i}].payload.version`,`$[${i}].payload.updateTime`]) : undefined;
   diffValue(lb,rb,`$[${i}].payload`,differences,allowed_paths,allowed);
  }else{
   if(left.shell.type!==right.shell.type) differences.push({path:`$[${i}].type`,reason:'record-type-changed',before:left.shell.type,after:right.shell.type});
   diffValue(left.shell,right.shell,`$[${i}].shell`,differences,allowed_paths,undefined);
   diffValue(left.data,right.data,`$[${i}].payload`,differences,allowed_paths,undefined);
  }
 }
 const state=differences.length?'changed':allowed_paths.length?'allowed-container-revision':'unchanged';
 return {schema_version:1,kind:'jlceda-epru-semantic-comparison',state,before_sha256:sha(beforeText),after_sha256:sha(afterText),
  differences,allowed_paths:[...new Set(allowed_paths)].sort(),limits:['EPRU text comparison only; ZIP member metadata and archive bytes remain separately hashed.','Only SCH DOCHEAD payload version/updateTime changes are allowed.']};
}

/**
 * Compare EPRU source emitted by two independent read-only hosts.
 *
 * This is a cross-process readback normalization only. It is deliberately
 * separate from compareEpruSemantic and must never be used as a save
 * authorization rule. Every DOCHEAD payload may revise only its top-level
 * client/version/updateTime fields; all record order, shells, identities and
 * other payload fields remain semantic content.
 */
export function compareEpruCrossProcessSemantic(beforeText:string,afterText:string):EpruSemanticComparison{
 if(typeof beforeText!=='string'||typeof afterText!=='string') throw Error('EPRU source text must be strings');
 if(Buffer.byteLength(beforeText,'utf8')>8*1024*1024||Buffer.byteLength(afterText,'utf8')>8*1024*1024)
  throw Error('EPRU source text exceeds bounded comparison size');
 const beforeLines=beforeText.split('\n').filter(line=>line.trim()!=='');
 const afterLines=afterText.split('\n').filter(line=>line.trim()!=='');
 if(beforeLines.length>100000||afterLines.length>100000) throw Error('EPRU record count exceeds bounded comparison size');
 const differences:EpruSemanticDiff[]=[],allowed_paths:string[]=[];
 if(beforeLines.length!==afterLines.length) differences.push({path:'$',reason:'record-count-changed',before:beforeLines.length,after:afterLines.length});
 const n=Math.max(beforeLines.length,afterLines.length);
 for(let i=0;i<n;i++){
  // Official read-only exports may end immediately after the final JSON object.
  const left=parseRow(beforeLines[i]??'',i+1,i===beforeLines.length-1&&beforeText.endsWith('}'));
  const right=parseRow(afterLines[i]??'',i+1,i===afterLines.length-1&&afterText.endsWith('}'));
  if(!left||!right){differences.push({path:`$[${i}]`,reason:'record-missing',before:left,after:right});continue;}
  if(left.shell.type==='DOCHEAD'&&right.shell.type==='DOCHEAD'){
   const lb=object(left.data)?left.data:{};const rb=object(right.data)?right.data:{};
   const bType=typeof lb.docType==='string'?lb.docType:'';const aType=typeof rb.docType==='string'?rb.docType:'';
   if(bType!==aType) differences.push({path:`$[${i}].docType`,reason:'document-type-changed',before:bType,after:aType});
   diffValue(left.shell,right.shell,`$[${i}].shell`,differences,allowed_paths,undefined);
   const allowed=new Set([`$[${i}].payload.client`,`$[${i}].payload.version`,`$[${i}].payload.updateTime`]);
   diffValue(lb,rb,`$[${i}].payload`,differences,allowed_paths,allowed);
  }else{
   if(left.shell.type!==right.shell.type) differences.push({path:`$[${i}].type`,reason:'record-type-changed',before:left.shell.type,after:right.shell.type});
   diffValue(left.shell,right.shell,`$[${i}].shell`,differences,allowed_paths,undefined);
   diffValue(left.data,right.data,`$[${i}].payload`,differences,allowed_paths,undefined);
  }
 }
 const state=differences.length?'changed':allowed_paths.length?'allowed-container-revision':'unchanged';
 return {schema_version:1,kind:'jlceda-epru-cross-process-comparison',state,before_sha256:sha(beforeText),after_sha256:sha(afterText),
  differences,allowed_paths:[...new Set(allowed_paths)].sort(),limits:['Cross-process readback normalization only; never a save authorization rule.','Only DOCHEAD payload top-level client/version/updateTime changes are allowed.']};
}

/**
 * Attach the immutable EPRO2 archive identity to the EPRU semantic result.
 * The archive bytes remain evidence even when the EPRU revision is allowed.
 */
export function attachEpruArchiveEvidence(comparison:EpruSemanticComparison,
  beforeArchive:{sha256:string;size:number},afterArchive:{sha256:string;size:number}):EpruArchiveSemanticComparison{
 if(!/^[a-f0-9]{64}$/.test(beforeArchive.sha256)||!/^[a-f0-9]{64}$/.test(afterArchive.sha256))
  throw Error('Archive SHA-256 evidence must be canonical');
 if(!Number.isSafeInteger(beforeArchive.size)||beforeArchive.size<1||!Number.isSafeInteger(afterArchive.size)||afterArchive.size<1)
  throw Error('Archive size evidence must be bounded positive integers');
 return {...comparison,before_archive_sha256:beforeArchive.sha256,after_archive_sha256:afterArchive.sha256,
  before_archive_size:beforeArchive.size,after_archive_size:afterArchive.size};
}
