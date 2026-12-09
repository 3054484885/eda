/** Independent reader for the generated single-sheet subset. Never executes source. */
import {parseEnvelope} from './probe.js';
import {validateSchematicSourcePlan} from './schematic-source.js';
type Obj=Record<string,unknown>;
type Row={type:string;id:string;data:Obj};
type Doc={type:string;rows:Row[]};
type P=[number,number];
export interface NativePinObservation {designator:string;number:string;name:string;electrical_type:string;x:number;y:number;net:string;}
const types=['IN','OUT','BI','Passive','Open Collector','Open Emitter','Power','Ground','HIZ','Terminator','Undefined'];
function check(v:unknown,message:string):asserts v {if(!v)throw new Error(message);}
function obj(v:unknown):Obj {check(v!==null&&typeof v==='object'&&!Array.isArray(v),'Object required');return v as Obj;}
function str(v:unknown):string {check(typeof v==='string'&&v.length>0&&v.length<=512,'Bounded nonempty string required');return v;}
function num(v:unknown):number {check(typeof v==='number'&&Number.isSafeInteger(v)&&Math.abs(v)<=2000000,'Bounded coordinate required');return v;}
function decode(s:string):Obj {JSON.parse(s);return obj(parseEnvelope('{"ok":true,"value":'+s+'}'));}
function on(p:P,a:P,b:P):boolean {return a[0]===b[0]?p[0]===a[0]&&p[1]>=Math.min(a[1],b[1])&&p[1]<=Math.max(a[1],b[1]):p[1]===a[1]&&p[0]>=Math.min(a[0],b[0])&&p[0]<=Math.max(a[0],b[0]);}
function touch(a:P,b:P,c:P,d:P):boolean {return on(a,c,d)||on(b,c,d)||on(c,a,b)||on(d,a,b)||(a[0]===b[0]&&c[1]===d[1]&&on([a[0],c[1]],a,b)&&on([a[0],c[1]],c,d))||(a[1]===b[1]&&c[0]===d[0]&&on([c[0],a[1]],a,b)&&on([c[0],a[1]],c,d));}
function attrs(doc:Doc,parent:string):Map<string,string> {const result=new Map<string,string>();for(const r of doc.rows.filter(r=>r.type==='ATTR'&&r.data.parentId===parent)){const key=str(r.data.key);check(!result.has(key),'Duplicate attribute');result.set(key,str(r.data.value));}return result;}
function required(a:Map<string,string>,key:string):string {check(a.has(key),`Missing ${key}`);return a.get(key)!;}

