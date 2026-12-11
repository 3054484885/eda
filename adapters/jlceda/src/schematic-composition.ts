/** Explicit module assembly for the existing native emitter; no placement or routing solver. */
import {validateSchematicSourcePlan, type SchematicSourcePlan} from './schematic-source.js';
import {resolveSchematicSourceInput, type EnetSchematicEvidence} from './schematic-enet-source.js';
import {resolveReferenceSchematicSource, type ReferenceSchematicEvidence} from './reference-schematic-source.js';
import {resolveHypothesisSchematicSource, type HypothesisSchematicEvidence} from './hypothesis-schematic-source.js';

type Obj=Record<string,unknown>;
type Point=[number,number];
interface Member {instance:string;net:string;}
export interface CompositionBinding {
  instance_id:string;
  source_namespace:string;
  components:{source_id:string;target_id:string;designator:string}[];
  nets:{source_name:string;target_name:string}[];
  source_evidence?:EnetSchematicEvidence;
}
export interface SchematicCompositionResult {
  plan:SchematicSourcePlan;
  bindings:CompositionBinding[];
  state:'candidate';
  host_verification:'not-run';
  electrical_verification:'not-run';
}
function exact(value:unknown,keys:string[],where:string):Obj {
  if(!value||typeof value!=='object'||Array.isArray(value))throw new Error(`${where}: object required`);
  const o=value as Obj;
  if(Object.keys(o).length!==keys.length||keys.some(k=>!Object.hasOwn(o,k)))throw new Error(`${where}: exact fields required`);
  return o;
}
function text(value:unknown):string {
  if(typeof value!=='string'||!value||value.length>128||value.includes('\0')||[...value].some(c=>c.length===1&&c.charCodeAt(0)>=0xd800&&c.charCodeAt(0)<=0xdfff))throw new Error('Bounded composition text required');
  return value;
}
function list(value:unknown,min:number,max:number):unknown[]{
  if(!Array.isArray(value)||value.length<min||value.length>max)throw new Error('Composition array budget exceeded');
  return value;
}
function point(value:unknown):Point {
  const a=list(value,2,2);
  if(a.some(v=>typeof v!=='number'||!Number.isSafeInteger(v)||Math.abs(v)>1000000))throw new Error('Bounded integer translation/path required');
  return a as Point;
}
const key=(a:string,b:string)=>JSON.stringify([a,b]);

