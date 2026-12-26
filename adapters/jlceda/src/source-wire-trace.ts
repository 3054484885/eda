import {isDeepStrictEqual} from 'node:util';
import type {observeSourceCoverage} from './source-coverage.js';
import type {observeSourceContacts} from './source-contacts.js';

type Coverage=ReturnType<typeof observeSourceCoverage>;
type Contacts=ReturnType<typeof observeSourceContacts>;

// Both inputs are computed in process from one capture. A WIRE ID is never a net name.
export function joinWireTrace(coverage:Coverage,contacts:Contacts,missingSymbols:ReadonlySet<string>) {
  const {scope,page_rows,exported}=coverage;
  if(!scope.board||scope.board!==contacts.selection.board||scope.page!==contacts.selection.page_uuid)
    throw Error('Wire trace board or page mismatch');
  const owners=new Map(page_rows.map(c=>[c.source.atom_id,c.source]));
  if(owners.size!==page_rows.length)throw Error('Duplicate wire trace instance');
  const source=new Map(contacts.pins.map(p=>[p.id,p]));
  if(source.size!==contacts.pins.length)throw Error('Duplicate wire trace pin');
  const counts=new Map<string,number>();
  for(const p of contacts.pins){
    const c=p.component_source;
    counts.set(c.atom_id,(counts.get(c.atom_id)??0)+1);
    if(c.document_uuid!==scope.page||!isDeepStrictEqual(owners.get(c.atom_id),c)||
       p.id!==JSON.stringify([c.atom_id,p.pin_source.atom_id]))throw Error('Wire trace locator mismatch');
  }
  const gaps=page_rows.filter(c=>{
    const id=c.source.atom_id,n=counts.get(id)??0;
    if(n===c.pin_rows)return false;
    if(n||!missingSymbols.has(id))throw Error('Wire trace component census mismatch');
    return true;
  });
  const skipped=new Set(gaps.map(c=>c.source.atom_id));
  const rows=exported.flatMap(c=>c.pins.map(p=>({id:c.id,designator:c.designator,...p})));
  const unsupported_export_pins:typeof rows=[],seen=new Set<string>();
  const mapped=new Map<string,typeof rows[number]>(),unresolved_export_pins:typeof rows=[];
  for(const p of rows){
    if(p.primitive_id===null&&p.source_pin===null){unresolved_export_pins.push(p);continue;}
    const key=JSON.stringify([p.primitive_id,p.source_pin?.atom_id]),pin=source.get(key);
    if(seen.has(key))throw Error('Duplicate export assignment to wire trace pin');
    seen.add(key);
    if(p.primitive_id&&p.source_pin&&skipped.has(p.primitive_id)){unsupported_export_pins.push(p);continue;}
    if(!pin||!isDeepStrictEqual(pin.pin_source,p.source_pin)||pin.number.state!=='explicit'||pin.number.value!==p.number)
      throw Error('Wire trace symbol pin or number mismatch');
    mapped.set(key,p);
  }
  const pins=contacts.pins.map(p=>({...p,exported:mapped.get(p.id)??null}));
  return {pins,unresolved_export_pins,unsupported_export_pins,
    geometry_gaps:gaps.map(c=>({...c,reason:'missing-instance-symbol-declaration'})),
    trace_summary:{export_pins:rows.length,mapped_pins:mapped.size,
    unsupported_export_pins:unsupported_export_pins.length,unsupported_page_pin_rows:gaps.reduce((n,c)=>n+c.pin_rows,0),
    unresolved_export_pins:unresolved_export_pins.length,page_pins_without_export:pins.length-mapped.size,
    mapped_without_contact:pins.filter(p=>p.exported&&p.state==='no-geometric-contact').length},
    connectivity:'not-inferred',engineering_gate:'blocked',engineering_verified:false};
}
