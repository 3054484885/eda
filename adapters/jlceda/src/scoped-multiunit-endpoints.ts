import {parseEnetV2Document} from './enet-v2.js';
import {deriveScopedMultiunitSource} from './scoped-multiunit-source.js';
import type {observeProjectReadOnly} from './source-project.js';
import type {SourceAtom, SourceDocument} from './source-snapshot.js';

type ProjectDocumentBinding = ReturnType<typeof observeProjectReadOnly>['bindings'][number];
type Json = Record<string, unknown>;
const object = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const id = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && !/[\x00-\x1f\x7f]/.test(v);
const uuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{16,64}$/.test(v);
const active = (d: SourceDocument, type: string) => d.atoms.filter(a => !a.deleted && a.type === type);
const add = <T>(map: Map<string, T[]>, key: string, row: T) => {
  const values = map.get(key);
  if (values) values.push(row);
  else map.set(key, [row]);
};

/** Project evidence already linked externally to a scoped host capture. This function cannot authenticate that link. */
export function projectScopedMultiunitEndpoints(binding: ProjectDocumentBinding, rawEnet: Buffer,
  expectedProjectUuid: string, selectedPrimitiveIds?: readonly string[]) {
  return projectWithExportGraph(binding,rawEnet,expectedProjectUuid,selectedPrimitiveIds).projection;
}

/** Keep reverse-only components and empty-net pins from the same parse for coverage consumers. */
export function projectWithExportGraph(binding: ProjectDocumentBinding, rawEnet: Buffer,
  expectedProjectUuid: string, selectedPrimitiveIds?: readonly string[]) {
  const context=prepareExport(rawEnet,expectedProjectUuid);
  return {graph:context.graph,projection:projectPage(binding,context,selectedPrimitiveIds)};
}

/** Reuse one validated export and its indexes within this call only. */
export function projectPagesWithExportGraph(bindings: readonly ProjectDocumentBinding[],rawEnet:Buffer,
  expectedProjectUuid:string,selection?:{page:string;ids:readonly string[]}) {
  const context=prepareExport(rawEnet,expectedProjectUuid);
  return {graph:context.graph,sha256:context.sha256,projections:bindings.map(binding=>
    projectPage(binding,context,selection?.page===binding.uuid?selection.ids:undefined))};
}

function prepareExport(rawEnet:Buffer,expectedProjectUuid:string) {
  if (!uuid(expectedProjectUuid) || !Buffer.isBuffer(rawEnet)) throw new Error('Expected host project identity and ENET bytes required');
  const text = new TextDecoder('utf-8', {fatal:true,ignoreBOM:true}).decode(rawEnet);
  if (text.startsWith('\uFEFF')) throw new Error('Raw host ENET must have no BOM');
  const {report:enet,document} = parseEnetV2Document(text);
  if (!enet.graph) throw new Error(`Invalid host ENET: ${enet.error}`);
  if (document?.projectId !== expectedProjectUuid) throw new Error('Host ENET project identity mismatch');
  const graph = enet.graph;
  const exportById = new Map(graph.components.map(c => [c.id,c]));
  const exportDesignators = new Map<string, string[]>();
  for (const c of graph.components) if (id(c.props.Designator)) add(exportDesignators,c.props.Designator,c.id);
  return {graph,exportById,exportDesignators,expectedProjectUuid,sha256:enet.source_sha256,bytes:rawEnet.length,profile:enet.profile_id} as const;
}

