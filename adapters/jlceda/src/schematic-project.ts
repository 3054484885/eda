/** Folder candidate assembly for the installed Professional reader; host acceptance is separate. */
import {createHash} from 'node:crypto';
import {generateSchematicSource} from './schematic-source.js';
import {resolveSchematicProjectInput} from './schematic-composition.js';

export interface SchematicProjectCandidate {
  files:Record<string,string>;
  identities:{board:string;schematic:string;sheet:string};
  state:'candidate';
  host_verification:'not-run';
}

export function generateSchematicProject(plan:unknown):SchematicProjectCandidate {
  const result=generateSchematicSource(resolveSchematicProjectInput(plan).plan);
  const header=result.atoms.find(a=>a.doc_type==='SCH_PAGE'&&a.type==='DOCHEAD')!;
  const meta=result.atoms.find(a=>a.doc_type==='SCH_PAGE'&&a.type==='META')!;
  const schematic=meta.data.schematic as string,sheet=header.data.uuid as string,client=header.data.client as string;
  const board=createHash('sha256').update(JSON.stringify(['jlceda-folder-board-v1',schematic])).digest('hex').slice(0,16);
  if([schematic,sheet,...result.atoms.filter(a=>a.type==='DOCHEAD').map(a=>a.data.uuid)].includes(board))throw new Error('Board identity collision');
  const schTitle='Schematic1',sheetTitle='P1',projectTitle='GeneratedSchematic';
  // Titles map to fixed safe filenames; human circuit title remains in source description/manifest content.
  const atoms=result.atoms.map(a=>a.doc_type==='SCH_PAGE'&&a.type==='META'?{...a,data:{...a.data,title:sheetTitle}}:a);
  let ticket=0;
  const source=atoms.map(a=>{if(a.type==='DOCHEAD')ticket=0;return JSON.stringify({type:a.type,ticket:++ticket,...(a.id===undefined?{}:{id:a.id})})+'||'+JSON.stringify(a.data)+'|\n';}).join('');
  const record=(type:string,data:unknown,id?:string)=>JSON.stringify({type,ticket:type==='DOCHEAD'?1:2,...(id?{id}:{})})+'||'+JSON.stringify(data)+'|\n';
  const config=record('DOCHEAD',{docType:'SCH',client,uuid:schematic})+record('META',{title:schTitle,source:'',board,zIndex:null},'META');
  const manifest={name:projectTitle,owner_uuid:'',creator_uuid:'',modifier_uuid:'',format:'folder',content:meta.data.title,archive:false,cbb_project:0,thumb:'',ticket:1,g_ticket:1,boards:[],block_symbol_attrs_groups:{},default_sheet:'',branch_uuid:'',pcb_count:0,profile:{boards:{[board]:{uuid:board,title:'Board1',zIndex:1}},schematics:{[schematic]:{uuid:schematic,name:schTitle,board,source:''}},sheets:{[sheet]:{uuid:sheet,title:sheetTitle,schematic_uuid:schematic,zIndex:1,source:''}},pcbs:{},panels:{},blockSymbols:{},simSchematics:{},simulations:{}}};
  return {files:{'GeneratedSchematic.eprj3':JSON.stringify(manifest,null,2)+'\n','sch/Schematic1/Schematic1.ecfg':config,'sch/Schematic1/P1.esch2':source},identities:{board,schematic,sheet},state:'candidate',host_verification:'not-run'};
}