/** All cross-module joins and poses are caller declarations; geometry reuses the existing validator. */
export function composeSchematicModules(value:unknown):SchematicCompositionResult {
  const p=exact(value,['schema_version','kind','namespace','title','unit','y_axis','modules','joins'],'composition');
  if(p.schema_version!==1||p.kind!=='jlceda-schematic-composition-plan'||p.unit!=='0.01inch'||p.y_axis!=='up')throw new Error('Unsupported composition version/kind/coordinates');
  const namespace=text(p.namespace),title=text(p.title);
  const ids=new Set<string>();
  const modules=list(p.modules,1,16).map(v=>{
    const m=exact(v,['instance_id','source','translation','designators'],'module'),instance=text(m.instance_id);
    if(ids.has(instance))throw new Error('Duplicate module instance');ids.add(instance);
    const resolved=resolveSchematicSourceInput(m.source),source=resolved.plan,translation=point(m.translation);
    const designators=new Map<string,string>();
    for(const v of list(m.designators,1,256)){
      const d=exact(v,['component','designator'],'designator'),component=text(d.component);
      if(designators.has(component)||!source.components.some(c=>c.id===component))throw new Error('Duplicate/unknown designator component');
      designators.set(component,text(d.designator));
    }
    if(designators.size!==source.components.length)throw new Error('Every module component needs an explicit designator');
    return {instance,source,evidence:resolved.evidence,translation,designators};
  });
  const localNets=new Map(modules.flatMap(m=>m.source.nets.map(n=>[key(m.instance,n.name),{module:m,net:n}] as const)));
  const assigned=new Map<string,string>();
  const joinNames=new Set<string>();
  const joins=list(p.joins,0,256).map(v=>{
    const j=exact(v,['name','members','paths'],'join'),name=text(j.name);
    if(joinNames.has(name))throw new Error('Duplicate join name');joinNames.add(name);
    const members:Member[]=list(j.members,2,16).map(v=>{
      const m=exact(v,['instance','net'],'join member');return {instance:text(m.instance),net:text(m.net)};
    });
    if(new Set(members.map(m=>m.instance)).size!==members.length)throw new Error('A join supports one local net per distinct instance');
    for(const m of members){const k=key(m.instance,m.net);
      if(!localNets.has(k))throw new Error('Unknown module net in join');
      if(assigned.has(k))throw new Error('Local net joined more than once');assigned.set(k,name);
    }
    const paths=list(j.paths,1,512).map(v=>list(v,2,512).map(point));
    return {name,members,paths};
  });
  const symbols:SchematicSourcePlan['symbols']=[],components:SchematicSourcePlan['components']=[];
  const nets:SchematicSourcePlan['nets']=[];
  const bindings:CompositionBinding[]=[];
  const translated=(p:Point,t:Point):Point=>[p[0]+t[0],p[1]+t[1]];
  const memberNet=(instance:string,name:string)=>{
    const {module:m,net:n}=localNets.get(key(instance,name))!;
    return {pins:n.pins.map(p=>({component:key(instance,p.component),pin:p.pin})),paths:n.paths.map(path=>path.map(p=>translated(p,m.translation)))};
  };
  for(const m of modules){
    symbols.push(...m.source.symbols.map(s=>({...s,id:key(m.instance,s.id)})));
    components.push(...m.source.components.map(c=>({...c,id:key(m.instance,c.id),symbol:key(m.instance,c.symbol),designator:m.designators.get(c.id)!,x:c.x+m.translation[0],y:c.y+m.translation[1]})));
    bindings.push({instance_id:m.instance,source_namespace:m.source.namespace,
      components:m.source.components.map(c=>({source_id:c.id,target_id:key(m.instance,c.id),designator:m.designators.get(c.id)!})),
      nets:m.source.nets.map(n=>({source_name:n.name,target_name:assigned.get(key(m.instance,n.name))??key(m.instance,n.name)})),
      ...(m.evidence?{source_evidence:m.evidence}:{})});
    for(const n of m.source.nets)if(!assigned.has(key(m.instance,n.name)))nets.push({name:key(m.instance,n.name),...memberNet(m.instance,n.name)});
  }
  for(const j of joins){const parts=j.members.map(m=>memberNet(m.instance,m.net));
    nets.push({name:j.name,pins:parts.flatMap(n=>n.pins),paths:[...parts.flatMap(n=>n.paths),...j.paths]});
  }
  // Reuse existing aggregate budgets, unique identities, full pin coverage and wire membership checks.
  const plan=validateSchematicSourcePlan({schema_version:1,kind:'jlceda-schematic-source-plan',namespace,title,unit:'0.01inch',y_axis:'up',symbols,components,nets});
  return {plan,bindings,state:'candidate',host_verification:'not-run',electrical_verification:'not-run'};
}

export function resolveSchematicProjectInput(value:unknown):{plan:SchematicSourcePlan;composition:SchematicCompositionResult|null;evidence?:EnetSchematicEvidence;reference_evidence?:ReferenceSchematicEvidence;hypothesis_evidence?:HypothesisSchematicEvidence} {
  if(value&&typeof value==='object'&&(value as Obj).kind==='jlceda-hypothesis-schematic-plan'){
    const {plan,evidence}=resolveHypothesisSchematicSource(value);return {plan,composition:null,hypothesis_evidence:evidence};
  }
  if(value&&typeof value==='object'&&(value as Obj).kind==='jlceda-reference-schematic-plan'){
    const {plan,evidence}=resolveReferenceSchematicSource(value);return {plan,composition:null,reference_evidence:evidence};
  }
  if(value&&typeof value==='object'&&(value as Obj).kind==='jlceda-schematic-composition-plan'){
    const composition=composeSchematicModules(value);return {plan:composition.plan,composition};
  }
  const {plan,evidence}=resolveSchematicSourceInput(value);
  return {plan,composition:null,...(evidence?{evidence}:{})};
}
