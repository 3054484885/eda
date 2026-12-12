/** Explicit single-sheet source emission, not placement, circuit inference or host validation. */
import { createHash } from 'node:crypto';

type Obj = Record<string, unknown>;
type Point = [number, number];
/** Installed 4.1.117 reader vocabulary; unknown types must never fall back to Undefined. */
export const PIN_ELECTRICAL_TYPES = ['IN','OUT','BI','Passive','Open Collector','Open Emitter','Power','Ground','HIZ','Terminator','Undefined'] as const;
export type PinElectricalType = typeof PIN_ELECTRICAL_TYPES[number];
const pinTypes = new Map(PIN_ELECTRICAL_TYPES.map(value => [value.toLowerCase(), value]));
function electricalType(value: unknown): PinElectricalType {
  if(typeof value !== 'string')throw new Error('Unsupported explicit pin electrical type');
  const canonical = pinTypes.get(value.toLowerCase());
  if(canonical === undefined)throw new Error('Unsupported explicit pin electrical type');
  return canonical;
}
interface Pin { number: string; name: string; x: number; y: number; rotation: number; length:number; electrical_type:string; }
interface SymbolSpec { id: string; title: string; pins: Pin[]; body:Point[]; additional_paths?:Point[][]; }
type TextAlign='LEFT_MIDDLE'|'RIGHT_MIDDLE';
interface Component { id: string; symbol: string; designator: string; value: string; x: number; y: number; rotation: number; annotations?:{designator:Point;value:Point;align?:{designator:TextAlign;value:TextAlign}}; }
interface Net { name: string; pins: {component:string; pin:string}[]; paths: Point[][]; boundary?:'external-stub'; externalLabel?:Point; }
export interface SchematicSourcePlan { schema_version:1; kind:'jlceda-schematic-source-plan'; namespace:string; title:string; unit:'0.01inch'; y_axis:'up'; symbols:SymbolSpec[]; components:Component[]; nets:Net[]; }
export interface SourceAtom { doc_type:string; type:string; id?:string; data:Obj; }
export interface SchematicSourceResult { source:string; atoms:SourceAtom[]; summary:{symbols:number; components:number; pins:number; nets:number; segments:number}; state:'candidate'; host_verification:'not-run'; electrical_verification:'not-run'; }

function object(v:unknown, keys:string[], where:string, optional:string[]=[]):Obj {
  if(!v || typeof v!=='object' || Array.isArray(v))throw new Error(`${where}: object required`);
  const o=v as Obj;
  if(Object.keys(o).some(k=>!keys.includes(k)&&!optional.includes(k))||keys.some(k=>!Object.hasOwn(o,k)))throw new Error(`${where}: exact fields required`);
  return o;
}
function text(v:unknown, where:string):string {if(typeof v!=='string'||v.length===0||v.length>512||v.includes('\0')||[...v].some(c=>c.length===1&&c.charCodeAt(0)>=0xd800&&c.charCodeAt(0)<=0xdfff))throw new Error(`${where}: nonempty bounded well-formed text required`);return v;}
function number(v:unknown):number {if(typeof v!=='number'||!Number.isSafeInteger(v)||Math.abs(v)>1000000)throw new Error('Coordinates must be bounded safe integers');return v;}
function list(v:unknown,min:number,max:number):unknown[]{if(!Array.isArray(v)||v.length<min||v.length>max)throw new Error('Array size unsupported');return v;}
function unique(values:string[],what:string):void {if(new Set(values).size!==values.length)throw new Error(`Duplicate ${what}`);}
function point(v:unknown):Point {const a=list(v,2,2);return [number(a[0]),number(a[1])];}
function at(p:Point,a:Point,b:Point):boolean{return a[0]===b[0]?p[0]===a[0]&&p[1]>=Math.min(a[1],b[1])&&p[1]<=Math.max(a[1],b[1]):p[1]===a[1]&&p[0]>=Math.min(a[0],b[0])&&p[0]<=Math.max(a[0],b[0]);}
function touches(a:Point,b:Point,c:Point,d:Point):boolean {return at(a,c,d)||at(b,c,d)||at(c,a,b)||at(d,a,b)||(a[0]===b[0]&&c[1]===d[1]&&at([a[0],c[1]],a,b)&&at([a[0],c[1]],c,d))||(a[1]===b[1]&&c[0]===d[0]&&at([c[0],a[1]],a,b)&&at([c[0],a[1]],c,d));}

