import type {SourceBinding} from './source-context.js';
import {compileLibraryDependencyObservation, type LibraryDependencyObservation, type LibraryDependencyObservationInput} from './library-dependency-observation.js';
import {observeLibraryDependencies} from './source-library-dependencies.js';

const SHA256=/^[a-f0-9]{64}$/i;

/**
 * Adapt only source-observed DEVICE META Symbol/Footprint references to the
 * generic dependency contract. Source-file digests are content-version IDs;
 * they do not claim a vendor revision or target-library inventory.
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
  const inputs:LibraryDependencyObservationInput[]=source.edges.map(edge=>{
    const dependencyKind=edge.key==='Symbol'?'SYMBOL':edge.key==='Footprint'?'FOOTPRINT':undefined;
    if(!dependencyKind) throw new Error('Source library adapter received an unsupported dependency field.');
    return {
      schema_version:1,
      kind:'jlceda-library-dependency-observation-input',
      source_snapshot:{namespace_id:sourceNamespace,identity_kind:'source-document-content',identity_scope:'single-source-document',snapshot_id:contentRevision,revision:contentRevision,root_sha256:digest.toLowerCase()},
      owner:{id:edge.from,kind:'DEVICE'},
      dependency_kind:dependencyKind,
      relation:edge.key,
      raw_reference:edge.value,
      source_locator:{source_path:edge.source.path,source_sha256:edge.source.sha256,document_id:edge.source.document_uuid,
        document_type:edge.source.document_type,field_path:edge.source.field,atom_id:edge.source.atom_id,line:edge.source.line},
      target_namespace:null,
      target_candidates:[],
      reference_mode:'target_id',
      coverage:{enumeration_status:'unknown',complete:false,truncated:false,parser_status:'success',supported_dependency_kinds:supportedKinds},
      source_edge_state:edge.state,
      source_adaptation:'offline-source-reference-only',
    };
  });
  const observations=inputs.map(compileLibraryDependencyObservation);
  return {schema_version:1,kind:'jlceda-source-library-dependency-adaptation',inputs,observations,source_observation:source,
    source_identity:{identity_kind:'source-document-content',identity_scope:'single-source-document',source_path:binding.path,source_sha256:digest.toLowerCase(),document_id:binding.uuid,document_type:binding.doc_type},
    limits:['Source identity is one source document only; its digest is not an EPRJ3 project root, project revision or immutable project snapshot.',
      'No target library namespace, snapshot, revision, root digest or complete inventory is supplied; resolution and absence remain unknown.',
      'Only observed DEVICE META Symbol/Footprint fields are adapted; inheritance, external resources and 3D models remain unsupported.',
      'This offline projection performs no host calls, library writes, EDA edits, save, reopen or electrical/physical verification.']};
}