function projectPage(binding:ProjectDocumentBinding,context:ReturnType<typeof prepareExport>,selectedPrimitiveIds?:readonly string[]) {
  const {graph,exportById,exportDesignators,expectedProjectUuid,sha256,bytes,profile}=context;
  const witnesses = deriveScopedMultiunitSource(binding);
  const witnessByUid = new Map(witnesses.map(w => [w.unique_id,w]));
  const docs = new Map(binding.observation.documents.map(d => [d.uuid,d]));
  const page = docs.get(binding.uuid)!;
  const locator = (doc: SourceDocument, atom: SourceAtom, field?: string) => ({path:binding.path,
    sha256:binding.observation.source.sha256, document_uuid:doc.uuid, document_type:doc.doc_type,
    atom_id:atom.id,line:atom.line,...(field === undefined ? {} : {field})});
  const componentAtoms = active(page,'COMPONENT');
  const primary = new Set(componentAtoms.map(a => a.id));
  const selected = new Set(selectedPrimitiveIds ?? primary);
  if (selectedPrimitiveIds !== undefined && (!Array.isArray(selectedPrimitiveIds) || !selected.size ||
    selected.size !== selectedPrimitiveIds.length || [...selected].some(x => !primary.has(x))))
    throw new Error('Selection must contain distinct selected-page primitive IDs');
  for (const w of witnesses) {
    const count = w.units.filter(u => selected.has(u.primitive_id)).length;
    if (count !== 0 && count !== w.units.length) throw new Error('Partial multiunit selection');
  }
  const attributeIndex = new Map<SourceDocument,Map<string,SourceAtom[]>>();
  const attrs = (doc: SourceDocument, parent: string) => {
    let index = attributeIndex.get(doc);
    if (!index) {
      index = new Map();
      for (const atom of active(doc,'ATTR')) if (typeof atom.data?.parentId === 'string') add(index,atom.data.parentId,atom);
      attributeIndex.set(doc,index);
    }
    return index.get(parent) ?? [];
  };
  const claim = (doc: SourceDocument, owner: SourceAtom, key: string, inline = false) => {
    const rows = attrs(doc,owner.id).filter(a => a.data?.key === key);
    const claims = rows.map(a => ({value:a.data?.value ?? null,source:locator(doc,a,'/value')}));
    const embedded = owner.data?.attrs;
    const hasEmbedded = inline && object(embedded) && Object.hasOwn(embedded,key);
    if (hasEmbedded) claims.push({value:embedded[key] ?? null,source:locator(doc,owner,`/attrs/${key}`)});
    const conflict = rows.length > 1 || (rows.length === 1 && hasEmbedded && claims[0]!.value !== claims[1]!.value);
    const value = !conflict && claims.length && typeof claims[0]!.value === 'string' ? claims[0]!.value as string : null;
    return {state:conflict?'ambiguous':!claims.length?'missing':value===null?'invalid':value===''?'empty-reported':'explicit',value,claims};
  };
  const identities = componentAtoms.map(a => {
    const unique_id = claim(page,a,'Unique ID',true), designator = claim(page,a,'Designator',true);
    const device = claim(page,a,'Device',true), symbol = claim(page,a,'Symbol',true), footprint = claim(page,a,'Footprint',true);
    const deviceDoc = device.state==='explicit' && id(device.value) ? docs.get(device.value) : undefined;
    const metas = deviceDoc?.doc_type==='DEVICE' ? active(deviceDoc,'META') : [];
    const meta = metas.length===1 && metas[0]!.id==='META' ? metas[0]! : undefined;
    const metaValue = meta?.data?.attributes;
    const metadata = (key: string) => meta && deviceDoc && object(metaValue) && Object.hasOwn(metaValue,key)
      ? {value:metaValue[key] ?? null,source:locator(deviceDoc,meta,`/attributes/${key}`)} : null;
    const device_symbol = metadata('Symbol'), device_footprint = metadata('Footprint');
    const symbolIdentity = symbol.state==='explicit' ? symbol.value : symbol.state==='missing' && uuid(device_symbol?.value) ? device_symbol.value : null;
    const symbolConflict = symbol.state==='ambiguous' || (symbol.state==='explicit' && uuid(device_symbol?.value) && symbol.value!==device_symbol.value);
    return {primitive_id:a.id,source:locator(page,a),part_id:a.data?.partId ?? null,
      selected:selected.has(a.id),unique_id,designator,device,symbol,footprint,device_symbol,device_footprint,
      symbolIdentity,symbolConflict};
  });
  const identityGroups = new Map<string,typeof identities>();
  const designatorOwners = new Map<string,Set<string>>();
  for (const c of identities) if (c.unique_id.state==='explicit' && id(c.unique_id.value)) {
    add(identityGroups,c.unique_id.value,c);
    if (id(c.designator.value)) {
      const set = designatorOwners.get(c.designator.value) ?? new Set<string>();
      set.add(c.unique_id.value); designatorOwners.set(c.designator.value,set);
    }
  }
  const samePin = (uid:string,number:string) => JSON.stringify([uid,number]);
  const components = identities.map(c => {
    const uid = c.unique_id.value;
    const group = id(uid) ? identityGroups.get(uid) : undefined;
    const witness = id(uid) ? witnessByUid.get(uid) : undefined;
    const entry = id(uid) ? exportById.get(uid) : undefined;
    const identity_issues: string[] = [];
    if (c.unique_id.state!=='explicit' || !id(uid)) identity_issues.push('unknown-source-unique-id');
    if (c.designator.state!=='explicit' || !id(c.designator.value)) identity_issues.push('unknown-source-designator');
    else if (designatorOwners.get(c.designator.value)?.size!==1 || exportDesignators.get(c.designator.value)?.length!==1)
      identity_issues.push('ambiguous-or-missing-designator-owner');
    if (c.device.state!=='explicit' || !uuid(c.device.value)) identity_issues.push('unknown-source-device');
    if (!uuid(c.symbolIdentity) || c.symbolConflict) identity_issues.push('unknown-or-conflicting-source-symbol');
    if (!group || (group.length!==1 && (group.length!==witness?.units.length || !witness.units.some(u=>u.primitive_id===c.primitive_id))))
      identity_issues.push('unproven-source-unit-ownership');
    if (!entry) identity_issues.push('no-enet-component-for-source-key');
    else {
      if (entry.props['Unique ID']!==uid) identity_issues.push('enet-unique-id-mismatch');
      if (entry.props.Designator!==c.designator.value) identity_issues.push('enet-designator-mismatch');
      if (entry.props.Device!==c.device.value) identity_issues.push('enet-device-mismatch');
      if (entry.props.Symbol!==c.symbolIdentity) identity_issues.push('enet-symbol-mismatch');
    }
    const identity_state = !id(uid) ? 'unidentified-source-primitive' : !entry ? 'source-only' :
      identity_issues.length ? 'identity-conflict-or-unknown' : 'matched-identity';
    const footprint_state = c.footprint.state==='ambiguous' || (c.footprint.state==='explicit' &&
      ((uuid(c.device_footprint?.value) && c.device_footprint.value!==c.footprint.value) ||
       (entry && id(entry.props.Footprint) && entry.props.Footprint!==c.footprint.value))) ? 'conflict' :
      c.footprint.state==='explicit' && uuid(c.footprint.value) && entry?.props.Footprint===c.footprint.value
        ? 'matching-declaration-only' : 'unknown';
    const symbolDoc = uuid(c.symbolIdentity) ? docs.get(c.symbolIdentity) : undefined;
    const parts = symbolDoc?.doc_type==='SYMBOL' ? active(symbolDoc,'PART') : [];
    const part = parts.filter(p => p.id===c.part_id);
    const allPins = symbolDoc?.doc_type==='SYMBOL' ? active(symbolDoc,'PIN') : [];
    const wellScoped = !!symbolDoc && part.length===1 && new Set(parts.map(p=>p.id)).size===parts.length &&
      new Set(allPins.map(p=>p.id)).size===allPins.length && allPins.every(p=>parts.some(d=>d.id===p.data?.partId) &&
        attrs(symbolDoc,p.id).filter(a=>a.data?.key==='Pin Number'||a.data?.key==='Pin Name'||a.data?.key==='Pin Type')
          .every(a=>!Object.hasOwn(a.data??{},'partId') || a.data?.partId===p.data?.partId));
    const pinRows = symbolDoc ? allPins.filter(p=>p.data?.partId===c.part_id).map(p=>({source:locator(symbolDoc,p),
      number:claim(symbolDoc,p,'Pin Number'),name:claim(symbolDoc,p,'Pin Name'),pin_type:claim(symbolDoc,p,'Pin Type')})) : [];
    const numbers = new Set(pinRows.map(p=>p.number.value));
    const expectedNumbers = witness ? new Set(witness.units.flatMap(u=>u.pins.map(p=>p.number))) : numbers;
    const completePartSet = witness!==undefined || parts.length===1;
    const exactNumbers = !!entry && wellScoped && completePartSet && pinRows.length>0 && numbers.size===pinRows.length &&
      pinRows.every(p=>id(p.number.value)) && expectedNumbers.size===entry.pins.length && entry.pins.every(p=>expectedNumbers.has(p.number));
    const exportPins = new Map(entry?.pins.map(p=>[p.number,p]));
    const pins = pinRows.map(p => {
      const exp = id(p.number.value) ? exportPins.get(p.number.value) : undefined;
      const state = identity_state!=='matched-identity' ? 'unmapped-identity' : !exactNumbers || !exp ? 'unmapped-pin-set' :
        p.name.value===null ? 'source-pin-name-unknown' : p.name.value!==exp.name ? 'pin-name-conflict' : 'matched-pin';
      const enet_pin = exp ? {sha256,pointer:exp.source_pointer,number:exp.number,name:exp.name,net:exp.net} : null;
      return {...p,state,enet_pin,network_state:state!=='matched-pin' || !exp?'unknown':exp.net!==''?'reported-network':
        p.pin_type.value==='NC'?'source-nc-claim-and-unconnected-export':'unconnected-reported',intentional_nc:'not-verified'};
    });
    return {...c,identity_state,identity_issues,footprint_state,source_part:part.length===1&&symbolDoc?locator(symbolDoc,part[0]!):null,
      enet_component:entry?{sha256,pointer:entry.source_pointer,identity:entry.props}:null,
      pins,pin_coverage: exactNumbers && pins.every(p=>p.state==='matched-pin') ? 'exact' : 'unknown-or-conflicting'};
  });
  const selectedComponents = components.filter(c=>c.selected);
  const selectedLogical = new Set(selectedComponents.flatMap(c=>c.identity_state==='matched-identity' ? [c.unique_id.value!] : []));
  const unknownMembership = selectedComponents.some(c=>c.identity_state!=='matched-identity' || c.pin_coverage!=='exact');
  const joined = new Map<string,{component_source:typeof components[number]['source'];pin_source:typeof components[number]['pins'][number]['source'];selected:boolean}>();
  for (const c of components) if (c.identity_state==='matched-identity') for (const p of c.pins)
    if (p.state==='matched-pin' && p.enet_pin) joined.set(samePin(c.unique_id.value!,p.enet_pin.number),
      {component_source:c.source,pin_source:p.source,selected:c.selected});
  const nets = graph.nets.filter(n=>n.pins.some(p=>selectedLogical.has(p.component_id))).map(n=>{
    const endpoints = n.pins.map(p=>{
      const mapping=joined.get(samePin(p.component_id,p.pin_id))??null;
      return {...p,sha256,source_mapping:mapping,
        membership:selectedLogical.has(p.component_id) ? mapping?.selected ? 'selected' : 'unknown-selected-pin' :
          mapping?.selected===false ? 'external-mapped-page-pin' : 'outside-selected-ids-export-only'};
    });
    const unresolved = endpoints.some(p=>p.membership==='unknown-selected-pin') || unknownMembership;
    const state = unresolved ? 'unknown-membership' : endpoints.length===1 ? 'single-endpoint' :
      endpoints.some(p=>p.membership!=='selected') ? 'external-endpoints' : 'internal-interconnect';
    return {raw_name:n.name,state,endpoints,scope:'one-emitted-enet-export'};
  });
  const projection = {schema_version:1,kind:'jlceda-scoped-source-endpoint-projection',
    scope:selectedPrimitiveIds===undefined?'page-census':'explicit-selection',
    source:{page_uuid:binding.uuid,board_uuid:binding.board,schematic_uuid:binding.parent,path:binding.path,sha256:binding.observation.source.sha256},
    export_source:{project_uuid:expectedProjectUuid,sha256,bytes,scope:'project-export',design_wide_coverage:'unverified',profile},
    coverage:{page_primitive_count:components.length,selected_primitive_count:selectedComponents.length,
      matched_selected_logical_count:selectedLogical.size,project_export_component_count:graph.components.length,
      selected_unresolved_primitive_count:selectedComponents.filter(c=>c.identity_state!=='matched-identity'||c.pin_coverage!=='exact').length},
    components,nets,engineering_verified:false,source_host_authentication:'external-precondition'} as const;
  return projection;
}
