/** Offline predictions under explicit assumptions; never a host observation or BOM authorization. */
import type {NativeStaticV2Document} from './native-static-archive-v2.js';
import type {NativeInventoryV2Component} from './native-schematic-inventory-v2.js';
import type {NativeLocator,NativeObject} from './native-records.js';

export const SCALAR_CONTEXT='flat-base-local-library-assumption-v1';
export const SCALAR_KEYS=Object.freeze(['Manufacturer Part','Manufacturer','Supplier Part','Supplier'] as const);
type Layer={state:'absent'|'missing'|'null'|'string'|'unsupported';value:unknown;locator:NativeLocator|null};
function layer(present:boolean,value:unknown,locator:NativeLocator|null,hasValue=true):Layer {
  return {state:!present?'absent':!hasValue?'missing':value===null?'null':typeof value==='string'?'string':'unsupported',value:present&&hasValue?value:null,locator};
}
function object(v:unknown):v is NativeObject{return v!==null&&typeof v==='object'&&!Array.isArray(v);}

/** Called by the existing library observer with original parsed records, never a model-supplied report. */
export function predictNativeScalarAttributes(component:NativeInventoryV2Component,device:NativeStaticV2Document|undefined,
  symbol:NativeStaticV2Document|undefined,context:unknown){
  if(context!==SCALAR_CONTEXT)throw new Error('Explicit supported scalar context assumption required');
  const deviceMeta=device?.records.find(r=>r.outer.type==='META');
  const declarations=deviceMeta&&object(deviceMeta.payload.attributes)?deviceMeta.payload.attributes:null;
  const common:string[]=[];
  if(!device||!declarations)common.push('device-cache-from-source-unavailable');
  if(!symbol||component.symbol_resolution!=='resolved'||component.symbol_uuid!==symbol.uuid)common.push('symbol-not-resolved');
  if(component.symbol_doc_type!==2)common.push('unsupported-symbol-kind');
  if(declarations?.Symbol!==component.symbol_uuid)common.push('device-symbol-not-matched');
  const fields=SCALAR_KEYS.map(key=>{
    const instance=component.attributes.find(a=>a.key===key);
    const defaults=(symbol?.records??[]).filter(r=>r.outer.type==='ATTR'&&r.payload.key===key&&
      ((r.payload.parentId===''&&r.payload.partId===component.part_id)||r.payload.parentId===component.part_id));
    const shortages=[...common];if(defaults.length>1)shortages.push('duplicate-symbol-default');
    const def=defaults[0];
    const layers={instance:layer(!!instance,instance?.value,instance?.locator??null,instance?.value_state==='present'),
      device:layer(!!declarations&&Object.hasOwn(declarations,key),declarations?.[key],deviceMeta?.locator??null),
      symbol:layer(!!def,def?.payload.value,def?.locator??null,!!def&&Object.hasOwn(def.payload,'value'))};
    // Preserve malformed/missing declarations even if a higher layer could conceal them.
    for(const [name,value] of Object.entries(layers))if(value.state==='unsupported'||value.state==='missing')shortages.push(name+'-'+value.state+'-value');
    let selected:'instance'|'device'|'symbol'|null=null;
    if(!shortages.length){
      for(const name of ['instance','device','symbol'] as const){if(layers[name].state==='string'){selected=name;break;}}
      if(!selected)shortages.push('no-declared-scalar-value');
    }
    return {key,layers,state:shortages.length?'incomplete':'predicted-candidate',
      predicted_value:selected?layers[selected].value:null,selected_layer:selected,
      selected_locator:selected?layers[selected].locator:null,shortages};
  });
  return {schema_version:1,kind:'jlceda-native-scalar-prediction',profile_id:'jlceda-scalar-source-rules-v4117-v1',
    context_assumption:SCALAR_CONTEXT,context_verification:'not-established',
    assumptions:['base assembly view without variant overrides','flat page without hierarchical instance overrides',
      'runtime device and symbol cache equal the same-source library declarations'],
    fields,host_verification:'not-run',engineering_verification:'not-run',design_use:'not-authorized',
    unsupported:['Name and formula expansion','Device Symbol Footprint and Designator','BOM and PCB eligibility',
      'variant and hierarchical instance context','runtime cache acquisition','physical pin mapping']};
}
