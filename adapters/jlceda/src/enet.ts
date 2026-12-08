/** Explicit .enet export profile only. Source strings and property values are data. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseEnvelope } from './probe.js';

const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const profile: unknown = JSON.parse(readFileSync(new URL('../../../knowledge/config/jlceda-enet-profile-v1.json',import.meta.url),'utf8'));
if (!object(profile) || profile.profile_id !== 'easyeda-enet-2.0.0-v1' || profile.native_version !== '2.0.0' ||
    !Array.isArray(profile.required_sections) || JSON.stringify(profile.required_sections) !== JSON.stringify(['components','designRule','differentialPair','netClass','equalLengthNetGroup']) ||
    !Array.isArray(profile.limits) || !profile.limits.length || !profile.limits.every(v=>typeof v==='string'&&v.length>0)) throw new Error('Unsupported local ENET profile configuration');
const requiredSections = Object.freeze([...profile.required_sections] as string[]);
const limits = Object.freeze([...profile.limits] as string[]);
export const ENET_PROFILE_ID = 'easyeda-enet-2.0.0-v1';

export interface PinRef { component_id: string; pin_id: string; source_pointer: string; }
export interface EnetPin {
  id: string; source_pointer: string; name: string; number: string; net: string;
  connection_state: 'net-reported' | 'unconnected-reported'; intentional_nc: 'unknown'; props: Record<string, unknown>;
}
export interface EnetComponent { id: string; source_pointer: string; props: Record<string,string>; pins: EnetPin[]; }
export interface EnetGraph {
  components: EnetComponent[]; nets: {name:string;pins:PinRef[]}[]; unconnected_pins: PinRef[]; uninterpreted_top_level:string[];
  summary: {component_count:number;pin_count:number;net_count:number;unconnected_pin_count:number};
  scope:'single-export-net-names';physical_pin_verification:'not-run';electrical_verification:'not-run';persistence_verification:'not-run';
}
export interface EnetReport {
  schema_version:1;kind:'jlceda-enet-normalization';profile_id:typeof ENET_PROFILE_ID;source_text:string;source_sha256:string;
  state:'normalized'|'unsupported'|'invalid'|'unavailable';graph:EnetGraph|null;
  error:null|'empty-source'|'unsupported-profile'|'invalid-json'|'invalid-profile-data';limits:string[];
}
function unicode(value: unknown): void {
  if (typeof value === 'string') {
    for (let i=0;i<value.length;i++) {
      const code=value.charCodeAt(i);
      if (code>=0xd800 && code<=0xdbff) {
        const next=value.charCodeAt(++i);
        if (!(next>=0xdc00 && next<=0xdfff)) throw new Error('Lone high surrogate');
      } else if (code>=0xdc00 && code<=0xdfff) throw new Error('Lone low surrogate');
    }
  } else if (Array.isArray(value)) for (const item of value) unicode(item);
  else if (object(value)) for (const [key,item] of Object.entries(value)) {unicode(key);unicode(item);}
}
const pointer = (s:string):string => s.replace(/~/g,'~0').replace(/\//g,'~1');

function graphFromProfile(value: Record<string,unknown>): EnetGraph {
  unicode(value);
  for (const section of requiredSections) if (!object(value[section])) throw new Error('Required object section missing');
  const collection=value.components as Record<string,unknown>,components:EnetComponent[]=[],nets=new Map<string,PinRef[]>(),unconnected_pins:PinRef[]=[];
  let pin_count=0;
  for (const id of Object.keys(collection).sort()) {
    const c=collection[id];
    if (!id || !object(c) || !object(c.props) || !Object.values(c.props).every(v=>typeof v==='string') || !object(c.pinInfoMap)) throw new Error('Invalid component data');
    if (Object.hasOwn(c.props,'Unique ID') && c.props['Unique ID']!==id) throw new Error('Component key and Unique ID disagree');
    const source_pointer='/components/'+pointer(id),pins:EnetPin[]=[];
    for (const pin_id of Object.keys(c.pinInfoMap).sort()) {
      const p=c.pinInfoMap[pin_id];
      if (!pin_id || !object(p) || typeof p.name!=='string' || typeof p.number!=='string' || typeof p.net!=='string' || !object(p.props) || p.number!==pin_id) throw new Error('Invalid pin data or key/number mismatch');
      if (Object.hasOwn(p.props,'Pin Number') && (typeof p.props['Pin Number']!=='string' || p.props['Pin Number']!==p.number)) throw new Error('Pin Number property disagrees');
      const pin_pointer=source_pointer+'/pinInfoMap/'+pointer(pin_id),ref={component_id:id,pin_id,source_pointer:pin_pointer};
      pins.push({id:pin_id,source_pointer:pin_pointer,name:p.name,number:p.number,net:p.net,
        connection_state:p.net===''?'unconnected-reported':'net-reported',intentional_nc:'unknown',props:p.props});
      pin_count++;
      if (p.net==='') unconnected_pins.push(ref);
      else {const entries=nets.get(p.net);if(entries)entries.push(ref);else nets.set(p.net,[ref]);}
    }
    components.push({id,source_pointer,props:c.props as Record<string,string>,pins});
  }
  return {components,nets:[...nets.keys()].sort().map(name=>({name,pins:nets.get(name)!})),unconnected_pins,
    uninterpreted_top_level:Object.keys(value).filter(k=>k!=='version'&&k!=='components').sort(),
    summary:{component_count:components.length,pin_count,net_count:nets.size,unconnected_pin_count:unconnected_pins.length},
    scope:'single-export-net-names',physical_pin_verification:'not-run',electrical_verification:'not-run',persistence_verification:'not-run'};
}

/** No host calls or evaluation. A normalized graph reports this export, not engineering truth. */
export function normalizeEnet(sourceText:string):EnetReport {
  if (typeof sourceText!=='string') throw new Error('ENET source must be text');
  // Bare UTF-16 surrogate units have no faithful UTF-8 byte representation. Reject rather than hash replacement bytes.
  unicode(sourceText);
  const report:EnetReport={schema_version:1,kind:'jlceda-enet-normalization',profile_id:ENET_PROFILE_ID,source_text:sourceText,
    source_sha256:createHash('sha256').update(sourceText,'utf8').digest('hex'),state:'unavailable',graph:null,error:'empty-source',limits:[...limits]};
  if (sourceText==='') return report;
  let value:unknown;
  try {
    const text=sourceText.replace(/^\uFEFF/,'');
    // Validate the raw input as one JSON value before envelope wrapping, which by itself could admit sibling injection.
    JSON.parse(text);
    value=parseEnvelope('{"ok":true,"value":'+text+'}');
  } catch {report.state='invalid';report.error='invalid-json';return report;}
  if (!object(value) || value.version!=='2.0.0') {report.state='unsupported';report.error='unsupported-profile';return report;}
  try {report.graph=graphFromProfile(value);report.state='normalized';report.error=null;}
  catch {report.state='invalid';report.error='invalid-profile-data';}
  return report;
}