export function validateSchematicSourcePlan(value:unknown):SchematicSourcePlan {
  const p=object(value,['schema_version','kind','namespace','title','unit','y_axis','symbols','components','nets'],'plan');
  if(p.schema_version!==1||p.kind!=='jlceda-schematic-source-plan'||p.unit!=='0.01inch'||p.y_axis!=='up')throw new Error('Unsupported plan version, kind or coordinate system');
  text(p.namespace,'namespace');text(p.title,'title');
  const symbols=list(p.symbols,1,64).map(v=>{
    const s=object(v,['id','title','pins','body'],'symbol',['additional_paths']);
    const additional_paths=Object.hasOwn(s,'additional_paths')?list(s.additional_paths,1,32).map(v=>{
      const path=list(v,2,128).map(point);
      for(let i=1;i<path.length;i++)if(path[i]![0]===path[i-1]![0]&&path[i]![1]===path[i-1]![1])throw new Error('Zero-length additional symbol segment');
      return path;
    }):undefined;
    return {id:text(s.id,'symbol.id'),title:text(s.title,'symbol.title'),body:list(s.body,2,128).map(point),
      ...(additional_paths===undefined?{}:{additional_paths}),
      pins:list(s.pins,1,128).map(v=>{const a=object(v,['number','name','x','y','rotation','length','electrical_type'],'pin');const rotation=number(a.rotation);if(![0,90,180,270].includes(rotation))throw new Error('Unsupported pin rotation');return {number:text(a.number,'pin.number'),name:text(a.name,'pin.name'),x:number(a.x),y:number(a.y),rotation,length:number(a.length),electrical_type:text(a.electrical_type,'pin.electrical_type')};})};
  });
  if(symbols.reduce((sum,s)=>sum+s.body.length+(s.additional_paths??[]).reduce((n,path)=>n+path.length,0),0)>8192)throw new Error('Symbol graphic point budget exceeded');
  unique(symbols.map(s=>s.id),'symbol id');for(const s of symbols){unique(s.pins.map(p=>p.number),'pin number');unique(s.pins.map(p=>`${p.x},${p.y}`),'pin position');for(const pin of s.pins){if(pin.length<0)throw new Error('Invalid explicit pin length');pin.electrical_type=electricalType(pin.electrical_type);}}
  const components=list(p.components,1,256).map(v=>{
    const c=object(v,['id','symbol','designator','value','x','y','rotation'],'component',['annotations']);
    if(c.rotation!==0)throw new Error('Only component rotation 0 is supported');
    const x=number(c.x),y=number(c.y);
    let annotations:{designator:Point;value:Point}|undefined;
    if(Object.hasOwn(c,'annotations')){
      const a=object(c.annotations,['designator','value'],'annotations',['align']);
      let align:{designator:TextAlign;value:TextAlign}|undefined;
      if(Object.hasOwn(a,'align')){
        const raw=object(a.align,['designator','value'],'annotations.align');
        const valid=(v:unknown):v is TextAlign=>v==='LEFT_MIDDLE'||v==='RIGHT_MIDDLE';
        if(!valid(raw.designator)||!valid(raw.value))throw new Error('Unsupported annotation text alignment');
        align={designator:raw.designator,value:raw.value};
      }
      annotations={designator:point(a.designator),value:point(a.value),...(align===undefined?{}:{align})};
      for(const offset of [annotations.designator,annotations.value]){number(x+offset[0]);number(y+offset[1]);}
    }
    return {id:text(c.id,'component.id'),symbol:text(c.symbol,'component.symbol'),designator:text(c.designator,'component.designator'),value:text(c.value,'component.value'),x,y,rotation:0,...(annotations===undefined?{}:{annotations})};
  });
  unique(components.map(c=>c.id),'component id');unique(components.map(c=>c.designator),'designator');
  const anchors=new Map<string,Point>();for(const c of components){const s=symbols.find(s=>s.id===c.symbol);if(!s)throw new Error('Unknown symbol reference');for(const pin of s.pins)anchors.set(JSON.stringify([c.id,pin.number]),[c.x+pin.x,c.y+pin.y]);}
  unique([...anchors.values()].map(p=>p.join(',')),'instance pin position');
  if(anchors.size>1024)throw new Error('At most 1024 instance pins supported');
  for(const s of symbols)if(!components.some(c=>c.symbol===s.id))throw new Error('Unused symbols unsupported');
  const assigned=new Set<string>();
  const nets=list(p.nets,1,256).map(v=>{
    const n=object(v,['name','pins','paths'],'net',['boundary','externalLabel']);
    const stub=Object.hasOwn(n,'boundary');
    if(stub&&n.boundary!=='external-stub')throw new Error('Unsupported boundary');
    const pins=list(n.pins,stub?1:2,stub?1:512).map(v=>{
      const a=object(v,['component','pin'],'endpoint');
      const endpoint={component:text(a.component,'endpoint.component'),pin:text(a.pin,'endpoint.pin')};
      const key=JSON.stringify([endpoint.component,endpoint.pin]);
      if(!anchors.has(key))throw new Error('Unknown pin reference');
      if(assigned.has(key))throw new Error('Pin assigned more than once');
      assigned.add(key);return endpoint;
    });
    const paths=list(n.paths,1,stub?1:512).map(v=>list(v,2,stub?2:512).map(point));
    if(stub){
      const pin=pins[0]!,anchor=anchors.get(JSON.stringify([pin.component,pin.pin]))!;
      const [a,b]=paths[0]!;
      if(a![0]!==anchor[0]||a![1]!==anchor[1]||a![1]!==b![1])throw new Error('Expected horizontal boundary from pin');
    }
    const externalLabel=Object.hasOwn(n,'externalLabel')?point(n.externalLabel):undefined;
    if(externalLabel&&(stub||!paths.some(path=>path.slice(1).some((b,i)=>at(externalLabel,path[i]!,b)))))
      throw new Error('External label must be on a multi-pin route');
    return {name:text(n.name,'net.name'),pins,paths,...(stub?{boundary:'external-stub' as const}:{}),...(externalLabel?{externalLabel}:{})};
  });
  unique(nets.map(n=>n.name),'net name');if(assigned.size!==anchors.size)throw new Error('Every pin requires an explicit network; unassigned does not mean NC');
  if(nets.reduce((sum,n)=>sum+n.paths.reduce((v,path)=>v+path.length-1,0),0)>1024)throw new Error('At most 1024 explicit segments supported');
  const groups=nets.map(n=>n.paths.flatMap(path=>path.slice(1).map((b,i)=>{const a=path[i]!;if((a[0]===b[0])===(a[1]===b[1]))throw new Error('Nonzero orthogonal segments required');return [a,b] as [Point,Point];})));
  for(let ni=0;ni<nets.length;ni++){const segments=groups[ni]!;const reached=new Set([0]);let changed=true;while(changed){changed=false;for(let j=0;j<segments.length;j++)if(!reached.has(j)&&[...reached].some(i=>touches(...segments[i]!,...segments[j]!))){reached.add(j);changed=true;}}if(reached.size!==segments.length)throw new Error('Disconnected paths within a network');const expected=new Set(nets[ni]!.pins.map(p=>JSON.stringify([p.component,p.pin])));for(const [key,anchor]of anchors){const hit=segments.some(([a,b])=>at(anchor,a,b));if(hit!==expected.has(key))throw new Error('Wire geometry and declared pin membership disagree');}for(let nj=0;nj<ni;nj++)if(segments.some(s=>groups[nj]!.some(t=>touches(...s,...t))))throw new Error('Cross-network intersection unsupported');}
  return {...p,symbols,components,nets} as unknown as SchematicSourcePlan;
}

