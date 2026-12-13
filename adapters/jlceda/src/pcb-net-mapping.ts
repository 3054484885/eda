import type {planRoutes} from './pcb-route-plan.js';

type RoutePlan=ReturnType<typeof planRoutes>;
type Mapping={source:string;target:string;basis:string};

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

export function applyPcbNetMapping(plan:RoutePlan,mappings:Mapping[]|null){
 const candidates=plan.nets.filter(n=>n.reason===null).map(n=>n.name);
 if(!mappings)return {...plan,net_mapping:{state:'not-provided',mappings:[]}};
 if(!candidates.length)return {...plan,target_net_mapping:'incomplete',net_mapping:{state:'incomplete',mappings,
  missing:[],extra:mappings.map(m=>m.source),reason:'no-route-candidates'}};
 const bySource=new Map(mappings.map(m=>[m.source,m]));
 const missing=candidates.filter(name=>!bySource.has(name));
 const extra=mappings.filter(m=>!candidates.includes(m.source)).map(m=>m.source);
 if(missing.length||extra.length)return {...plan,target_net_mapping:'incomplete',net_mapping:{state:'incomplete',mappings,missing,extra}};
 return {...plan,target_net_mapping:'candidate',net_mapping:{state:'candidate',mappings,missing:[],extra:[]}};
}
