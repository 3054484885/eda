/** Compile an explicitly selected automatic circuit hypothesis to a preview.
 * Pixel partitions remain hypotheses. Caller geometry and symbol assignments
 * cannot replace source port membership or omit unresolved ports.
 */
import {validateSchematicSourcePlan,type SchematicSourcePlan} from './schematic-source.js';
import {readFileSync} from 'node:fs';
type Obj=Record<string,unknown>;
const contract=JSON.parse(readFileSync(new URL('../../../knowledge/schemas/reference-circuit-hypotheses-v1.schema.json',import.meta.url),'utf8')) as Obj;
/** This local contract uses only these JSON Schema keywords. Refuse drift. */
function contractCheck(v:unknown,s:Obj,depth=0):void {
 if(depth>40)throw Error('Hypothesis contract depth');
 const supported=['$schema','type','const','enum','properties','required','additionalProperties','items','minItems','maxItems','minimum'];
 if(Object.keys(s).some(k=>!supported.includes(k)))throw Error('Unsupported hypothesis contract keyword');
 if(Object.hasOwn(s,'const')&&v!==s.const)throw Error('Hypothesis constant differs');
 if(s.enum&&!(s.enum as unknown[]).includes(v))throw Error('Hypothesis enum differs');
 const types=Array.isArray(s.type)?s.type:[s.type];
 const matches=(t:unknown)=>t===undefined||t==='null'&&v===null||t==='object'&&!!v&&typeof v==='object'&&!Array.isArray(v)||t==='array'&&Array.isArray(v)||t==='string'&&typeof v==='string'||t==='integer'&&typeof v==='number'&&Number.isSafeInteger(v)||t==='number'&&typeof v==='number'&&Number.isFinite(v);
 if(!types.some(matches))throw Error('Hypothesis contract type differs');
 if(typeof v==='number'&&typeof s.minimum==='number'&&v<s.minimum)throw Error('Hypothesis contract minimum');
 if(Array.isArray(v)){
  if(typeof s.minItems==='number'&&v.length<s.minItems||typeof s.maxItems==='number'&&v.length>s.maxItems)throw Error('Hypothesis contract array bounds');
  if(s.items)for(const i of v)contractCheck(i,s.items as Obj,depth+1);
 }else if(v&&typeof v==='object'){
  const o=v as Obj,props=(s.properties??{}) as Record<string,Obj>;
  if((s.required as string[]??[]).some(k=>!Object.hasOwn(o,k))||s.additionalProperties===false&&Object.keys(o).some(k=>!Object.hasOwn(props,k)))throw Error('Hypothesis contract fields differ');
  for(const [k,sub] of Object.entries(props))if(Object.hasOwn(o,k))contractCheck(o[k],sub,depth+1);
 }
}
function obj(v:unknown):Obj {if(!v||typeof v!=='object'||Array.isArray(v))throw Error('Hypothesis object required');return v as Obj;}
function exact(v:unknown,keys:string[]):Obj {const o=obj(v);if(Object.keys(o).length!==keys.length||keys.some(k=>!Object.hasOwn(o,k)))throw Error('Exact hypothesis plan fields required');return o;}
function text(v:unknown):string {if(typeof v!=='string'||!v.length||v.length>4096||v.includes('\0')||[...v].some(c=>c.length===1&&c.charCodeAt(0)>=0xd800&&c.charCodeAt(0)<=0xdfff))throw Error('Bounded hypothesis text required');return v;}
function hash(v:unknown):string {const s=text(v);if(!/^[a-f0-9]{64}$/u.test(s))throw Error('Hypothesis hash required');return s;}
function list(v:unknown,min=0,max=8192):unknown[] {if(!Array.isArray(v)||v.length<min||v.length>max)throw Error('Hypothesis array budget');return v;}
function unique(values:string[]):void {if(new Set(values).size!==values.length)throw Error('Duplicate hypothesis identity');}
export interface HypothesisSchematicEvidence {
 method:'automatic-ocr-pixel-circuit-hypotheses';candidate_record_id:string;graph_record_id:string;
 island_id:string;source_record_id:string;page:number;
 source_authentication:'not-performed';selection:'caller-declared';geometry_origin:'caller-declared';
 physical_mapping:'unverified';engineering_verification:'not-run';design_use:'not-authorized';
 source_conflicts:unknown[];port_bindings:{component:string;port:string;symbol_pin:string;net:string}[];
}
export function resolveHypothesisSchematicSource(value:unknown):{plan:SchematicSourcePlan;evidence:HypothesisSchematicEvidence} {
 const p=exact(value,['schema_version','kind','namespace','title','unit','y_axis','candidate_record_id','candidate','island_id','symbols','bindings','routes']);
 if(p.schema_version!==1||p.kind!=='jlceda-hypothesis-schematic-plan'||p.unit!=='0.01inch'||p.y_axis!=='up')throw Error('Unsupported hypothesis plan');
 const candidate=obj(p.candidate);
 if(Buffer.byteLength(JSON.stringify(candidate))>8*1024*1024)throw Error('Hypothesis candidate byte budget');
 contractCheck(candidate,contract);
 if(candidate.schema_version!==1||candidate.kind!=='reference-circuit-hypotheses-v1'||candidate.method!=='automatic-ocr-pixel-circuit-hypotheses'||candidate.assessment!=='candidate-unreviewed'||candidate.design_use!=='not-authorized'||candidate.engineering_verification!=='not-run')throw Error('Unsupported automatic hypothesis method/state');
 const source_record_id=hash(candidate.source_record_id),graph_record_id=hash(candidate.graph_record_id),candidate_record_id=hash(p.candidate_record_id);
 if(!Number.isSafeInteger(candidate.page)||Number(candidate.page)<1||Number(candidate.page)>256)throw Error('Bounded source page required');
 const all=list(candidate.components,1,192).map(obj);unique(all.map(c=>text(c.id)));
 const islands=list(candidate.islands,1,192).map(obj);unique(islands.map(i=>text(i.id)));
 const island_id=hash(p.island_id),island=islands.find(i=>i.id===island_id);
 if(!island||island.design_use!=='not-authorized'||island.completeness!=='not-established')throw Error('Selected hypothesis island required');
 const ids=list(island.component_ids,1,128).map(text);unique(ids);
 const selected=ids.map(id=>{const c=all.find(c=>c.id===id);if(!c)throw Error('Missing island component');return c;});
 const sourcePorts=new Map<string,{component:string;net:string;number:string|null}>();
 for(const c of selected){
  for(const raw of list(c.ports,1,128)){
   const port=obj(raw),id=text(port.id),regions=list(port.region_candidates,1,1).map(text);
   if(port.connectivity_state!=='single-region-hypothesis'||port.net_hypothesis!==regions[0]||port.physical_pin!=='unknown')throw Error('Unresolved hypothesis port cannot become NC');
   if(sourcePorts.has(id))throw Error('Duplicate source port');sourcePorts.set(id,{component:text(c.id),net:regions[0]!,number:port.pin_number_candidate as string|null});
  }
 }
 if(sourcePorts.size>512)throw Error('Hypothesis port budget');
 // Validate both redundant descriptions, rather than trusting island summaries.
 const seenIslandPorts=new Set<string>();
 const sourceNets=new Map<string,string[]>();
 for(const raw of list(island.net_hypotheses,1,256)){
  const net=obj(raw),id=text(net.id),ports=list(net.port_ids,2,512).map(text);
  if(sourceNets.has(id)||list(net.ambiguous_port_ids).length||net.state!=='pixel-connectivity-hypothesis'||net.electrical_verification!=='not-run')throw Error('Unresolved/duplicate hypothesis network');
  unique(ports);
  for(const port of ports){if(seenIslandPorts.has(port)||sourcePorts.get(port)?.net!==id)throw Error('Hypothesis partition differs');seenIslandPorts.add(port);}
  sourceNets.set(id,ports);
 }
 if(seenIslandPorts.size!==sourcePorts.size)throw Error('Complete island port coverage required');
 const symbols=list(p.symbols,1,64).map(obj);unique(symbols.map(s=>text(s.id)));
 const refs=new Set<string>(),targets=new Set<string>(),boundPorts=new Set<string>();
 const port_bindings:HypothesisSchematicEvidence['port_bindings']=[];
 const nets=new Map<string,{component:string;pin:string}[]>();
 const components=list(p.bindings,1,128).map(raw=>{
  const b=exact(raw,['source_component','target_component','symbol','designator','value','x','y','rotation','pins']);
  const source=text(b.source_component),id=text(b.target_component),symbol=text(b.symbol);
  if(!ids.includes(source)||refs.has(source)||targets.has(id))throw Error('Complete unique source component binding required');refs.add(source);targets.add(id);
  const spec=symbols.find(s=>s.id===symbol);if(!spec)throw Error('Symbol binding required');
  const symbolPins=list(spec.pins,1,128).map(v=>text(obj(v).number)),seenPins=new Set<string>();unique(symbolPins);
  for(const raw of list(b.pins,1,128)){
   const binding=exact(raw,['source_port','symbol_pin']),port=text(binding.source_port),pin=text(binding.symbol_pin),src=sourcePorts.get(port);
   if(!src||src.component!==source||boundPorts.has(port)||!symbolPins.includes(pin)||seenPins.has(pin))throw Error('Exact complete hypothesis port binding required');
   if(src.number!==null&&src.number!==pin)throw Error('Observed pin number cannot be silently relabelled');
   boundPorts.add(port);seenPins.add(pin);
   const members=nets.get(src.net)??[];members.push({component:id,pin});nets.set(src.net,members);
   port_bindings.push({component:source,port,symbol_pin:pin,net:src.net});
  }
  if(seenPins.size!==symbolPins.length)throw Error('Every symbol pin requires source evidence');
  return {id,symbol,designator:b.designator,value:b.value,x:b.x,y:b.y,rotation:b.rotation};
 });
 if(refs.size!==ids.length||boundPorts.size!==sourcePorts.size)throw Error('Every island component and port requires binding');
 const routes=new Map<string,unknown>();
 for(const raw of list(p.routes,1,256)){const r=exact(raw,['net','paths']),net=text(r.net);if(!nets.has(net)||routes.has(net))throw Error('Unknown or duplicate route');routes.set(net,r.paths);}
 if(routes.size!==nets.size)throw Error('Every hypothesis network requires route');
 const plan=validateSchematicSourcePlan({schema_version:1,kind:'jlceda-schematic-source-plan',namespace:p.namespace,title:p.title,unit:p.unit,y_axis:p.y_axis,symbols:p.symbols,components,nets:[...nets].map(([name,pins])=>({name,pins,paths:routes.get(name)}))});
 return {plan,evidence:structuredClone({method:'automatic-ocr-pixel-circuit-hypotheses',candidate_record_id,graph_record_id,island_id,source_record_id,page:Number(candidate.page),source_authentication:'not-performed',selection:'caller-declared',geometry_origin:'caller-declared',physical_mapping:'unverified',engineering_verification:'not-run',design_use:'not-authorized',source_conflicts:list(island.conflicts),port_bindings})};
}
