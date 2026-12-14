/** Replay retained scoped host evidence, then project source pins and full-export endpoints. */
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {loadScopedEndpointInputs} from './scoped-endpoint-inputs.js';
import {verifyScopedMultiunitHistoricalPageCapture} from './historical-page-capture.js';
import {verifyScopedMultiunitRunEvidence} from './scoped-multiunit-run-evidence.js';
import {projectScopedMultiunitEndpoints} from './scoped-multiunit-endpoints.js';
import {observeProjectReadOnly} from './source-project.js';
import {parseEnvelope} from './probe.js';

async function main(){
  const [manifest,run,board_uuid,page_uuid,inventory_sha256,capture_sha256,project_uuid,session_id,selectedJson,...extra]=process.argv.slice(2);
  if(!manifest||!run||!board_uuid||!page_uuid||!inventory_sha256||!capture_sha256||!project_uuid||!session_id||extra.length)
    throw Error('Expected: <original EPRJ3> <isolated run directory> <board UUID> <page UUID> <original inventory SHA-256> <editor capture SHA-256> <project UUID> <session ID> [JSON array of primitive IDs]');
  let selection:string[]|undefined;
  if(selectedJson!==undefined){
    if(selectedJson.length>32*1024) throw Error('Selection outside input budget');
    const parsed=parseEnvelope('{"ok":true,"value":'+selectedJson+'}');
    if(!Array.isArray(parsed)||parsed.length<1||parsed.length>512||parsed.some(v=>typeof v!=='string'||!v.length||v.length>128||/[\x00-\x1f\x7f]/.test(v)))
      throw Error('Explicit primitive ID selection must be a nonempty bounded string list');
    selection=parsed;
  }
  const input=await loadScopedEndpointInputs({manifest,run,board_uuid,page_uuid,inventory_sha256,capture_sha256});
  const editor=input.receipt('editor');
  const history=verifyScopedMultiunitHistoricalPageCapture(editor.handshake,{project_uuid,page_uuid,session_id},input.preflight.selected,input.source_identity);
  const verified=verifyScopedMultiunitRunEvidence({launch:input.receipt('launch'),lifecycle:input.receipt('lifecycle'),
    pre_launch:input.receipt('before'),external_comparison:input.receipt('after'),probe:input.receipt('probe'),editor,
    supervisor:input.receipt('supervisor')},{project_uuid,session_id,board_uuid,page_uuid,inventory_sha256,
    inventory:input.preflight.inventory,project_root:input.project_root},history);
  const project=observeProjectReadOnly(input.manifest_name,input.files);
  const bindings=project.bindings.filter(b=>b.uuid===page_uuid&&b.doc_type==='SCH_PAGE');
  const binding=bindings[0];
  if(bindings.length!==1||!binding||binding.path!==input.preflight.selected.path||binding.board!==board_uuid||
    binding.parent!==input.preflight.selected.schematic_uuid||binding.observation.source.sha256!==input.preflight.selected.sha256)
    throw Error('Endpoint source page binding differs from run preflight');
  const projection=projectScopedMultiunitEndpoints(binding,verified.enet_bytes,project_uuid,selection);
  if(projection.export_source.sha256!==history.enet_sha256||projection.export_source.bytes!==history.enet_bytes)
    throw Error('Endpoint projection ENET digest differs from replay');
  await input.recheck();
  const name=selection===undefined?'scoped-endpoint-census.json':'scoped-endpoint-selection.json';
  const output=join(input.run,name);
  const net_counts:Record<string,number>=Object.create(null);
  for(const net of projection.nets) net_counts[net.state]=(net_counts[net.state]??0)+1;
  const summary={status:'scoped-endpoint-observation-only',scope:projection.scope,coverage:projection.coverage,
    net_counts,enet_sha256:history.enet_sha256,design_wide_coverage:'unverified',engineering_verified:false,output};
  await writeFile(output,JSON.stringify({schema_version:1,kind:'scoped-endpoint-observation-v1',
    provenance:verified.provenance,receipt_digests:input.receipt_digests,projection},null,2)+'\n',{flag:'wx',encoding:'utf8'});
  console.log(JSON.stringify(summary,null,2));
}
main().catch(error=>{console.error(error instanceof Error?error.message:'Scoped endpoint observation failed');process.exitCode=1;});
