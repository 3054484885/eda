/** Recompute recorded import evidence; never accept a serialized verification result. */
import {verifyLibraryImportEvidence} from './library-import-evidence.js';
import {sourceInstanceIdentity} from './source-instance-identity.js';
import type {SourceBinding} from './source-context.js';

export type PackageWitnessInput={request:unknown;observation:unknown};
export function resolvePackageWitnesses(binding:SourceBinding,pageUuid:string,componentIds:string[],inputs:PackageWitnessInput[]){
 if(!Array.isArray(inputs)||inputs.length>32)throw Error('At most 32 explicit import package witnesses supported');
 const witnesses=new Map<string,ReturnType<typeof verifyLibraryImportEvidence>>();
 for(const input of inputs){
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length!==2||
     !Object.hasOwn(input,'request')||!Object.hasOwn(input,'observation'))throw Error('Original request and observation required');
  const evidence=verifyLibraryImportEvidence(input.request,input.observation);
  const document=binding.observation.documents.find(d=>d.uuid===pageUuid);
  if(evidence.page_uuid!==pageUuid||!document||!componentIds.includes(evidence.primitive_id)||witnesses.has(evidence.primitive_id))
   throw Error('Package witness page or selected instance mismatch');
  // An archive observation binds the exported EPRU bytes, not an EPRJ3 page
  // with matching instance attributes. Cross-container library equivalence
  // requires its own proof; do not infer it from identifiers or pin numbers.
  if(!/\.epru$/i.test(binding.path))throw Error('Package witness requires exact exported EPRU; cross-container library binding is unsupported');
  if(binding.observation.source.sha256!==evidence.target_source_sha256)
   throw Error('Package witness exported EPRU bytes differ from bound source');
  const local=sourceInstanceIdentity(document,evidence.primitive_id);
  if(local.sha256!==evidence.target_instance_sha256||local.part_id!==evidence.target_component_part_id)
   throw Error('Package witness selected instance declarations differ from source project');
  witnesses.set(evidence.primitive_id,evidence);
 }
 return witnesses;
}
