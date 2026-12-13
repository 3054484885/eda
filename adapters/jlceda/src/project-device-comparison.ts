/** Read-only DEVICE comparison against original device2.json metadata. */
import {observeSource} from './source-snapshot.js';
import {compareLibraryMetadata} from './library-metadata-comparison.js';
import {stableJson} from './project-tree.js';
import {parseEnvelope} from './probe.js';
type Obj=Record<string,unknown>;
const object=(v:unknown):v is Obj=>v!==null&&typeof v==='object'&&!Array.isArray(v);
export function compareProjectDevice(sourceDevice:unknown,targetSource:Buffer,mapping:unknown){
  if(!object(sourceDevice)||!object(sourceDevice.attributes)||typeof sourceDevice.uuid!=='string'||
    typeof sourceDevice.version!=='string'||!sourceDevice.version||typeof sourceDevice.display_title!=='string'||
    typeof sourceDevice.source!=='string'||typeof sourceDevice.custom_tags!=='string'||!Array.isArray(sourceDevice.images))
    throw Error('Complete original device metadata required');
  // Existing parser rejects repeated document IDs, conflicting history, JSON
  // ambiguity and unsupported collaborative state; no arbitrary winner selection.
  const observation=observeSource(targetSource);
  if(!Array.isArray(mapping)||mapping.length!==3)throw Error('Complete mapping required');
  const deviceMap=mapping.find(m=>m?.kind==='device'),symbolMap=mapping.find(m=>m?.kind==='symbol'),footprintMap=mapping.find(m=>m?.kind==='footprint');
  if(!deviceMap||!symbolMap||!footprintMap||deviceMap.source_uuid!==sourceDevice.uuid)throw Error('Original device mapping mismatch');
  const devices=observation.documents.filter(d=>d.doc_type==='DEVICE'&&d.uuid===deviceMap.target_uuid);
  if(devices.length!==1)throw Error('Exactly one selected DEVICE required');
  const d=devices[0]!,atoms=d.atoms;
  if(atoms.length!==1||atoms[0]?.type!=='META'||atoms[0].id!=='META'||atoms[0].deleted||!object(atoms[0].data))
    throw Error('Supported DEVICE must contain exactly one live META');
  const meta=atoms[0].data;
  if(Object.keys(meta).sort().join(',')!=='attributes,images,source,tags,title'||!object(meta.attributes)||
    typeof meta.title!=='string'||typeof meta.source!=='string'||!Array.isArray(meta.tags)||!Array.isArray(meta.images))
    throw Error('Complete DEVICE META schema required');
  JSON.parse(sourceDevice.custom_tags); // Require a standalone value before trusted wrapping.
  const sourceTags=parseEnvelope('{"ok":true,"value":'+sourceDevice.custom_tags+'}');
  if(!Array.isArray(sourceTags)||sourceTags.some(v=>typeof v!=='string')||meta.tags.some(v=>typeof v!=='string')||
    sourceDevice.images.some(v=>typeof v!=='string')||meta.images.some(v=>typeof v!=='string'))throw Error('Explicit device tags/images required');
  const info=(side:'source'|'target',attrs:Obj,title:string)=>({devices:[{uuid:deviceMap[side+'_uuid'],attributes:attrs,title}],
    symbols:[{uuid:symbolMap[side+'_uuid']}],footprints:[{uuid:footprintMap[side+'_uuid']}]});
  const metadata=compareLibraryMetadata(info('source',sourceDevice.attributes,sourceDevice.display_title),info('target',meta.attributes,meta.title),mapping);
  const provenanceMatched=stableJson(sourceTags)===stableJson(meta.tags)&&stableJson(sourceDevice.images)===stableJson(meta.images)&&sourceDevice.source===meta.source;
  const revisionMatched=sourceDevice.version===d.header.version;
  return {schema_version:1,kind:'jlceda-project-device-comparison',
    status:metadata.metadata_matched&&provenanceMatched&&revisionMatched?'project-device-matched':'project-device-differ',
    metadata_matched:metadata.metadata_matched,provenance_matched:provenanceMatched,revision_matched:revisionMatched,
    metadata,source_device:structuredClone(sourceDevice),target_document:d,target_source:observation.source,
    engineering_verified:false,content_equivalence_verified:false,
    limits:['Original archive DEVICE attributes, display title, revision, tags, images and source compared; vendor audit timestamps/owner metadata are not represented in target META.',
      'Explicit selected DEVICE only; project coverage, 3D binaries, complete dependencies, pin-pad mapping, saving, reopening and DRC remain separate.']};
}
