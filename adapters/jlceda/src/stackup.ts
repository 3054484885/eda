import { createHash } from 'node:crypto';
import { checkRequest, observeProjectTree, stableJson, validateTree, type TreeRequest } from './project-tree.js';
import { hashFile, parseEnvelope, runProcess, type Runner, type RawResult } from './probe.js';

declare const eda: {
  dmt_Project: { getCurrentProjectInfo(): Promise<unknown>; getReadyState(uuid: string): Promise<unknown> };
  dmt_Pcb: { getCurrentPcbInfo(): Promise<unknown> };
  dmt_EditorControl: { getDocumentReadyState(uuid: string): Promise<unknown> };
  pcb_Layer: { getAllLayers(): Promise<unknown>; getStackup(): Promise<unknown> };
};
export interface StackRequest extends TreeRequest { pcb_uuid: string; }
export function checkStackRequest(request: StackRequest): void {
  checkRequest(request);
  if (typeof request.pcb_uuid !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(request.pcb_uuid)) throw new Error('Explicit PCB identity required');
}

/** Fixed, read-only, current-focused PCB only. Does not open or activate documents. */
export async function readStackupHost(request: { project_uuid: string; pcb_uuid: string }) {
  if (!request || ![request.project_uuid, request.pcb_uuid].every(x => typeof x === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(x))) throw new Error('Invalid identity');
  if (typeof eda.dmt_Project?.getCurrentProjectInfo !== 'function' || typeof eda.dmt_Project?.getReadyState !== 'function' ||
      typeof eda.dmt_Pcb?.getCurrentPcbInfo !== 'function' || typeof eda.dmt_EditorControl?.getDocumentReadyState !== 'function' ||
      typeof eda.pcb_Layer?.getAllLayers !== 'function' || typeof eda.pcb_Layer?.getStackup !== 'function') throw new Error('Required stackup read API unavailable');
  const capture = (v: unknown): unknown => { if (v === undefined) throw new Error('Undefined read'); return JSON.parse(JSON.stringify(v)) as unknown; };
  const canonical = (v: unknown): string => {
    if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
    if (v !== null && typeof v === 'object') return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonical((v as Record<string,unknown>)[k])).join(',') + '}';
    return JSON.stringify(v);
  };
  const sample = async () => {
    const project = capture(await eda.dmt_Project.getCurrentProjectInfo());
    if (!project || typeof project !== 'object' || (project as { uuid?: unknown }).uuid !== request.project_uuid) throw new Error('Wrong project');
    const project_ready = capture(await eda.dmt_Project.getReadyState(request.project_uuid));
    if (project_ready !== 'ready') throw new Error('Project not ready');
    const pcb = capture(await eda.dmt_Pcb.getCurrentPcbInfo());
    if (!pcb || typeof pcb !== 'object' || (pcb as {uuid?: unknown}).uuid !== request.pcb_uuid ||
        (pcb as {parentProjectUuid?: unknown}).parentProjectUuid !== request.project_uuid) throw new Error('Wrong focused PCB');
    const document_ready = capture(await eda.dmt_EditorControl.getDocumentReadyState(request.pcb_uuid));
    if (document_ready !== 'ready') throw new Error('PCB not ready');
    const layers = capture(await eda.pcb_Layer.getAllLayers());
    const stackup = capture(await eda.pcb_Layer.getStackup());
    const pcb_end = capture(await eda.dmt_Pcb.getCurrentPcbInfo());
    const project_end = capture(await eda.dmt_Project.getCurrentProjectInfo());
    const ready_end = capture(await eda.dmt_EditorControl.getDocumentReadyState(request.pcb_uuid));
    const project_ready_end = capture(await eda.dmt_Project.getReadyState(request.project_uuid));
    if (canonical(pcb_end) !== canonical(pcb) || canonical(project_end) !== canonical(project) || ready_end !== 'ready' || project_ready_end !== 'ready') throw new Error('Focus/project changed during sample');
    return { project, project_ready, pcb, document_ready, layers, stackup };
  };
  const before = await sample();
  const after = await sample();
  return { schema_version: 1, project_uuid: request.project_uuid, pcb_uuid: request.pcb_uuid, before, after };
}
export const STACKUP_SOURCE = `return await (${readStackupHost.toString()})(__CLI__.args);`;
export const STACKUP_DOCS = [
  ['DMT_Pcb', 'getCurrentPcbInfo'], ['DMT_EditorControl', 'getDocumentReadyState'],
  ['PCB_Layer', 'getAllLayers'], ['PCB_Layer', 'getStackup'],
].map(([name, method]) => ['doc', 'api', '--class-name', name!, '--method-name', method!]);
export const STACKUP_RETURNS = ['IDMT_PcbItem', 'EDMT_ProjectReadyState', 'Array<IPCB_LayerItem>', 'IPCB_Stackup'];
const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const integer = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const nonnegative = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

