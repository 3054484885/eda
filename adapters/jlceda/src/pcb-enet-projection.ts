/** PCB-side evidence only: an ENET endpoint can correspond to multiple physical pad templates. */
import { sourceBoardIds, type ScopedBoundProject } from './source-context.js';
import { observeCorrespondence } from './source-correspondence.js';
import { ENET_V2_MAX_BYTES, normalizeEnetV2, type EnetV2Pin } from './enet-v2.js';

type Component = ReturnType<typeof observeCorrespondence>['components'][number];
const keys = {unique_id:'Unique ID',designator:'Designator',device:'Device',footprint:'Footprint'} as const;
const text = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const union = (a:Iterable<string>, b:Iterable<string>) => [...new Set([...a,...b])].sort();
function group<T>(entries:Iterable<T>, key:(entry:T)=>string) {
  const groups = new Map<string,T[]>();
  for (const entry of entries) {
    const id = key(entry), rows = groups.get(id);
    if (rows) rows.push(entry); else groups.set(id,[entry]);
  }
  return groups;
}

export interface PcbEnetScope {
  board_uuid:string;
  pcb_document_uuid:string;
  /** Independent expected host project ID; not derived from the ENET being checked. */
  project_uuid:string;
}

export function observePcbEnetProjection(project:ScopedBoundProject, bytes:Buffer, scope:PcbEnetScope) {
  const {board_uuid,pcb_document_uuid,project_uuid} = scope;
  const boards = sourceBoardIds(project,'scoped-readonly');
  if (!text(board_uuid) || !boards.includes(board_uuid) || !text(pcb_document_uuid) || !text(project_uuid)) {
    throw Error('Explicit known PCB board, document and expected project are required');
  }
  const bindings = project.bindings.filter(b=>b.doc_type==='PCB' && b.uuid===pcb_document_uuid);
  if (bindings.length!==1 || bindings[0]!.board!==board_uuid) throw Error('PCB document does not belong to the selected board');
  if (project.revision_witness.project_uuid!==null && project.revision_witness.project_uuid!==project_uuid) {
    throw Error('Expected project does not match the source project observation');
  }
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length>ENET_V2_MAX_BYTES) throw Error('PCB ENET source must be 1..4 MiB');
  // Preserve a BOM in the hash, while rejecting invalid byte sequences.
  const sourceText = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
  const enet = normalizeEnetV2(sourceText);
  if (enet.state!=='normalized' || !enet.graph) throw Error('PCB ENET export rejected: '+enet.state+'/'+enet.error);
  if (JSON.parse(sourceText.replace(/^\uFEFF/,'')).projectId!==project_uuid) throw Error('PCB ENET project does not match the expected project');
  const ref = (pointer:string) => ({sha256:enet.source_sha256,pointer});
  const source = observeCorrespondence(project,'scoped-readonly',{pcbEnetFootprintDocumentUuid:pcb_document_uuid}).components.filter(c=>
    c.board===board_uuid && c.source.document_type==='PCB' && c.source.document_uuid===pcb_document_uuid);
  const explicit = (c:Component) => c.identifiers.unique_id.state==='explicit' && text(c.identifiers.unique_id.value);
  const sourceById = group(source.filter(explicit),c=>c.identifiers.unique_id.value!);
  const exported = new Map(enet.graph.components.map(c=>[c.id,c]));
  const exportPin = (pin:EnetV2Pin) => ({...pin,source:ref(pin.source_pointer)});
  const retainCandidate = (c:Component) => ({source:c.source,identifiers:c.identifiers,pads:c.pads,
    ...(c.footprint.pcb_enet_resolution?{footprint_resolution:c.footprint.pcb_enet_resolution}:{}),
    pad_net_declarations:c.pad_net_declarations});
  const components = union(sourceById.keys(),exported.keys()).map(id=>{
    const instances = sourceById.get(id)??[], exp = exported.get(id);
    const comparisons = Object.entries(keys).map(([key,property])=>{
      const claims = instances.map(c=>key==='footprint'&&c.footprint.pcb_enet_resolution?.state==='observed' ?
        c.footprint.reference : c.identifiers[key as keyof typeof keys]);
      const value = exp?.props[property];
      const state = claims.length!==1 || claims[0]!.state!=='explicit' || !text(value) ? 'unknown' :
        claims[0]!.value===value ? 'equal' : 'conflict';
      return {property,source_claims:claims,export_value:value??null,state};
    });
    const state = instances.length>1 ? 'ambiguous-source-id' : !instances.length ? 'export-only' : !exp ? 'source-only' :
      comparisons.some(row=>row.state==='conflict') ? 'identity-conflict' :
      comparisons.some(row=>row.state==='unknown') ? 'identity-incomplete' : 'identity-matched';
    // Keep evidence for every candidate; group physical pads only after component identity agrees.
    const candidates = instances.map(retainCandidate);
    const matched = state==='identity-matched' ? instances[0]! : undefined;
    const pads = matched?.pads.pads??[];
    const declarations = group(matched?.pad_net_declarations??[],d=>d.local_pad_id);
    const byNumber = group(pads.filter(p=>p.number.state==='explicit'&&text(p.number.value)),p=>p.number.value!);
    const pins = group(exp?.pins??[],p=>p.number);
    const unnumbered = pads.filter(p=>p.number.state!=='explicit'||!text(p.number.value));
    const padIds = new Set(pads.map(p=>p.atom.id));
    const orphanDeclarations = [...declarations.entries()].filter(([localId])=>!padIds.has(localId)).flatMap(([,rows])=>rows);
    const inheritedOrphans = matched?.footprint.pcb_enet_resolution?.state==='observed' ?
      new Set(orphanDeclarations.map(row=>row.pad_number)) : new Set<string>();
    const endpoints = union(byNumber.keys(),pins.keys()).map(number=>{
      const physical = (byNumber.get(number)??[]).map(p=>{
        const rows = declarations.get(p.atom.id)??[];
        const state = !rows.length ? 'missing-declaration' : rows.length!==1 || rows[0]!.state!=='exact-template-reference' ?
          'conflicting-declarations' : 'exact-declaration';
        return {local_pad_id:p.atom.id,source:p.source,number:p.number,state,declarations:rows};
      });
      const exports = pins.get(number)??[];
      const single = exports.length===1 ? exports[0] : undefined;
      const endpointState = state!=='identity-matched' ? 'identity-unresolved' : exports.length>1 ? 'ambiguous-export-number' :
        !physical.length ? (matched?.pads.state!=='observed'||unnumbered.length>0 ? 'source-pad-coverage-unknown' : 'export-only') : !single ? 'source-only' :
        (inheritedOrphans.has(number) || physical.some(p=>p.state==='conflicting-declarations' ||
          (p.state==='exact-declaration' && p.declarations[0]!.net_name!==single.net))) ? 'net-conflict' :
        physical.some(p=>p.state==='missing-declaration') ? 'missing-declaration' :
        unnumbered.length>0 ? 'source-pad-coverage-unknown' :
        physical.length===1 ? 'exact-single-pad' : 'exact-multiple-pads';
      return {number,state:endpointState,physical_pads:physical,export_endpoints:exports.map(exportPin),
        agreed_declared_net:endpointState==='exact-single-pad'||endpointState==='exact-multiple-pads' ? single!.net : null};
    });
    return {unique_id:id,state,comparisons,source_candidates:candidates,
      export_component:exp ? {source:ref(exp.source_pointer),props:exp.props} : null,
      footprint_state:matched?.pads.state??null,unnumbered_source_pads:unnumbered,orphan_declarations:orphanDeclarations,endpoints};
  });
  const unresolvedSource = source.filter(c=>!explicit(c)).map(retainCandidate);
  const endpoints = components.flatMap(c=>c.endpoints), exact = endpoints.filter(p=>p.state==='exact-single-pad'||p.state==='exact-multiple-pads');
  return {schema_version:1,kind:'jlceda-pcb-enet-projection' as const,scope:{board_uuid,pcb_document_uuid,project_uuid},
    source:{manifest_path:project.manifest_path,inventory_sha256:project.revision_witness.inventory.sha256,
      pcb_path:bindings[0]!.path,pcb_sha256:bindings[0]!.observation.source.sha256,excluded_design_files:project.excluded_design_files},
    export:{profile:enet.profile_id,sha256:enet.source_sha256,bytes:bytes.length},components,unresolved_source_components:unresolvedSource,
    summary:{source_component_count:source.length,export_component_count:exported.size,
      matched_component_count:components.filter(c=>c.state==='identity-matched').length,export_endpoint_count:enet.graph.summary.pin_count,
      exact_single_count:exact.filter(p=>p.state==='exact-single-pad').length,exact_multiple_count:exact.filter(p=>p.state==='exact-multiple-pads').length,
      exact_physical_pad_count:exact.reduce((total,p)=>total+p.physical_pads.length,0),other_logical_row_count:endpoints.length-exact.length},
    verification:{native_pads:'not-run',copper:'not-run',drc:'not-run',intentional_nc:'unknown',same_revision:'requires-independent-evidence'},
    limits:['Compares source footprint pad templates and PAD_NET declarations with exported logical endpoints in the selected PCB document.',
      'Only an absent instance Footprint can use the exact same-file DEVICE META Footprint and template; no ENET value supplies a source reference.',
      'No schematic, copper continuity, DRC, host-save or same-revision conclusion is inferred. Empty strings mean observed unconnected, never intentional NC.']};
}
