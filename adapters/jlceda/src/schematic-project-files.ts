import {lstat,readFile,readdir,realpath} from 'node:fs/promises';
import {win32} from 'node:path';
import {parseEnvelope,requireDPath} from './probe.js';

const paths=['sch/Schematic1/Schematic1.ecfg','sch/Schematic1/P1.esch2','GeneratedSchematic.eprj3'];
/** Persist dependencies first. A failure before the manifest leaves no project entry point. */
export async function writeProjectFiles(files:Record<string,string>,write:(path:string,source:string)=>Promise<void>):Promise<void>{
 if(Object.keys(files).length!==3||paths.some(p=>typeof files[p]!=='string'))throw new Error('Unexpected project file set');
 for(const p of paths)await write(p,files[p]!);
}
function decode(s:string):any{JSON.parse(s);return parseEnvelope('{"ok":true,"value":'+s+'}');}
function check(v:unknown,message:string):asserts v {if(!v)throw new Error(message);}
/** Independent bounded disk inspection of the supported three-file subset, not host readback. */
export async function inspectSchematicProjectDirectory(directory:string):Promise<{state:'consistent-candidate';files:3;host_verification:'not-run'}>{
 const rootStat=await lstat(requireDPath(directory));check(rootStat.isDirectory()&&!rootStat.isSymbolicLink(),'Linked/non-directory project root');
 const root=requireDPath(await realpath(requireDPath(directory)));
 check(win32.basename(root)==='GeneratedSchematic','Project folder identity mismatch');
 for(const [part,names]of [['',['GeneratedSchematic.eprj3','sch']],['sch',['Schematic1']],['sch/Schematic1',['P1.esch2','Schematic1.ecfg']]] as const){
  const actual=(await readdir(win32.join(root,part))).sort();check(JSON.stringify(actual)===JSON.stringify([...names].sort()),'Unexpected or missing project entries');
  const st=await lstat(win32.join(root,part));check(st.isDirectory()&&!st.isSymbolicLink(),'Linked/non-directory project path');
 }
 const contents=new Map<string,string>();
 for(const p of paths){const file=win32.join(root,p),st=await lstat(file);check(st.isFile()&&!st.isSymbolicLink()&&st.size<=4*1024*1024,'Linked/non-file or oversized project member');check(requireDPath(await realpath(file)).toLowerCase()===file.toLowerCase(),'Resolved member path differs');const bytes=await readFile(file);check(bytes.length<=4*1024*1024,'Project member grew beyond limit');contents.set(p,new TextDecoder('utf-8',{fatal:true}).decode(bytes));}
 const manifest=decode(contents.get(paths[2]!)!);
 check(manifest.format==='folder'&&manifest.name==='GeneratedSchematic','Manifest format/name mismatch');
 check(manifest.profile&&typeof manifest.profile==='object','Manifest profile missing');
 const entries=(x:any):[string,any][]=>{check(x&&typeof x==='object'&&!Array.isArray(x),'Profile map required');return Object.entries(x);};
 const boards=entries(manifest.profile.boards),schematics=entries(manifest.profile.schematics),sheets=entries(manifest.profile.sheets);
 check(boards.length===1&&schematics.length===1&&sheets.length===1,'Expected single board/schematic/page');
 const [board,b]=boards[0]!,[sch,s]=schematics[0]!,[sheet,p]=sheets[0]!;
 check(/^[a-f0-9]{16}$/.test(board)&&/^[a-f0-9]{16}$/.test(sch)&&/^[a-f0-9]{16}$/.test(sheet)&&new Set([board,sch,sheet]).size===3,'Invalid hierarchy identities');
 check(b.uuid===board&&s.uuid===sch&&p.uuid===sheet&&s.board===board&&p.schematic_uuid===sch&&s.name==='Schematic1'&&p.title==='P1','Profile hierarchy mismatch');
 check(manifest.pcb_count===0&&entries(manifest.profile.pcbs).length===0&&entries(manifest.profile.panels).length===0,'Unsupported PCB/panel declaration');
 const parse=(source:string)=>{check(source.endsWith('|\n')&&!source.includes('\r'),'Native source LF record framing required');return source.slice(0,-1).split('\n').map(line=>{const at=line.indexOf('||');check(at>0&&line.endsWith('|'),'Malformed record');return {outer:decode(line.slice(0,at)),data:decode(line.slice(at+2,-1))};});};
 const config=parse(contents.get(paths[0]!)!),page=parse(contents.get(paths[1]!)!);
 check(config.length===2&&config[0]!.outer.type==='DOCHEAD'&&config[0]!.data.docType==='SCH'&&config[0]!.data.uuid===sch&&config[1]!.outer.type==='META'&&config[1]!.data.board===board&&config[1]!.data.title==='Schematic1','Parent source disagrees with manifest');
 const heads=page.filter(r=>r.outer.type==='DOCHEAD'&&r.data.docType==='SCH_PAGE');check(heads.length===1&&heads[0]!.data.uuid===sheet,'Page identity mismatch');
 const i=page.indexOf(heads[0]!);const metas=page.slice(i+1).filter(r=>r.outer.type==='META');check(metas.length===1&&metas[0]!.data.schematic===sch&&metas[0]!.data.title==='P1','Page parent/title mismatch');
 return {state:'consistent-candidate',files:3,host_verification:'not-run'};
}