export function validateStackup(value: unknown, request: StackRequest) {
  if (!object(value) || value.schema_version !== 1 || value.project_uuid !== request.project_uuid || value.pcb_uuid !== request.pcb_uuid ||
      !object(value.before) || !object(value.after) || stableJson(value.before) !== stableJson(value.after)) throw new Error('Invalid or changed stackup observation');
  if (Object.keys(value).sort().join(',') !== ['schema_version','project_uuid','pcb_uuid','before','after'].sort().join(',')) throw new Error('Unknown payload fields');
  const sample = value.before;
  if (Object.keys(sample).sort().join(',') !== ['project','project_ready','pcb','document_ready','layers','stackup'].sort().join(',')) throw new Error('Unknown sample fields');
  if (sample.project_ready !== 'ready' || sample.document_ready !== 'ready' || !object(sample.project) || !object(sample.pcb) ||
      sample.project.uuid !== request.project_uuid || sample.pcb.uuid !== request.pcb_uuid || sample.pcb.parentProjectUuid !== request.project_uuid ||
      !['PCB', 'CBB PCB'].includes(String(sample.pcb.itemType)) || typeof sample.pcb.itemType !== 'string' || typeof sample.pcb.name !== 'string') throw new Error('Wrong stackup sample identity/readiness');
  validateTree({schema_version: 1, project_uuid: request.project_uuid, ready_before: 'ready', ready_after: 'ready', before: sample.project, after: sample.project}, request.project_uuid);
  const candidates = (sample.project.data as unknown[]).flatMap(n => object(n) && n.itemType === 'Board' ? [n.pcb] : [n]);
  const treePcb = candidates.find(n => object(n) && n.uuid === request.pcb_uuid && (n.itemType === 'PCB' || n.itemType === 'CBB PCB'));
  if (!object(treePcb)) throw new Error('PCB absent from sampled project');
  const pcb = sample.pcb;
  if (!['itemType','uuid','name','parentProjectUuid'].every(k => treePcb[k] === pcb[k]) ||
      ('parentBoardName' in treePcb && 'parentBoardName' in pcb && treePcb.parentBoardName !== pcb.parentBoardName)) throw new Error('PCB identity conflicts with project tree');
  if (!Array.isArray(sample.layers) || !object(sample.stackup) || !Array.isArray(sample.stackup.layers) ||
      !nonnegative(sample.stackup.totalThickness) || typeof sample.stackup.unit !== 'string' || !sample.stackup.unit.trim()) throw new Error('Missing layer/stackup inventory or units');
  const layerIds = new Set<number>(), active = new Map<number, string>();
  const types = ['SIGNAL','PLANE','SILKSCREEN','SOLDER_MASK','PASTE_MASK','ASSEMBLY','OTHER','CUSTOM'];
  for (const layer of sample.layers) {
    if (!object(layer) || !integer(layer.id) || layerIds.has(layer.id) || typeof layer.name !== 'string' ||
        typeof layer.type !== 'string' || !types.includes(layer.type) || !integer(layer.layerStatus) || ![0,1,2].includes(layer.layerStatus)) throw new Error('Invalid layer inventory');
    layerIds.add(layer.id);
    // Hidden copper remains physically present; unused copper is not active.
    if (['SIGNAL','PLANE'].includes(layer.type) && layer.layerStatus !== 0) active.set(layer.id, layer.type);
  }
  const copper: number[] = [], z = new Set<number>();
  let previous = -1;
  for (const layer of sample.stackup.layers) {
    if (!object(layer) || !integer(layer.layerId) || !integer(layer.zIndex) || layer.zIndex <= previous || z.has(layer.zIndex) ||
        !['layerName','layerType','material'].every(k => typeof layer[k] === 'string') || typeof layer.kind !== 'string' ||
        !['copper','dielectric','other'].includes(layer.kind) || !['thickness','permittivity','lossTangent'].every(k => nonnegative(layer[k])) ||
        typeof layer.isKeepIsland !== 'boolean') throw new Error('Invalid stackup layer/order');
    previous = layer.zIndex; z.add(layer.zIndex);
    if (layer.kind === 'copper') {
      if (!active.has(layer.layerId) || active.get(layer.layerId) !== layer.layerType || copper.includes(layer.layerId)) throw new Error('Unknown/unused/duplicate or conflicting copper layer');
      copper.push(layer.layerId);
    } else if (active.has(layer.layerId)) throw new Error('Non-copper stack entry reuses active copper identity');
  }
  if (!copper.length || copper.length !== active.size) throw new Error('Copper inventory and physical stack disagree');
  return {project_uuid: request.project_uuid, pcb_uuid: request.pcb_uuid, active_copper_layer_ids: copper,
    copper_layer_count: copper.length, total_thickness: sample.stackup.totalThickness, unit: sample.stackup.unit,
    sampled_consistency: 'equal', coverage: 'focused-pcb-stackup-only', material_properties: 'unverified',
    electrical_verification: 'not-run', persistence_verification: 'not-run'};
}

