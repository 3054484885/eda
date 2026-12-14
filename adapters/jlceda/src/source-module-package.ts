/** Package declaration candidates from source libraries, not native pin-map resolution. */
import type {BoundProject,SourceBinding} from './source-context.js';
import {observeDevices} from './source-device.js';
import {observeCorrespondence} from './source-correspondence.js';
import {resolvePackageWitnesses,type PackageWitnessInput} from './source-package-witness.js';

export function observeModulePackages(project:BoundProject,binding:SourceBinding,pageUuid:string,componentIds:string[],inputs:PackageWitnessInput[]=[]){
 if(!Array.isArray(componentIds)||!componentIds.length||componentIds.length>2048||componentIds.some(id=>typeof id!=='string'||!id.length)||new Set(componentIds).size!==componentIds.length)
  throw new Error('Explicit distinct module package selection required');
 const selected=new Set(componentIds);
 const devices=observeDevices(project).components.filter(c=>c.source.path===binding.path&&c.source.document_uuid===pageUuid&&selected.has(c.source.atom_id));
 if(devices.length!==selected.size)throw new Error('Package selection absent from bound page');
 const documents=new Map(binding.observation.documents.map(d=>[d.uuid,d]));
 const sourceComponents=observeCorrespondence(project).components;
 const witnesses=resolvePackageWitnesses(binding,pageUuid,componentIds,inputs);
 const components=devices.map(device=>{
  const correspondence=device.library_comparisons;
  const footprint=correspondence.footprint;
  const instance=footprint.instance,library=footprint.library;
  const evidence=witnesses.get(device.source.atom_id);
  const witnessedReference=evidence?.mapping.find((m:any)=>m.kind==='footprint')?.target_uuid as string|undefined;
  if(evidence&&!(instance.state==='unknown'&&instance.claims.length===1&&instance.claims[0]!.value===null||
     instance.state==='explicit'&&instance.value===witnessedReference))throw Error('Unsupported witnessed footprint instance claim');
  // A library candidate is a separate hypothesis; never overwrite absent/unknown instance values.
  const reference=witnessedReference??(instance.state==='explicit'?instance.value:instance.state==='missing'&&library.state==='explicit'?library.value:null);
  const basis=evidence?'recorded-import-witness':instance.state==='explicit'?'instance-explicit':instance.state==='missing'&&library.state==='explicit'?'device-library-candidate':'unresolved';
  const conflict=Object.values(correspondence).some(c=>c.state==='different-source-claims');
  const controls=device.instance_controls.some(c=>c.state==='reported-uninterpreted');
  const document=typeof reference==='string'?documents.get(reference):undefined;
  const state=conflict?'conflicting-library-declarations':controls?'uninterpreted-instance-controls':device.symbol_pin_scope!=='observed-part'?'unresolved-symbol-part':
   reference===null?'unresolved-footprint-reference':!document?'missing-footprint-document':document.doc_type!=='FOOTPRINT'?'wrong-footprint-type':'package-candidate';
  const pads=document?.doc_type==='FOOTPRINT'?document.atoms.filter(a=>!a.deleted&&a.type==='PAD').map(atom=>({
   source:{path:binding.path,sha256:binding.observation.source.sha256,document_uuid:document.uuid,document_type:document.doc_type,line:atom.line,atom_id:atom.id,field:'/num'},
   atom,number:typeof atom.data?.num==='string'&&atom.data.num.length?atom.data.num:null})):[];
  const source=device.device;
  const component=sourceComponents.find(c=>c.source.path===binding.path&&c.source.document_uuid===pageUuid&&c.source.atom_id===device.source.atom_id)!;
  const pins=component.pins.pins.map(p=>({source:p.source,atom:p.atom,number:p.number.state==='explicit'?p.number.value:null,number_claims:p.number}));
  const numbers=[...new Set([...pins.flatMap(p=>p.number===null?[]:[p.number]),...pads.flatMap(p=>p.number===null?[]:[p.number])])].sort();
  const candidates=numbers.map(number=>{
   const sp=pins.filter(p=>p.number===number),pp=pads.filter(p=>p.number===number);
   return {number,pins:sp.map(p=>p.source),pads:pp.map(p=>p.source),
    state:sp.length>1||pp.length>1?'ambiguous-number':!sp.length?'pad-only':!pp.length?'pin-only':'equal-number-declarations',mapping:'not-verified'};
  });
  const blockers:string[]=[];
  if(state!=='package-candidate')blockers.push(state);
  if(!pins.length)blockers.push('empty-selected-pin-inventory');
  if(!pads.length)blockers.push('empty-pad-inventory');
  if(pins.some(p=>p.number===null))blockers.push('unknown-pin-numbers');
  if(pads.some(p=>p.number===null))blockers.push('unknown-pad-numbers');
  for(const kind of ['ambiguous-number','pad-only','pin-only'])if(candidates.some(p=>p.state===kind))blockers.push(kind);
  if(device.other_part_pins.length)blockers.push('other-part-pins-outside-selection');
  if(device.orphan_pins.length)blockers.push('orphan-symbol-pins');
  return {component_source:device.source,state,basis,reference,device:source,library_comparisons:correspondence,instance_controls:device.instance_controls,
   effective_reference_witness:evidence?{request_sha256:evidence.request_sha256,observation_sha256:evidence.observation_sha256,
    target_archive_sha256:evidence.target_archive_sha256,target_source_sha256:evidence.target_source_sha256,
    reported_project_uuid:evidence.project_uuid,page_uuid:evidence.page_uuid,primitive_id:evidence.primitive_id,
    target_instance_sha256:evidence.target_instance_sha256,mapping:evidence.mapping,
    scope:/\.epru$/i.test(binding.path)?'exact-exported-epru-selected-instance':'folder-selected-instance-and-library-declarations',
    bound_source_sha256:binding.observation.source.sha256,project_identity:'not-verified',host_observation_authenticity:'not-verified',
    report_origin:'caller-supplied-record-recomputed',persistence:'not-verified',freshness:'not-verified',save_authorized:false}:null,
   symbol_pin_scope:device.symbol_pin_scope,pins,pads,number_candidates:candidates,
   other_part_pins:device.other_part_pins,orphan_pins:device.orphan_pins,
   unknown_pin_numbers:pins.filter(p=>p.number===null).map(p=>p.source),unknown_pad_numbers:pads.filter(p=>p.number===null).map(p=>p.source),
   number_coverage:{state:blockers.length?'incomplete':'one-to-one-declaration-candidate',blockers,
    physical_mapping:'not-verified'},
   inheritance:'not-applied',physical_mapping:'not-verified',host_verification:'not-run'};
 });
 return {schema_version:1,kind:'jlceda-source-module-package-candidates',components,
  summary:{components:components.length,package_candidates:components.filter(c=>c.state==='package-candidate').length,
   conflicting_components:components.filter(c=>c.state==='conflicting-library-declarations').length,
   equal_number_declarations:components.reduce((n,c)=>n+c.number_candidates.filter(p=>p.state==='equal-number-declarations').length,0)},
  limits:['DEVICE library fallback is an explicit candidate basis only; absent/null/ambiguous instance values are never changed.',
   'Conflicting symbol/footprint declarations and reported instance controls block package-candidate state; raw inventory remains for review.',
   'Equal numbers do not establish native pin-map, swap behavior, package applicability, copper connectivity or engineering acceptance.']};
}
