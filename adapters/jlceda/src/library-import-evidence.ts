/** Owner-side evidence recomputation. This module never authorizes a host save. */
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {parseEnvelope} from './probe.js';
import {stableJson} from './project-tree.js';
import {observeSource} from './source-snapshot.js';
import {compareLibrarySources} from './library-source-comparison.js';
import {compareProjectDevice} from './project-device-comparison.js';
import {validateLibraryImportRequest,verifyLibraryImportObservation} from './owned-library-import.cjs';
import {sourceInstanceIdentity} from './source-instance-identity.js';

const sha=(v:Buffer|string)=>createHash('sha256').update(v).digest('hex');
const parse=(v:string):any=>{JSON.parse(v);return parseEnvelope('{"ok":true,"value":'+v+'}');};

/** Local fixed parser, no shell, paths or programs supplied by source content. */
function archives(source:string,target:string):any {
  if(![process.env.TEMP,process.env.TMP,process.env.PYTHONPYCACHEPREFIX].every(p=>p&&/^D:[\\/]/i.test(p)))
    throw Error('Load project-env.ps1 before archive verification');
  const helper=fileURLToPath(new URL('../../../scripts/library_import_archives.py',import.meta.url));
  const run=spawnSync('python',[helper],{input:JSON.stringify({source_base64:source,target_base64:target}),
    encoding:'utf8',timeout:20000,maxBuffer:64*1024*1024,windowsHide:true});
  if(run.error||run.status!==0||run.signal)throw Error('Archive pair extraction failed; no retry or save');
  return parse(run.stdout);
}