export async function observeStackup(binary: string, request: StackRequest, timeoutMs = 15000, runner: Runner = runProcess) {
  checkStackRequest(request);
  const tree_report = await observeProjectTree(binary, {session: request.session, project_uuid: request.project_uuid, cli_version: request.cli_version}, timeoutMs, runner);
  const report = {schema_version: 1, kind: 'jlceda-stackup-observation', request: {...request}, tree_report,
    documentation: [] as {arguments: string[]; result: RawResult; value: unknown}[],
    host_template_sha256: createHash('sha256').update(STACKUP_SOURCE).digest('hex'),
    invocation: null as null | {arguments: string[]; result: RawResult; value: unknown},
    binary_sha256_after_invoke: null as string | null, summary: null as null | ReturnType<typeof validateStackup>, state: 'incomplete', error: null as string | null,
    limits: ['Only currently focused, explicitly identified PCB; no document open/activate/write.',
      'Repeated sampled equality is not an atomic snapshot or saved baseline.', 'Layer structure is not material, electrical, DRC, simulation or manufacturing verification.']};
  try {
    if (tree_report.state !== 'observed') throw new Error('Project tree preflight unavailable');
    for (const [index, args] of STACKUP_DOCS.entries()) {
      const result = await runner(binary, args, timeoutMs);
      const item = {arguments: [...args], result, value: null as unknown}; report.documentation.push(item);
      if (result.transport !== 'completed' || result.exit_code !== 0) throw new Error('Stackup API documentation unavailable');
      item.value = parseEnvelope(result.stdout);
      if (!object(item.value) || !object(item.value.returns) || item.value.returns.type !== STACKUP_RETURNS[index] || item.value.isAsync !== true) throw new Error('Unknown stackup API documentation');
    }
    if (await hashFile(binary) !== tree_report.preflight.binary.sha256_after) throw new Error('CLI changed before stackup invocation');
    const args = ['invoke','--session',request.session,'--code',STACKUP_SOURCE,'--args',JSON.stringify({project_uuid:request.project_uuid,pcb_uuid:request.pcb_uuid}),'--timeout',String(timeoutMs)];
    const result = await runner(binary, args, timeoutMs);
    report.invocation = {arguments: args, result, value: null};
    report.binary_sha256_after_invoke = await hashFile(binary);
    if (report.binary_sha256_after_invoke !== tree_report.preflight.binary.sha256_after) throw new Error('CLI changed during stackup invocation');
    if (result.transport !== 'completed' || result.exit_code !== 0) throw new Error('Stackup read incomplete; no retry');
    report.invocation.value = parseEnvelope(result.stdout);
    report.summary = validateStackup(report.invocation.value, request); report.state = 'observed';
  } catch (e) { report.error = e instanceof Error ? e.message : String(e); }
  return report;
}
