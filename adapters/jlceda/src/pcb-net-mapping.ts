import type {planRoutes} from './pcb-route-plan.js';
import {sourceBindings,type BoundProject} from './source-context.js';

type RoutePlan=ReturnType<typeof planRoutes>;
type Mapping={source:string;target:string;basis:string};

export type TargetNetDeclaration={pcb_uuid:string;path:string;source_sha256:string;line:number;id:string;name:string};

/** Only an active, exactly identified NET atom in the explicitly bound PCB counts. */
export function observeTargetPcbNets(project:BoundProject,pcbUuid:string):TargetNetDeclaration[]{
 const matches=sourceBindings(project).filter(b=>b.uuid===pcbUuid&&b.doc_type==='PCB');
 if(matches.length!==1)throw new Error('Target PCB binding must be unique');
 const binding=matches[0]!,document=binding.observation.documents.filter(d=>d.uuid===pcbUuid&&d.doc_type==='PCB');
 if(document.length!==1)throw new Error('Target PCB source document must be unique');
 return document[0]!.atoms.filter(a=>!a.deleted&&a.type==='NET').flatMap(a=>{
  let identity:unknown;
  try{identity=JSON.parse(a.id);}catch{throw new Error('Unsupported target PCB NET identity');}
  if(!Array.isArray(identity)||identity.length!==2||identity[0]!=='NET'||typeof identity[1]!=='string'||identity[1].length===0)
   throw new Error('Unsupported target PCB NET identity');
  return [{pcb_uuid:pcbUuid,path:binding.path,source_sha256:binding.observation.source.sha256,line:a.line,id:a.id,name:identity[1]}];
 });
}

function keys(value:Record<string,unknown>,allowed:string[]){
 const actual=Object.keys(value).sort(),expected=[...allowed].sort();
 if(actual.length!==expected.length||actual.some((v,i)=>v!==expected[i]))throw new Error('Invalid PCB net mapping keys');
}
function text(value:unknown){return typeof value==='string'&&value.length>0&&value.length<=256&&!/[\r\n]/u.test(value)}

export function parsePcbNetMapping(value:unknown):Mapping[]{
 if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('Invalid PCB net mapping');
 const root=value as Record<string,unknown>;keys(root,['schema_version','mappings']);
 if(root.schema_version!==1||!Array.isArray(root.mappings)||root.mappings.length>4096)throw new Error('Invalid PCB net mapping');
 const seenSource=new Set<string>(),seenTarget=new Set<string>();
 return root.mappings.map(raw=>{
  if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new Error('Invalid PCB net mapping row');
  const row=raw as Record<string,unknown>;keys(row,['basis','source','target']);
  if(!text(row.source)||!text(row.target)||!text(row.basis))throw new Error('Invalid PCB net mapping text');
  const source=row.source as string,target=row.target as string;
  if(seenSource.has(source)||seenTarget.has(target))throw new Error('Ambiguous PCB net mapping');
  seenSource.add(source);seenTarget.add(target);
  return {source,target,basis:row.basis as string};
 });
}

export function applyPcbNetMapping(plan:RoutePlan,mappings:Mapping[]|null,targetNets:TargetNetDeclaration[]|null=null){
 const candidates=plan.nets.filter(n=>n.reason===null).map(n=>n.name);
 if(!mappings)return {...plan,net_mapping:{state:'not-provided',mappings:[]}};
 if(!candidates.length)return {...plan,target_net_mapping:'incomplete',net_mapping:{state:'incomplete',mappings,
  missing:[],extra:mappings.map(m=>m.source),reason:'no-route-candidates'}};
 const bySource=new Map(mappings.map(m=>[m.source,m]));
 const missing=candidates.filter(name=>!bySource.has(name));
 const extra=mappings.filter(m=>!candidates.includes(m.source)).map(m=>m.source);
 const declarations=new Map<string,TargetNetDeclaration[]>();
 for(const declaration of targetNets??[]){const rows=declarations.get(declaration.name)??[];rows.push(declaration);declarations.set(declaration.name,rows);}
 const unresolved=mappings.flatMap(m=>{const rows=declarations.get(m.target)??[];
  return rows.length===1?[]:[{target:m.target,reason:rows.length?'ambiguous-target-net-declaration':'target-net-not-declared'}];});
 const evidenced=mappings.map(m=>{const rows=declarations.get(m.target)??[];return {...m,target_net_evidence:rows.length===1?rows[0]:null};});
 if(missing.length||extra.length||!targetNets||unresolved.length)return {...plan,target_net_mapping:'incomplete',net_mapping:{state:'incomplete',mappings:evidenced,missing,extra,unresolved,
  ...(!targetNets?{reason:'target-board-not-observed'}:{})}};
 return {...plan,target_net_mapping:'candidate',net_mapping:{state:'candidate',mappings:evidenced,missing:[],extra:[],unresolved:[],
  claim:'unique-active-target-NET-declaration-only; connectivity, membership and host state are not verified'}};
}
