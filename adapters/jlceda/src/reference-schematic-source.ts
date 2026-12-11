/** Explicit reference topology compiler. No source-record authentication, placement or physical qualification. */
import {validateSchematicSourcePlan,type SchematicSourcePlan} from './schematic-source.js';
type Obj=Record<string,unknown>;
type Box=[number,number,number,number];
interface ReferencePin {id:string;net:string;evidence_bbox:Box;}
interface ReferenceComponent {id:string;label:string;pins:ReferencePin[];}
export interface ReferenceSchematicEvidence {
 candidate_record_id:string;
 region:{source_record_id:string;page:number;bbox:Box};
 assessment:'candidate-unreviewed';method:'explicit-visual-transcription';
 components:{reference_component:string;reference_label:string;target_component:string;symbol:string;display_origin:'caller-declared';pins:{reference_pin:string;symbol_pin:string;net:string;evidence_bbox:Box}[]}[];
 nets:{name:string;references:{component:string;pin:string}[]}[];
 source_authentication:'not-performed';geometry_origin:'caller-declared';physical_mapping:'unverified';engineering_verification:'not-run';
}
function exact(value:unknown,keys:string[],where:string):Obj {
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error(`${where}: object required`);
 const o=value as Obj;if(Object.keys(o).length!==keys.length||keys.some(k=>!Object.hasOwn(o,k)))throw Error(`${where}: exact fields required`);return o;
}
function text(v:unknown,max=512):string {
 if(typeof v!=='string'||!v.length||v.length>max||v.includes('\0')||[...v].some(c=>c.length===1&&c.charCodeAt(0)>=0xd800&&c.charCodeAt(0)<=0xdfff))throw Error('Bounded exact identity text required');return v;
}
function candidateText(v:unknown):string {const s=text(v,4096);if(!/\S/u.test(s))throw Error('Nonblank reference candidate text required');return s;}
function hash(v:unknown):string {const s=text(v);if(!/^[0-9a-f]{64}$/u.test(s))throw Error('Exact SHA-256 record identity required');return s;}
function list(v:unknown,min:number,max:number):unknown[]{if(!Array.isArray(v)||v.length<min||v.length>max)throw Error('Reference array budget exceeded');return v;}
function unique(values:string[],where:string):void {if(new Set(values).size!==values.length)throw Error(`Duplicate ${where}`);}
function box(v:unknown,parent?:Box):Box {
 const a=list(v,4,4);if(a.some(x=>typeof x!=='number'||!Number.isFinite(x)))throw Error('Finite reference box required');const b=a as Box;
 if(b[0]<0||b[1]<0||b[0]>=b[2]||b[1]>=b[3]||parent&&(b[0]<parent[0]||b[1]<parent[1]||b[2]>parent[2]||b[3]>parent[3]))throw Error('Nonempty contained reference box required');return [...b];
}
export function resolveReferenceSchematicSource(value:unknown):{plan:SchematicSourcePlan;evidence:ReferenceSchematicEvidence} {
 const p=exact(value,['schema_version','kind','namespace','title','unit','y_axis','candidate_record_id','candidate','symbols','bindings','routes'],'reference drawing');
 if(p.schema_version!==1||p.kind!=='jlceda-reference-schematic-plan'||p.unit!=='0.01inch'||p.y_axis!=='up')throw Error('Unsupported reference drawing version/kind/coordinates');
 const candidate_record_id=hash(p.candidate_record_id),candidate=exact(p.candidate,['schema_version','kind','assessment','method','region','components'],'candidate');
 if(candidate.schema_version!==1||candidate.kind!=='reference-circuit-candidate'||candidate.assessment!=='candidate-unreviewed'||candidate.method!=='explicit-visual-transcription')throw Error('Unsupported reference candidate assessment/method');
 if(Buffer.byteLength(JSON.stringify(candidate))>4*1024*1024)throw Error('Reference candidate byte budget exceeded');
 const r=exact(candidate.region,['source_record_id','page','bbox'],'region');
 if(typeof r.page!=='number'||!Number.isSafeInteger(r.page)||r.page<1||r.page>256)throw Error('Bounded reference page required');
 const region={source_record_id:hash(r.source_record_id),page:r.page,bbox:box(r.bbox)};
 const components:ReferenceComponent[]=list(candidate.components,1,128).map(v=>{
  const c=exact(v,['id','label','pins'],'reference component');const pins=list(c.pins,1,512).map(v=>{
   const pin=exact(v,['id','net','evidence_bbox'],'reference pin');if(pin.net===null)throw Error('Unknown reference network cannot become NC');
   return {id:candidateText(pin.id),net:candidateText(pin.net),evidence_bbox:box(pin.evidence_bbox,region.bbox)};
  });unique(pins.map(p=>p.id),'reference pin');return {id:candidateText(c.id),label:candidateText(c.label),pins};
 });
 unique(components.map(c=>c.id),'reference component');if(components.reduce((n,c)=>n+c.pins.length,0)>512)throw Error('Reference pin budget exceeded');
 const seenRefs=new Set<string>(),seenTargets=new Set<string>();
 const rawSymbols=list(p.symbols,1,64);
 // Symbols receive their full runtime validation in the existing shared validator below.
 const symbols=rawSymbols.map(s=>{if(!s||typeof s!=='object'||Array.isArray(s))throw Error('Symbol object required');return s as Obj;});
 const traces:ReferenceSchematicEvidence['components']=[];
 const nets=new Map<string,{component:string;pin:string}[]>(),references=new Map<string,{component:string;pin:string}[]>();
 const targets=list(p.bindings,1,128).map(v=>{
  const b=exact(v,['reference_component','target_component','symbol','designator','value','x','y','rotation','pins'],'reference binding');
  const source=text(b.reference_component),id=text(b.target_component),symbol=text(b.symbol),reference=components.find(c=>c.id===source);
  if(!reference||seenRefs.has(source)||seenTargets.has(id))throw Error('Unknown/duplicate reference or target component binding');seenRefs.add(source);seenTargets.add(id);
  const matched=symbols.filter(s=>s.id===symbol);if(matched.length!==1)throw Error('Unknown/ambiguous symbol binding');
  const symbolPins=list(matched[0]!.pins,1,128).map(v=>{if(!v||typeof v!=='object'||Array.isArray(v))throw Error('Symbol pin object required');return text((v as Obj).number);});
  const pinRefs=new Set<string>(),pinTargets=new Set<string>();
  const pins=list(b.pins,1,128).map(v=>{
   const binding=exact(v,['reference_pin','symbol_pin'],'pin binding'),sourcePin=text(binding.reference_pin),targetPin=text(binding.symbol_pin),pin=reference.pins.find(p=>p.id===sourcePin);
   if(!pin||!symbolPins.includes(targetPin)||pinRefs.has(sourcePin)||pinTargets.has(targetPin))throw Error('Unknown/duplicate reference or symbol pin binding');pinRefs.add(sourcePin);pinTargets.add(targetPin);
   const members=nets.get(pin.net)??[];members.push({component:id,pin:targetPin});nets.set(pin.net,members);
   const refs=references.get(pin.net)??[];refs.push({component:reference.id,pin:pin.id});references.set(pin.net,refs);
   return {reference_pin:pin.id,symbol_pin:targetPin,net:pin.net,evidence_bbox:pin.evidence_bbox};
  });
  if(pinRefs.size!==reference.pins.length||pinTargets.size!==symbolPins.length)throw Error('Complete reference and symbol pin inventory required');
  traces.push({reference_component:reference.id,reference_label:reference.label,target_component:id,symbol,display_origin:'caller-declared',pins});
  return {id,symbol,designator:text(b.designator),value:text(b.value),x:b.x,y:b.y,rotation:b.rotation};
 });
 if(seenRefs.size!==components.length)throw Error('Every reference component requires a binding');
 const routes=new Map<string,unknown>();for(const v of list(p.routes,1,256)){const route=exact(v,['net','paths'],'route'),net=text(route.net);if(!nets.has(net)||routes.has(net))throw Error('Unknown/duplicate reference route');routes.set(net,route.paths);}
 if(routes.size!==nets.size)throw Error('Every reference network requires exactly one route');
 const plan=validateSchematicSourcePlan({schema_version:1,kind:'jlceda-schematic-source-plan',namespace:p.namespace,title:p.title,unit:p.unit,y_axis:p.y_axis,symbols:p.symbols,components:targets,nets:[...nets].map(([name,pins])=>({name,pins,paths:routes.get(name)}))});
 return {plan,evidence:structuredClone({candidate_record_id,region,assessment:'candidate-unreviewed',method:'explicit-visual-transcription',components:traces,nets:[...references].map(([name,refs])=>({name,references:refs})),source_authentication:'not-performed',geometry_origin:'caller-declared',physical_mapping:'unverified',engineering_verification:'not-run'} as ReferenceSchematicEvidence)};
}
