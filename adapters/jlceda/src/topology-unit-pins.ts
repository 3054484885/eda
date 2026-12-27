import {isDeepStrictEqual as same} from 'node:util';
import type {compareSourceBindings} from './paired-netlists.js';
import type {observeBlockedTopology, ScopedTopologyCandidateInput} from './scoped-topology-candidate.js';

type Units = NonNullable<ReturnType<typeof compareSourceBindings>['unit_pins']>;
const key = (uid:string, number:string) => JSON.stringify([uid,number]);
function check(value:unknown, what:string): asserts value {
  if (!value) throw Error('Unit replay mismatch: '+what);
}

// Only for an already re-derived blocked observation and a separately replayed host capture.
// Consume the entire exported page inventory, including pins outside the selected nets.
export function checkTopologyUnitPins(projection:ScopedTopologyCandidateInput['projection'],
    observation:ReturnType<typeof observeBlockedTopology>, units:Units) {
  check(projection.engineering_verified===false && observation.engineering_verified===false &&
    units.engineering_verified===false && units.pin_to_pad_mapping==='unverified' &&
    !units.missing.length && !units.unmatched_nc.length, 'scope or missing evidence');
  const sources=projection.components.filter(c=>c.enet_component);
  const pending=new Map(sources.map(c=>[c.primitive_id,c]));
  check(pending.size===sources.length && pending.size>0, 'source units');
  const indexed=new Map<string,{unit:Units['parts'][number],pin:Units['parts'][number]['pins'][number],
    mapped:boolean,selected:boolean}>();
  const pads=new Set<string>();
  // Reconstruct membership from all checked pin declarations, independent of the supplied net rows.
  const named=new Map<string,{total:number,selected:number}>();
  let blank=0;
  for(const unit of units.parts) {
    const c=pending.get(unit.primitive_id);
    check(c && same(c.source,unit.source) && c.unique_id.value===unit.unique_id && c.designator.value===unit.designator &&
      unit.subpart_relation==='equal' && unit.subpart_name===c.part_id && unit.source_part_id===c.part_id &&
      c.source_part && same(c.source_part,unit.template_part) && unit.pcb_source && !unit.unmatched_templates.length &&
      unit.identity_conflicts?.length===0,'unit identity');
    pending.delete(unit.primitive_id);
    const pins=new Map(c.pins.map(t=>[t.number.value,t]));
    check(pins.size===c.pins.length && pins.size>0,'source pin numbers');
    for(const pin of unit.pins) {
      const id=key(unit.unique_id,pin.number), t=pins.get(pin.number), exp=t?.enet_pin;
      check(t && exp && !indexed.has(id) && pin.primitive_id===unit.primitive_id+'-'+t.source.atom_id &&
        same(pin.template,{source:t.source,number:t.number,name:t.name}) && pin.name===t.name.value &&
        exp.number===pin.number && exp.name===pin.name && exp.name===pin.schematic_name &&
        exp.sha256===projection.export_source.sha256 && exp.pointer===pin.schematic && exp.pointer===pin.pcb &&
        exp.net===pin.schematic_net && exp.net===pin.pcb_net && pin.pads.length,'pin or export');
      pins.delete(pin.number);
      check(pin.intentional_nc==='unknown' && t.intentional_nc==='not-verified' &&
        pin.no_connected===(exp.net==='') && same(pin.instance_nc.map(a=>'value' in a?a.value:null),exp.net===''?['yes']:[]),'NC evidence');
      if(exp.net==='') blank++;
      for(const pad of pin.pads) {
        const padId=key(unit.pcb_source.atom_id,pad.id);
        check(pad.number===pin.number && pad.net===exp.net && !pads.has(padId),'pad association');
        pads.add(padId);
      }
      if(exp.net!==''){
        const group=named.get(exp.net)??{total:0,selected:0};
        group.total++;
        if(c.selected)group.selected++;
        named.set(exp.net,group);
      }else check(!c.selected,'selected pin without a named net');
      indexed.set(id,{unit,pin,mapped:t.state==='matched-pin',selected:c.selected});
    }
    check(!pins.size,'missing pin');
  }
  check(!pending.size,'missing unit');
  const links=[];
  for(const net of observation.nets){
    const group=named.get(net.raw_name);
    check(group?.selected && net.endpoints.length===group.total,'incomplete or unexpected net');
    named.delete(net.raw_name);
    const state=group.total===1?'single-endpoint':group.selected===group.total?'internal-interconnect':'external-endpoints';
    check(net.state===state && net.classification===(state==='external-endpoints'?'boundary-candidate':state),
      'net classification');
    for(const e of net.endpoints){
      const id=key(e.component_id,e.pin_id), row=indexed.get(id);
      check(row && row.pin.schematic_net===net.raw_name && row.pin.schematic===e.source_pointer,'endpoint');
      indexed.delete(id);
      const {unit,pin,mapped}=row;
      check(e.membership===(row.selected?'selected':mapped?'external-mapped-page-pin':'outside-selected-ids-export-only') &&
        (!row.selected || mapped) && same(e.source_mapping,mapped?
          {component_source:unit.source,pin_source:pin.template!.source,selected:row.selected}:null),'source locator');
      links.push({raw_name:net.raw_name,component_id:e.component_id,pin_id:e.pin_id,membership:e.membership,
        unit_id:unit.primitive_id,instance_pin:pin.primitive_id,schematic:pin.schematic,pcb:pin.pcb,
        direct_symbol_relation:unit.direct_symbol_relation,pcb_source:unit.pcb_source,pad_ids:pin.pads.map(p=>p.id)});
    }
  }
  check(links.length,'empty selection');
  for(const group of named.values()) check(!group.selected,'unaccounted selected net');
  return {summary:{units:units.parts.length,pins:links.length+indexed.size,blank,pads:pads.size,
    endpoints:links.length,selected:links.filter(l=>l.membership==='selected').length,
    external_mapped:links.filter(l=>l.membership==='external-mapped-page-pin').length,
    export_only:links.filter(l=>l.membership==='outside-selected-ids-export-only').length,
    pad_links:links.reduce((n,l)=>n+l.pad_ids.length,0),outside_topology:indexed.size},links,
    pin_to_pad_mapping:'unverified',intentional_nc:'unknown',engineering_verified:false};
}
