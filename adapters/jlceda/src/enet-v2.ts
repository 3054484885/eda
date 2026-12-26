/** Observed ENET export compatibility. Absence is evidence, never an invented empty property map. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseStrictJson } from './probe.js';

const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
export const ENET_V2_PROFILE_ID = 'easyeda-enet-2.0.0-observed-v2';
export const ENET_V2_MAX_BYTES = 4 * 1024 * 1024;
export const ENET_V2_MAX_DEPTH = 48;
const profile: unknown = JSON.parse(readFileSync(new URL('../../../knowledge/config/jlceda-enet-profile-v2.json',import.meta.url),'utf8'));
if (!object(profile) || profile.schema_version !== 2 || profile.profile_id !== ENET_V2_PROFILE_ID || profile.native_version !== '2.0.0' ||
    profile.max_source_bytes !== ENET_V2_MAX_BYTES || profile.max_container_depth !== ENET_V2_MAX_DEPTH ||
    JSON.stringify(profile.required_sections) !== JSON.stringify(['components','designRule','differentialPair','netClass','equalLengthNetGroup']) ||
    !Array.isArray(profile.limits) || !profile.limits.length || !profile.limits.every(v=>typeof v==='string'&&v.length>0)) {
  throw new Error('Unsupported local observed ENET v2 profile configuration');
}
const requiredSections = Object.freeze([...profile.required_sections as string[]]);
const limits = Object.freeze([...profile.limits as string[]]);

export interface EnetV2PinRef { component_id: string; pin_id: string; source_pointer: string; }
export interface EnetV2Pin {
  id:string; source_pointer:string; name:string; number:string; net:string;
  connection_state:'net-reported'|'unconnected-reported'; intentional_nc:'unknown';
  props_state:'object-reported'|'absent-in-source'; props_source_pointer:string|null; props:Record<string,unknown>|null;
}
export interface EnetV2Component { id:string; source_pointer:string; props:Record<string,string>; pins:EnetV2Pin[]; }
export interface EnetV2Graph {
  components:EnetV2Component[]; nets:{name:string;pins:EnetV2PinRef[]}[]; unconnected_pins:EnetV2PinRef[]; uninterpreted_top_level:string[];
  summary:{component_count:number;pin_count:number;net_count:number;unconnected_pin_count:number;pin_props_reported_count:number;pin_props_absent_count:number};
  scope:'single-export-net-names'; physical_pin_verification:'not-run'; electrical_verification:'not-run'; persistence_verification:'not-run';
}
export interface EnetV2Report {
  schema_version:2; kind:'jlceda-enet-normalization'; profile_id:typeof ENET_V2_PROFILE_ID; source_text:string; source_sha256:string;
  state:'normalized'|'unsupported'|'invalid'|'unavailable'; graph:EnetV2Graph|null;
  error:null|'empty-source'|'unsupported-profile'|'invalid-json'|'invalid-profile-data'|'source-limit'; limits:string[];
}

function unicode(value:unknown):void {
  if (typeof value==='string') {
    for(let i=0;i<value.length;i++) {
      const code=value.charCodeAt(i);
      if(code>=0xd800&&code<=0xdbff) {
        const next=value.charCodeAt(++i);
        if(!(next>=0xdc00&&next<=0xdfff))throw new Error('Lone high surrogate');
      } else if(code>=0xdc00&&code<=0xdfff)throw new Error('Lone low surrogate');
    }
  } else if(Array.isArray(value))for(const child of value)unicode(child);
  else if(object(value))for(const [key,child] of Object.entries(value)){unicode(key);unicode(child);}
}

/** Lexical preflight counts only source containers, before JSON.parse or recursive validation. */
function boundedDepth(text:string):void {
  let depth=0,quoted=false,escape=false;
  for(const ch of text) {
    if(quoted) {
      if(escape)escape=false;
      else if(ch==='\\')escape=true;
      else if(ch==='"')quoted=false;
    } else if(ch==='"')quoted=true;
    else if(ch==='{'||ch==='[') {
      if(++depth>ENET_V2_MAX_DEPTH)throw new Error('Source container depth limit');
    } else if(ch==='}'||ch===']')depth--;
  }
}
const pointer=(s:string):string=>s.replace(/~/g,'~0').replace(/\//g,'~1');

function graphFromSource(value:Record<string,unknown>):EnetV2Graph {
  unicode(value);
  for(const section of requiredSections)if(!object(value[section]))throw new Error('Required object section missing');
  const collection=value.components as Record<string,unknown>,components:EnetV2Component[]=[],nets=new Map<string,EnetV2PinRef[]>(),unconnected_pins:EnetV2PinRef[]=[];
  let pin_count=0,pin_props_reported_count=0,pin_props_absent_count=0;
  for(const id of Object.keys(collection).sort()) {
    const c=collection[id];
    if(!id||!object(c)||!object(c.props)||!Object.values(c.props).every(v=>typeof v==='string')||!object(c.pinInfoMap))throw new Error('Invalid component data');
    if(Object.hasOwn(c.props,'Unique ID')&&c.props['Unique ID']!==id)throw new Error('Component key and Unique ID disagree');
    const source_pointer='/components/'+pointer(id),pins:EnetV2Pin[]=[];
    for(const pin_id of Object.keys(c.pinInfoMap).sort()) {
      const p=c.pinInfoMap[pin_id];
      if(!pin_id||!object(p)||typeof p.name!=='string'||typeof p.number!=='string'||typeof p.net!=='string'||p.number!==pin_id)throw new Error('Invalid pin data or key/number mismatch');
      const hasProps=Object.hasOwn(p,'props');
      if(hasProps&&!object(p.props))throw new Error('Explicit pin props must be an object');
      const props=hasProps?p.props as Record<string,unknown>:null;
      if(props!==null&&Object.hasOwn(props,'Pin Number')&&(typeof props['Pin Number']!=='string'||props['Pin Number']!==p.number))throw new Error('Pin Number property disagrees');
      const pin_pointer=source_pointer+'/pinInfoMap/'+pointer(pin_id),ref={component_id:id,pin_id,source_pointer:pin_pointer};
      pins.push({id:pin_id,source_pointer:pin_pointer,name:p.name,number:p.number,net:p.net,
        connection_state:p.net===''?'unconnected-reported':'net-reported',intentional_nc:'unknown',
        props_state:hasProps?'object-reported':'absent-in-source',props_source_pointer:hasProps?pin_pointer+'/props':null,props});
      pin_count++;
      if(hasProps)pin_props_reported_count++;else pin_props_absent_count++;
      if(p.net==='')unconnected_pins.push(ref);
      else {const entries=nets.get(p.net);if(entries)entries.push(ref);else nets.set(p.net,[ref]);}
    }
    components.push({id,source_pointer,props:c.props as Record<string,string>,pins});
  }
  return {components,nets:[...nets.keys()].sort().map(name=>({name,pins:nets.get(name)!})),unconnected_pins,
    uninterpreted_top_level:Object.keys(value).filter(k=>k!=='version'&&k!=='components').sort(),
    summary:{component_count:components.length,pin_count,net_count:nets.size,unconnected_pin_count:unconnected_pins.length,pin_props_reported_count,pin_props_absent_count},
    scope:'single-export-net-names',physical_pin_verification:'not-run',electrical_verification:'not-run',persistence_verification:'not-run'};
}

/** No host calls, property inference, cross-export merging or v1 migration. */
export function normalizeEnetV2(sourceText:string):EnetV2Report {
  return parseEnetV2Document(sourceText).report;
}

/** Keep the validated document available for project and rule comparisons, outside the persisted report. */
export function parseEnetV2Document(sourceText:string):{report:EnetV2Report;document:Record<string,unknown>|null} {
  if(typeof sourceText!=='string')throw new Error('ENET v2 source must be text');
  unicode(sourceText);
  const report:EnetV2Report={schema_version:2,kind:'jlceda-enet-normalization',profile_id:ENET_V2_PROFILE_ID,source_text:sourceText,
    source_sha256:createHash('sha256').update(sourceText,'utf8').digest('hex'),state:'unavailable',graph:null,error:'empty-source',limits:[...limits]};
  if(sourceText==='')return {report,document:null};
  if(Buffer.byteLength(sourceText,'utf8')>ENET_V2_MAX_BYTES){report.state='invalid';report.error='source-limit';return {report,document:null};}
  let value:unknown;
  try {
    const text=sourceText.replace(/^\uFEFF/,'');
    boundedDepth(text);
    value=parseStrictJson(text);
  }catch{report.state='invalid';report.error='invalid-json';return {report,document:null};}
  if(!object(value)||value.version!=='2.0.0'){report.state='unsupported';report.error='unsupported-profile';return {report,document:null};}
  try{report.graph=graphFromSource(value);report.state='normalized';report.error=null;}
  catch{report.state='invalid';report.error='invalid-profile-data';}
  return {report,document:report.graph?value:null};
}
