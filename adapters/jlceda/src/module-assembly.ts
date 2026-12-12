/** Explicit canonical identity remapping for in-process compiled module candidates.
 * No topology discovery, electrical compatibility solver, placement or host write.
 */
import type {compileModuleConnectivity} from './module-connectivity.js';
type Candidate=ReturnType<typeof compileModuleConnectivity>;
export type AssemblyModule={id:string;candidate:Candidate};
export interface AssemblyBindings {
 schema_version:1;
 components:Array<{moduleId:string;componentId:string;id:string;ref:string;evidence:string}>;
 nets:Array<{moduleId:string;netId:string;id:string;name:string;evidence:string}>;
 joins:Array<{id:string;evidence:string;members:Array<{moduleId:string;netId:string}>}>;
}
const object=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const text=(v:unknown):v is string=>typeof v==='string'&&v.length>0&&v.length<=4096&&!/[\u0000-\u001f\ud800-\udfff]/u.test(v);
function keys(v:unknown,names:string[]):asserts v is Record<string,unknown>{
 if(!object(v)||Object.keys(v).length!==names.length||names.some(k=>!Object.hasOwn(v,k)))throw new Error('Invalid assembly fields');
}
const key=(a:string,b:string)=>JSON.stringify([a,b]);
function unique(values:string[],what:string){if(new Set(values).size!==values.length)throw new Error('Duplicate '+what);}
function rows(v:unknown,fields:string[],limit:number):Record<string,string>[] {
 if(!Array.isArray(v)||v.length>limit)throw new Error('Invalid assembly inventory');
 return v.map(r=>{keys(r,fields);if(fields.some(f=>!text(r[f])))throw new Error('Invalid assembly identity/evidence');return r as Record<string,string>;});
}
export function assembleModuleConnectivity(modules:AssemblyModule[],rawBindings:unknown){
 if(!Array.isArray(modules)||!modules.length||modules.length>32)throw new Error('Require 1..32 compiled module instances');
 for(const m of modules){
  keys(m,['id','candidate']);
  if(!text(m.id)||m.candidate.kind!=='jlceda-module-connectivity-candidate'||m.candidate.generation.state!=='offline-candidate')
   throw new Error('In-process compiled source candidate required');
 }
 unique(modules.map(m=>m.id),'module instance');
 const first=modules[0]!.candidate.connectivity;
 for(const m of modules)if(m.candidate.connectivity.projectId!==first.projectId||m.candidate.connectivity.documentId!==first.documentId)
  throw new Error('Modules must explicitly bind the same target document');
 keys(rawBindings,['schema_version','components','nets','joins']);
 if(rawBindings.schema_version!==1)throw new Error('Invalid assembly binding version');
 const cb=rows(rawBindings.components,['moduleId','componentId','id','ref','evidence'],4096);
 const nb=rows(rawBindings.nets,['moduleId','netId','id','name','evidence'],8192);
 unique(cb.map(b=>key(b.moduleId!,b.componentId!)),'source component binding');
 unique(nb.map(b=>key(b.moduleId!,b.netId!)),'source net binding');
 unique(cb.map(b=>b.id!),'target component');unique(cb.map(b=>b.ref!),'target designator');
 if(cb.some(b=>! /^[A-Za-z]+[1-9][0-9]*$/.test(b.ref!)))throw new Error('Classic target designators required');
 const cm=new Map(cb.map(b=>[key(b.moduleId!,b.componentId!),b]));
 const nm=new Map(nb.map(b=>[key(b.moduleId!,b.netId!),b]));
 const expectedComponents=modules.reduce((n,m)=>n+m.candidate.connectivity.components.length,0);
 const expectedNets=modules.reduce((n,m)=>n+m.candidate.connectivity.nets.length,0);
 if(cb.length!==expectedComponents||nb.length!==expectedNets)throw new Error('Complete assembly bindings required');
 const targetNets=new Map<string,{id:string;name:string}>(),names=new Map<string,string>();
 const netMembers=new Map<string,string[]>();
 for(const m of modules){
  const c=m.candidate.connectivity;
  unique(c.components.map(p=>p.id),'candidate component');unique(c.nets.map(n=>n.id),'candidate net');
  for(const p of c.components)if(!cm.has(key(m.id,p.id)))throw new Error('Missing component binding');
  for(const n of c.nets){
   const b=nm.get(key(m.id,n.id));if(!b)throw new Error('Missing net binding');
   const prior=targetNets.get(b.id!);
   if(prior&&prior.name!==b.name)throw new Error('Joined net name conflict');
   if(names.has(b.name!)&&names.get(b.name!)!==b.id)throw new Error('Distinct target nets cannot share a name');
   targetNets.set(b.id!,{id:b.id!,name:b.name!});names.set(b.name!,b.id!);
   const members=netMembers.get(b.id!)??[];members.push(key(m.id,n.id));netMembers.set(b.id!,members);
  }
 }
 if(!Array.isArray(rawBindings.joins)||rawBindings.joins.length>8192)throw new Error('Invalid join inventory');
 const joins=new Map<string,string[]>();
 for(const j of rawBindings.joins){
  keys(j,['id','evidence','members']);
  if(!text(j.id)||!text(j.evidence)||!Array.isArray(j.members)||j.members.length<2||j.members.length>8192||joins.has(j.id))throw new Error('Invalid explicit join');
  const members=rows(j.members,['moduleId','netId'],8192).map(b=>key(b.moduleId!,b.netId!));
  unique(members,'join member');joins.set(j.id,members);
 }
 for(const [id,members] of netMembers){
  if(members.length===1){if(joins.has(id))throw new Error('Join requires multiple source nets');continue;}
  const declared=joins.get(id);
  if(!declared||declared.length!==members.length||declared.some(k=>!members.includes(k)))throw new Error('Explicit complete join declaration required');
 }
 if([...joins.keys()].some(id=>!netMembers.has(id)))throw new Error('Unknown join target');
 const components=modules.flatMap(m=>m.candidate.connectivity.components.map(c=>{
  const b=cm.get(key(m.id,c.id))!;return {...structuredClone(c),id:b.id!,ref:b.ref!};
 }));
 const connections=modules.flatMap(m=>m.candidate.connectivity.connections.map(c=>{
  const component=m.candidate.connectivity.components.find(p=>p.id===c.componentId);
  const pin=component?.pins.find(p=>p.number===c.pinNumber);
  if(!pin||('noConnected' in pin&&pin.noConnected===true)||('connectionState' in pin&&pin.connectionState==='unconnected'))throw new Error('Invalid source connection endpoint');
  const b=cm.get(key(m.id,c.componentId)),n=nm.get(key(m.id,c.netId));
  if(!b||!n)throw new Error('Unknown source connection identity');
  return {...c,componentId:b.id!,netId:n.id!};
 }));
 if(connections.length>16384)throw new Error('Assembly connection limit exceeded');
 unique(connections.map(c=>key(c.componentId,c.pinNumber)),'target pin membership');
 return {schema_version:1,kind:'jlceda-module-assembly-candidate',
  connectivity:{schemaVersion:'1.4',projectId:first.projectId,documentId:first.documentId,components,nets:[...targetNets.values()],connections},
  provenance:{bindings:structuredClone(rawBindings),modules:structuredClone(modules)},
  summary:{modules:modules.length,components:components.length,nets:targetNets.size,connections:connections.length,explicit_joins:joins.size},
  generation:{state:'offline-candidate',host_write:'not-authorized-by-this-result',
   blockers:[...new Set(['assembly-electrical-compatibility-not-verified','assembly-functional-ownership-not-verified',
    'assembly-geometry-not-generated','assembly-host-persistence-not-verified',
    ...modules.flatMap(m=>m.candidate.generation.blockers.map(b=>m.id+':'+b))])]},
  limits:['Canonical identity remapping only. Explicit joins are caller intent, not proof of electrical compatibility or source port suitability.',
   'Input candidates must be in-process compileModuleConnectivity results; this function does not authenticate serialized files or model output.',
   'Complete per-module provenance and external source peers remain evidence, never fabricated target components.',
   'No natural-language discovery, layout, routing, EDA write, ERC/DRC, simulation or manufacturing acceptance.']};
}