export function readNativeSchematicPins(source:string):NativePinObservation[] {
 check(typeof source==='string'&&Buffer.byteLength(source)<=4*1024*1024&&source.endsWith('|\n')&&!source.includes('\r'),'Bounded LF native source required');
 const docs:Doc[]=[];let current:Doc|undefined,ticket=0;const uuids=new Set<string>();
 const lines=source.slice(0,-1).split('\n');check(lines.length<=20000,'Record budget exceeded');
 for(const line of lines){const at=line.indexOf('||');check(at>0&&line.endsWith('|'),'Malformed native record');const outer=decode(line.slice(0,at)),data=decode(line.slice(at+2,-1)),type=str(outer.type);
  if(type==='DOCHEAD'){const dt=str(data.docType),uuid=str(data.uuid);check(['SYMBOL','SCH_PAGE'].includes(dt)&&!uuids.has(uuid),'Unsupported/duplicate document');uuids.add(uuid);current={type:dt,rows:[]};docs.push(current);ticket=0;}
  check(current!==undefined&&outer.ticket===++ticket,'Document/ticket order mismatch');
  const allowed=current.type==='SYMBOL'?['DOCHEAD','CANVAS','META','PART','POLY','PIN','ATTR']:['DOCHEAD','CANVAS','META','COMPONENT','WIRE','LINE','ATTR'];check(allowed.includes(type),'Unsupported atom');
  const id=outer.id===undefined?'':str(outer.id);check(!id||!current.rows.some(r=>r.id===id),'Duplicate atom identity');current.rows.push({type,id,data});
 }
 check(docs.filter(d=>d.type==='SCH_PAGE').length===1,'Exactly one page required');
 for(const d of docs){check(d.rows.filter(r=>r.type==='META').length===1&&d.rows.filter(r=>r.type==='CANVAS').length===1,'Unique meta/canvas required');check(d.rows.find(r=>r.type==='CANVAS')!.data.yAxisDirection==='up','Unsupported axis');for(const a of d.rows.filter(r=>r.type==='ATTR'))check(d.rows.some(r=>r.id===a.data.parentId&&['PIN','COMPONENT','WIRE'].includes(r.type)),'Orphan attribute');}
 const symbols=new Map<string,{number:string;name:string;electrical_type:string;x:number;y:number;part:string}[]>();
 for(const d of docs.filter(d=>d.type==='SYMBOL')){const uuid=str(d.rows[0]!.data.uuid),parts=d.rows.filter(r=>r.type==='PART');check(parts.length===1,'Single-part symbols only');const pins=d.rows.filter(r=>r.type==='PIN').map(r=>{check(r.id&&r.data.partId===parts[0]!.id&&r.data.display===true&&r.data.yAxisDirection==='up'&&[0,90,180,270].includes(num(r.data.rotation)),'Unsupported native pin');const a=attrs(d,r.id),electrical_type=required(a,'Pin Type');check(types.includes(electrical_type),'Noncanonical electrical type');return {number:required(a,'Pin Number'),name:required(a,'Pin Name'),electrical_type,x:num(r.data.x),y:num(r.data.y),part:parts[0]!.id};});check(pins.length>0&&new Set(pins.map(p=>p.number)).size===pins.length,'Missing/duplicate symbol pins');symbols.set(uuid,pins);}
 const page=docs.find(d=>d.type==='SCH_PAGE')!,used=new Set<string>(),designators=new Set<string>();
 const pins=page.rows.filter(r=>r.type==='COMPONENT').flatMap(r=>{check(r.id&&r.data.rotation===0&&r.data.isMirror===false&&r.data.yAxisDirection==='up','Unsupported component pose');const a=attrs(page,r.id),symbol=required(a,'Symbol'),designator=required(a,'Designator');check(!designators.has(designator),'Duplicate designator');designators.add(designator);const s=symbols.get(symbol);check(s&&s.every(p=>p.part===r.data.partId),'Unknown symbol/part');used.add(symbol);return s.map(p=>({designator,number:p.number,name:p.name,electrical_type:p.electrical_type,x:num(r.data.x)+p.x,y:num(r.data.y)+p.y,net:''}));});
 check(pins.length>0&&pins.length<=1024&&used.size===symbols.size,'Pin budget or unused symbols');check(new Set(pins.map(p=>`${p.x},${p.y}`)).size===pins.length,'Coincident pins');
 const wires=page.rows.filter(r=>r.type==='WIRE');check(wires.length>0&&wires.length<=256&&page.rows.filter(r=>r.type==='LINE').length<=2048,'Wire/segment budget');const nets=new Set<string>();
 const groups=wires.map(w=>{const net=required(attrs(page,w.id),'NET');check(!nets.has(net),'Duplicate network group');nets.add(net);const segments=page.rows.filter(r=>r.type==='LINE'&&r.data.lineGroup===w.id).map(r=>{check(r.data.yAxisDirection==='up','Unsupported line axis');const a:P=[num(r.data.startX),num(r.data.startY)],b:P=[num(r.data.endX),num(r.data.endY)];check((a[0]===b[0])!==(a[1]===b[1]),'Nonorthogonal/zero segment');return [a,b] as [P,P];});check(segments.length>0&&segments.length<=1024,'Segment budget');return {net,segments};});
 check(page.rows.filter(r=>r.type==='LINE').every(r=>wires.some(w=>w.id===r.data.lineGroup)),'Orphan line');
 for(let i=0;i<groups.length;i++){const g=groups[i]!,seen=new Set([0]);let changed=true;while(changed){changed=false;for(let j=0;j<g.segments.length;j++)if(!seen.has(j)&&[...seen].some(k=>touch(...g.segments[k]!,...g.segments[j]!))){seen.add(j);changed=true;}}check(seen.size===g.segments.length,'Disconnected native network');for(let j=0;j<i;j++)check(!g.segments.some(s=>groups[j]!.segments.some(t=>touch(...s,...t))),'Intersecting networks');}
 for(const pin of pins){const hits=groups.filter(g=>g.segments.some(([a,b])=>on([pin.x,pin.y],a,b)));check(hits.length===1,'Pin missing or ambiguous network');pin.net=hits[0]!.net;}
 for(const g of groups)check(pins.filter(p=>p.net===g.net).length>=2,'Network has fewer than two pins');
 return pins.sort((a,b)=>a.designator.localeCompare(b.designator)||a.number.localeCompare(b.number));
}

export function compareNativeSchematicToPlan(source:string,value:unknown):{state:'matching-candidate';pins:number;host_verification:'not-run';electrical_verification:'not-run'} {
 const p=validateSchematicSourcePlan(value),actual=readNativeSchematicPins(source);
 const expected=p.components.flatMap(c=>p.symbols.find(s=>s.id===c.symbol)!.pins.map(pin=>({designator:c.designator,number:pin.number,name:pin.name,electrical_type:pin.electrical_type,x:c.x+pin.x,y:c.y+pin.y,net:p.nets.find(n=>n.pins.some(ep=>ep.component===c.id&&ep.pin===pin.number))!.name}))).sort((a,b)=>a.designator.localeCompare(b.designator)||a.number.localeCompare(b.number));
 check(JSON.stringify(actual)===JSON.stringify(expected),'Native pin/net observation differs from plan');
 return {state:'matching-candidate',pins:actual.length,host_verification:'not-run',electrical_verification:'not-run'};
}