export function generateSchematicSource(value:unknown):SchematicSourceResult {
  const p=validateSchematicSourcePlan(value), atoms:SourceAtom[]=[],ids=new Map<string,string>();
  const id=(...parts:string[]):string=>{const key=JSON.stringify([p.namespace,...parts]),result=createHash('sha256').update(key).digest('hex').slice(0,16);const old=ids.get(result);if(old!==undefined&&old!==key)throw new Error('Generated ID collision');ids.set(result,key);return result;};
  const client=id('client'),schematic=id('schematic'),sheet=id('sheet');
  const emit=(doc:string,type:string,data:Obj,atomId?:string)=>{atoms.push({doc_type:doc,type,...(atomId===undefined?{}:{id:atomId}),data});};
  const head=(doc:string,uuid:string)=>{emit(doc,'DOCHEAD',{docType:doc,client,uuid});emit(doc,'CANVAS',{originX:0,originY:0,yAxisDirection:'up'},'CANVAS');};
  const attr=(doc:string,parent:string,key:string,value:string,x:number|null=null,y:number|null=null,align:TextAlign='LEFT_MIDDLE')=>emit(doc,'ATTR',{parentId:parent,key,value,x,y,rotation:0,zIndex:1,locked:false,yAxisDirection:'up',keyVisible:false,valueVisible:x!==null,color:null,fillColor:null,fontFamily:null,fontSize:10,underline:null,italic:null,fontWeight:null,strikeout:null,align},id('attr',doc,parent,key));
  for(const s of p.symbols){const uuid=id('symbol',s.id),part=id('part',s.id);head('SYMBOL',uuid);emit('SYMBOL','META',{title:s.title,description:'Explicit synthetic/source-plan symbol; engineering applicability unverified',tags:[],source:'',docType:2},'META');emit('SYMBOL','PART',{title:s.title},part);const paths=[s.body,...(s.additional_paths??[])];for(let i=0;i<paths.length;i++)emit('SYMBOL','POLY',{partId:part,locked:false,zIndex:1,points:paths[i]!.map(([x,y])=>({x,y})),closed:false,strokeColor:null,strokeStyle:null,fillColor:'',strokeWidth:null,fillStyle:'NONE',yAxisDirection:'up'},i===0?id('body',s.id):id('body',s.id,String(i)));for(const pin of s.pins){const pid=id('pin',s.id,pin.number);emit('SYMBOL','PIN',{partId:part,locked:false,zIndex:1,display:true,x:pin.x,y:pin.y,length:pin.length,rotation:pin.rotation,color:null,pinShape:'NONE',yAxisDirection:'up'},pid);attr('SYMBOL',pid,'Pin Number',pin.number,pin.x,pin.y);attr('SYMBOL',pid,'Pin Name',pin.name);attr('SYMBOL',pid,'Pin Type',pin.electrical_type);}}
  head('SCH_PAGE',sheet);emit('SCH_PAGE','META',{schematic,title:p.title,source:'',zIndex:1},'META');
  for(const c of p.components){const sid=id('symbol',c.symbol),cid=id('component',c.id),title=p.symbols.find(s=>s.id===c.symbol)!.title;const empty=JSON.stringify({uuid:'',name:'',source:''});emit('SCH_PAGE','COMPONENT',{partId:id('part',c.symbol),x:c.x,y:c.y,rotation:0,isMirror:false,zIndex:1,locked:false,yAxisDirection:'up',attrs:{DeviceName:empty,Devices:'[]',SymbolName:JSON.stringify({uuid:sid,name:title,source:''}),Symbols:'[]',FootprintName:empty,Footprints:'[]'}},cid);attr('SCH_PAGE',cid,'Symbol',sid);const annotations=c.annotations??{designator:[0,20],value:[0,-20]};attr('SCH_PAGE',cid,'Designator',c.designator,c.x+annotations.designator[0],c.y+annotations.designator[1],annotations.align?.designator);attr('SCH_PAGE',cid,'Value',c.value,c.x+annotations.value[0],c.y+annotations.value[1],annotations.align?.value);attr('SCH_PAGE',cid,'Unique ID',`gge${id('unique',c.id)}`);attr('SCH_PAGE',cid,'Add into BOM','no');attr('SCH_PAGE',cid,'Convert to PCB','no');}
  let segments=0;
  for(const n of p.nets){
    const wid=id('wire',n.name);
    emit('SCH_PAGE','WIRE',{zIndex:1,locked:false},wid);
    if(n.boundary){
      const [a,b]=n.paths[0]!;
      attr('SCH_PAGE',wid,'NET',n.name,b![0],b![1],a![0]<b![0]?'LEFT_MIDDLE':'RIGHT_MIDDLE');
    }else if(n.externalLabel)attr('SCH_PAGE',wid,'NET',n.name,...n.externalLabel);
    else attr('SCH_PAGE',wid,'NET',n.name);
    for(let j=0;j<n.paths.length;j++){
      const path=n.paths[j]!;
      for(let k=1;k<path.length;k++){
        const a=path[k-1]!,b=path[k]!;
        emit('SCH_PAGE','LINE',{lineGroup:wid,startX:a[0],startY:a[1],endX:b[0],endY:b[1],strokeColor:null,strokeStyle:null,fillColor:null,strokeWidth:null,fillStyle:null,yAxisDirection:'up'},id('line',n.name,String(j),String(k)));
        segments++;
      }
    }
  }
  let ticket=0;const source=atoms.map(a=>{if(a.type==='DOCHEAD')ticket=0;return JSON.stringify({type:a.type,ticket:++ticket,...(a.id===undefined?{}:{id:a.id})})+'||'+JSON.stringify(a.data)+'|\n';}).join('');
  return {source,atoms,summary:{symbols:p.symbols.length,components:p.components.length,pins:p.components.reduce((n,c)=>n+p.symbols.find(s=>s.id===c.symbol)!.pins.length,0),nets:p.nets.length,segments},state:'candidate',host_verification:'not-run',electrical_verification:'not-run'};
}