export function verifyLibraryImportEvidence(inputRequest:any,observation:any){
  const request=validateLibraryImportRequest(inputRequest,inputRequest?.page);
  if(!observation||observation.schema_version!==1||observation.kind!=='owned-library-file-placement'||
    observation.archive_sha256!==request.file.sha256||observation.add?.ok!==true||
    !Array.isArray(observation.verification_observations)||observation.verification_observations.length!==1)
    throw Error('Single immediate import observation and original archive binding required');
  const candidate=observation.identity_mapping_candidate,added=observation.add.value;
  if(!candidate||candidate.archive_sha256!==request.file.sha256||candidate.target_project_uuid!==request.page.project_uuid||
    candidate.primitive_id!==added?.primitiveId||!Array.isArray(candidate.mapping))throw Error('Mapping provenance mismatch');
  const target=observation.target_archive_observation;
  if(target?.state!=='value'||target.archive_kind!=='epro2'||typeof target.base64!=='string'||target.base64.length>700000||
    typeof target.name!=='string'||!target.name.endsWith('.epro2'))throw Error('Official target EPRO2 required');
  const targetBytes=Buffer.from(target.base64,'base64');
  if(!targetBytes.length||targetBytes.length>512*1024||targetBytes.toString('base64')!==target.base64||targetBytes.length!==target.size)
    throw Error('Target archive bytes mismatch');
  const extracted=archives(request.file.base64,target.base64);
  const original=extracted.source,exported=extracted.target;
  if(original.inventory.archive_sha256!==request.file.sha256||exported.inventory.archive_sha256!==sha(targetBytes)||
    original.inventory.entries.find((e:any)=>e.path===original.inventory.source_entry)?.sha256!==sha(original.source_text)||
    exported.inventory.source_sha256!==sha(exported.source_text))throw Error('Archive extraction hash mismatch');
  const tables=original.inventory.library_metadata;
  if(['devices','symbols','footprints'].some(k=>Object.keys(tables[k]).length!==1)||
    original.inventory.summary.unresolved_known_edges!==0||original.inventory.unknown_metadata_tables.length||
    (tables.panelLibs&&Object.keys(tables.panelLibs).length))throw Error('Single complete selected library required');
  const device=tables.devices[request.expected.deviceUuid];
  if(!device||device.display_title!==request.expected.name||device.attributes.Symbol!==request.expected.symbolUuid||
    device.attributes.Footprint!==request.expected.footprintUuid||
    Object.entries(request.expected.properties).some(([k,v])=>device.attributes[k]!==v))throw Error('Original request differs from archived device');
  const mapping=candidate.mapping;
  const deviceCheck=compareProjectDevice(device,Buffer.from(exported.source_text),mapping);
  if(deviceCheck.status!=='project-device-matched')throw Error('Target project DEVICE differs');
  const byKind=Object.fromEntries(mapping.map((m:any)=>[m.kind,m]));
  if(byKind.symbol.source_uuid!==request.expected.symbolUuid||byKind.footprint.source_uuid!==request.expected.footprintUuid)
    throw Error('Original symbol/footprint mapping mismatch');
  const contentChecks=(['symbol','footprint'] as const).map(kind=>{
    const m=byKind[kind];
    const check=compareLibrarySources(original.source_text,exported.source_text,
      {docType:kind==='symbol'?'SYMBOL':'FOOTPRINT',sourceUuid:m.source_uuid,targetUuid:m.target_uuid});
    if(check.status!=='selected-library-rows-matched')throw Error('Target '+kind+' rows differ');
    return check;
  });
  // Derive a comparison view only. Original request/bytes remain unchanged.
  const projected=structuredClone(request);
  // Request properties may be a subset. Independently require every template
  // business value, including inherited properties with no instance ATTR.
  projected.expected.properties=Object.fromEntries(Object.entries(device.attributes).filter(([key])=>
    !['Device','Symbol','Footprint','Unique ID','Designator'].includes(key)));
  projected.expected.deviceUuid=byKind.device.target_uuid;
  projected.expected.symbolUuid=byKind.symbol.target_uuid;
  projected.expected.footprintUuid=byKind.footprint.target_uuid;
  for(const [key,kind] of [['SymbolName','symbol'],['FootprintName','footprint']] as const){
    if(Object.hasOwn(projected.expected.properties,key)){
      const ref=parse(projected.expected.properties[key]);ref.uuid=byKind[kind].target_uuid;
      projected.expected.properties[key]=JSON.stringify(ref);
    }
  }
  const sample=observation.verification_observations[0];
  // Independent source-library pins, not the request's potentially truncated list.
  const symbol=contentChecks[0]!.source.rows;
  const sourcePins=symbol.filter(a=>a.type==='PIN');
  if(!sourcePins.length||sourcePins.some(a=>a.data.partId!==sample.source.subPartName))
    throw Error('Single explicit symbol subpart required');
  const pins=sourcePins.map(pin=>{
    const attr=(key:string)=>{
      const matches=symbol.filter(a=>a.type==='ATTR'&&a.data.parentId===pin.id&&a.data.key===key);
      if(matches.length!==1||typeof matches[0]!.data.value!=='string'||matches[0]!.data.partId!==pin.data.partId)
        throw Error('Complete original symbol pin attributes required');
      return matches[0]!.data.value;
    };
    if(!Number.isSafeInteger(pin.data.x)||!Number.isSafeInteger(pin.data.y)||
      Object.hasOwn(pin.data,'yAxisDirection'))throw Error('Unsupported original symbol coordinates');
    return {pinNumber:attr('Pin Number'),pinName:attr('Pin Name'),dx:pin.data.x,dy:-(pin.data.y as number)};
  });
  if(new Set(pins.map(p=>p.pinNumber)).size!==pins.length||pins.length!==request.expected.pins.length||
    pins.some(p=>!request.expected.pins.some((q:any)=>stableJson(p)===stableJson(q))))
    throw Error('Request must include every original symbol pin');
  const instance=verifyLibraryImportObservation(projected,observation.before,observation.immediate,
    {before:observation.old_wires,current:sample.wires},added,sample.source);
  const doc=observeSource(Buffer.from(exported.source_text)).documents.find(d=>d.doc_type==='SCH_PAGE'&&d.uuid===request.page.page_uuid);
  if(!doc)throw Error('Selected target page missing from project archive');
  const targetInstance=sourceInstanceIdentity(doc,added.primitiveId);
  const components=doc.atoms.filter(a=>a.type==='COMPONENT'&&a.id===added.primitiveId&&!a.deleted);
  const component=components[0]?.data;
  if(components.length!==1||!component||component.x!==request.x||component.y!==-request.y||component.rotation!==0||
    component.isMirror!==false||component.partId!==sample.source.subPartName)throw Error('Archived target instance geometry mismatch');
  const attributes=doc.atoms.filter(a=>a.type==='ATTR'&&a.data?.parentId===added.primitiveId);
  const keys=new Set<string>();
  for(const attribute of attributes){
    const data=attribute.data!,key=data.key;
    if(attribute.deleted||typeof key!=='string'||!key||keys.has(key))throw Error('Conflicting instance attribute keys');
    keys.add(key);
    // Null is inheritance. Explicit business overrides must equal the complete
    // original template and the actual Source read; unknown explicit keys stop.
    if(['Device','Symbol','Footprint','Unique ID','Designator'].includes(key))continue;
    const value=data.value===null?device.attributes[key]:data.value;
    if(Object.hasOwn(device.attributes,key)){
      if(value!==device.attributes[key]||sample.source.properties[key]!==value)
        throw Error('Archived instance business override mismatch: '+key);
    }else if(data.value!==null||!['Reuse Block','Group ID','Channel ID'].includes(key)||sample.source.properties[key]!=='')
      throw Error('Unsupported instance business attribute: '+key);
  }
  for(const [key,value] of Object.entries({'Device':byKind.device.target_uuid,'Symbol':byKind.symbol.target_uuid,
    'Unique ID':instance.canvas.uniqueId,'Designator':added.designator})){
    const matches=attributes.filter(a=>a.data?.key===key);
    if(matches.length!==1||matches[0]!.deleted||matches[0]!.data?.value!==value)throw Error('Archived instance reference mismatch: '+key);
  }
  const footprint=attributes.filter(a=>a.data?.key==='Footprint');
  if(footprint.length!==1||footprint[0]!.deleted||![null,byKind.footprint.target_uuid].includes(footprint[0]!.data?.value))
    throw Error('Archived instance footprint override unsupported');
  return {schema_version:1,kind:'jlceda-library-import-evidence',status:'immediate-remapped-import-evidence-matched',
    request_sha256:sha(stableJson(request)),observation_sha256:sha(stableJson(observation)),
    source_archive_sha256:request.file.sha256,target_archive_sha256:sha(targetBytes),target_source_sha256:sha(exported.source_text),
    target_instance_sha256:targetInstance.sha256,target_component_part_id:targetInstance.part_id,
    project_uuid:request.page.project_uuid,page_uuid:request.page.page_uuid,primitive_id:added.primitiveId,
    unique_id:instance.canvas.uniqueId,mapping:structuredClone(mapping),device:deviceCheck,libraries:contentChecks,instance,original_symbol_pins:pins,
    archived_component:components[0],archived_identity_attributes:attributes.filter(a=>['Device','Symbol','Footprint','Unique ID','Designator'].includes(a.data?.key as string)),
    save_authorized:false,engineering_verified:false,fresh_process_verified:false,
    limits:['Offline owner recomputation over original bytes and recorded immediate observations, not a live save authorization.',
      'Selected instance references and translation-only source coordinates checked; inherited null Footprint is retained with DEVICE/library/API evidence.',
      '3D/model binary closure, physical pin-pad correctness, other archived page atoms, reopen, persistence and DRC remain separate.']};
}
