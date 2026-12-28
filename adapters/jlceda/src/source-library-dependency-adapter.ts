import type {SourceBinding} from './source-context.js';
import {compileLibraryDependencyObservation, type LibraryDependencyObservation, type LibraryDependencyObservationInput} from './library-dependency-observation.js';
import {observeLibraryDependencies} from './source-library-dependencies.js';

const SHA256=/^[a-f0-9]{64}$/i;
const dependencyKinds=new Map([['Symbol','SYMBOL'],['Footprint','FOOTPRINT'],['3D Model','MODEL3D']]);
const MAX_MODEL_DECLARATIONS=8192;

const object=(value:unknown):value is Record<string,unknown> =>
  value!==null && typeof value==='object' && !Array.isArray(value);

/**
 * Keep the exact DEVICE META 3D model reference visible to the generic
 * dependency contract. The source observer deliberately only traverses
 * Symbol/Footprint documents, so this projection records MODEL3D as an
 * explicitly unsupported edge rather than silently dropping it or treating
 * it as a resolved library dependency.
 */
function dependencyClaims(source:ReturnType<typeof observeLibraryDependencies>) {
  const roots=new Set(source.roots);
  const claims=[...source.edges];
  for(const {document,source:documentLocator} of source.documents) {
    if(!roots.has(document.uuid) || document.doc_type!=='DEVICE') continue;
    for(const atom of document.atoms) {
      if(atom.deleted || atom.type!=='META' || !object(atom.data?.attributes) ||
         !Object.hasOwn(atom.data.attributes,'3D Model')) continue;
      if(claims.length-source.edges.length>=MAX_MODEL_DECLARATIONS) throw new Error('3D model declaration limit exceeded');
      claims.push({from:document.uuid,key:'3D Model',value:atom.data.attributes['3D Model'],state:'unsupported',
        source:{...documentLocator,line:atom.line,atom_id:atom.id,field:'/attributes/3D Model'},
      });
    }
  }
  return claims;
}

/**
 * Adapt source-observed DEVICE META references to the generic dependency
 * contract. Source-file digests are content-version IDs; they do not claim
 * a vendor revision or target-library inventory.
 */
export function adaptSourceLibraryDependencies(
  binding:SourceBinding,
  rootIds:string[],
):{schema_version:1;kind:'jlceda-source-library-dependency-adaptation';inputs:LibraryDependencyObservationInput[];observations:LibraryDependencyObservation[];source_observation:ReturnType<typeof observeLibraryDependencies>;source_identity:{identity_kind:'source-document-content';identity_scope:'single-source-document';source_path:string;source_sha256:string;document_id:string;document_type:string};limits:string[]} {
  const source=observeLibraryDependencies(binding,rootIds);
  const digest=binding.observation.source.sha256;
  if(!SHA256.test(digest)) throw new Error('Source library adapter requires the observed source SHA-256.');
  const sourceNamespace=`jlceda-source-document:${binding.path}`;
  const contentRevision=`source-document-content-sha256:${digest.toLowerCase()}`;
  const supportedKinds=['SYMBOL','FOOTPRINT'];
  const inputs:LibraryDependencyObservationInput[]=dependencyClaims(source).map(edge=>{
    const dependencyKind=dependencyKinds.get(edge.key);
    return {
      schema_version:1,
      kind:'jlceda-library-dependency-observation-input',
      source_snapshot:{namespace_id:sourceNamespace,identity_kind:'source-document-content',identity_scope:'single-source-document',snapshot_id:contentRevision,revision:contentRevision,root_sha256:digest.toLowerCase()},
      owner:{id:edge.from,kind:edge.source.document_type},
      dependency_kind:dependencyKind??edge.key,
      relation:edge.key,
      raw_reference:edge.value,
      source_locator:{source_path:edge.source.path,source_sha256:edge.source.sha256,document_id:edge.source.document_uuid,
        document_type:edge.source.document_type,field_path:edge.source.field,atom_id:edge.source.atom_id,line:edge.source.line},
      target_namespace:null,
      target_candidates:[],
      reference_mode:'target_id',
      coverage:{enumeration_status:'unknown',complete:false,truncated:false,parser_status:'success',supported_dependency_kinds:dependencyKind===undefined?[]:supportedKinds},
      source_edge_state:edge.state,
      source_adaptation:'offline-source-reference-only',
    };
  });
  const observations=inputs.map(compileLibraryDependencyObservation);
  return {schema_version:1,kind:'jlceda-source-library-dependency-adaptation',inputs,observations,source_observation:source,
    source_identity:{identity_kind:'source-document-content',identity_scope:'single-source-document',source_path:binding.path,source_sha256:digest.toLowerCase(),document_id:binding.uuid,document_type:binding.doc_type},
    limits:['Source identity is one source document only; its digest is not an EPRJ3 project root, project revision or immutable project snapshot.',
      'No target library namespace, snapshot, revision, root digest or complete inventory is supplied. Symbol and Footprint target resolution remains unknown; target absence is unproven.',
      `The source traversal covers DEVICE META Symbol/Footprint fields. Up to ${MAX_MODEL_DECLARATIONS} exact DEVICE META 3D Model declarations are retained without resolving any model assets. Inheritance and external resource resolution remain unsupported.`,
      'This offline projection performs no host calls, library writes, EDA edits, save, reopen or electrical/physical verification.']};
}
