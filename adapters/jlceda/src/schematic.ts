import { createHash } from 'node:crypto';
import {validateSchematicSourcePlan} from './schematic-source.js';
import {compareExportedSchematicToPlan} from './schematic-readback.js';
import { checkRequest, observeProjectTree, stableJson, validateTree, type TreeRequest } from './project-tree.js';
import { hashFile, parseEnvelope, runProcess, type Runner, type RawResult } from './probe.js';

declare const eda: {
  dmt_Project: { getCurrentProjectInfo(): Promise<unknown>; getReadyState(uuid: string): Promise<unknown> };
  dmt_Schematic: { getCurrentSchematicPageInfo(): Promise<unknown> };
  dmt_EditorControl: { getDocumentReadyState(uuid: string): Promise<unknown> };
  sch_PrimitiveComponent: { getAll(type: string, allPages: boolean): Promise<unknown> };
  sch_Netlist: { getNetlist(type: string): Promise<unknown> };
};
export interface SchematicRequest extends TreeRequest { page_uuid: string; }
export function checkSchematicRequest(request: SchematicRequest): void {
  checkRequest(request);
  if (typeof request.page_uuid !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(request.page_uuid)) throw new Error('Explicit page identity required');
}

/** Current focused page only. Primitive instances are projected through fixed read getters. */
export async function readSchematicHost(request: { project_uuid: string; page_uuid: string }) {
  if (!request || ![request.project_uuid, request.page_uuid].every(x => typeof x === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(x))) throw new Error('Invalid identity');
  if (typeof eda.dmt_Project?.getCurrentProjectInfo !== 'function' || typeof eda.dmt_Project?.getReadyState !== 'function' ||
      typeof eda.dmt_Schematic?.getCurrentSchematicPageInfo !== 'function' || typeof eda.dmt_EditorControl?.getDocumentReadyState !== 'function' ||
      typeof eda.sch_PrimitiveComponent?.getAll !== 'function' ||
      typeof eda.sch_Netlist?.getNetlist !== 'function') throw new Error('Required schematic read API unavailable');
  const capture = (v: unknown, optional = false): unknown => {
    if (v === undefined) { if (optional) return null; throw new Error('Required read returned undefined'); }
    return JSON.parse(JSON.stringify(v, (_key, item: unknown) => {
      if (typeof item === 'number' && (!Number.isFinite(item) || (Number.isInteger(item) && !Number.isSafeInteger(item)))) throw new Error('Non-finite or unsafe numeric read');
      return item;
    })) as unknown;
  };
  const get = (target: unknown, method: string, optional = false): unknown => {
    if (!target || typeof target !== 'object' || typeof (target as Record<string,unknown>)[method] !== 'function') throw new Error('Required primitive getter unavailable: ' + method);
    return capture(((target as Record<string,unknown>)[method] as () => unknown).call(target), optional);
  };
  const canonical = (v: unknown): string => {
    if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
    if (v !== null && typeof v === 'object') return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonical((v as Record<string,unknown>)[k])).join(',') + '}';
    return JSON.stringify(v);
  };
  const readComponents = async () => {
    const primitives = await eda.sch_PrimitiveComponent.getAll('part', false);
    if (!Array.isArray(primitives)) throw new Error('Unknown component inventory');
    const components = [];
    for (const part of primitives) {
      const primitive_id = get(part, 'getState_PrimitiveId');
      if (typeof primitive_id !== 'string' || !primitive_id) throw new Error('Invalid component primitive identity');
      const component = {
        primitive_id, component_type: get(part, 'getState_ComponentType'),
        designator: get(part, 'getState_Designator', true), name: get(part, 'getState_Name', true),
        unique_id: get(part, 'getState_UniqueId', true), manufacturer_id: get(part, 'getState_ManufacturerId', true),
        sub_part: get(part, 'getState_SubPartName', true), symbol: get(part, 'getState_Symbol', true),
        footprint: get(part, 'getState_Footprint', true), pins: [] as unknown[],
      };
      if (!part || typeof part !== 'object' || typeof (part as Record<string,unknown>).getAllPins !== 'function') throw new Error('Required component pin-instance read API unavailable');
      const pins = await ((part as Record<string,unknown>).getAllPins as () => Promise<unknown>).call(part);
      if (!Array.isArray(pins)) throw new Error('Unknown pin inventory');
      for (const pin of pins) component.pins.push({ primitive_id: get(pin, 'getState_PrimitiveId'), number: get(pin, 'getState_PinNumber'),
        name: get(pin, 'getState_PinName'), no_connected: get(pin, 'getState_NoConnected', true) });
      component.pins.sort((a, b) => String((a as {primitive_id:unknown}).primitive_id).localeCompare(String((b as {primitive_id:unknown}).primitive_id)));
      components.push(component);
    }
    return components.sort((a, b) => a.primitive_id.localeCompare(b.primitive_id));
  };
  const sample = async () => {
    const project = capture(await eda.dmt_Project.getCurrentProjectInfo());
    if (!project || typeof project !== 'object' || (project as {uuid?:unknown}).uuid !== request.project_uuid) throw new Error('Wrong project');
    const project_ready = capture(await eda.dmt_Project.getReadyState(request.project_uuid));
    if (project_ready !== 'ready') throw new Error('Project not ready');
    const page = capture(await eda.dmt_Schematic.getCurrentSchematicPageInfo());
    if (!page || typeof page !== 'object' || (page as {uuid?:unknown}).uuid !== request.page_uuid) throw new Error('Wrong focused page');
    const document_ready = capture(await eda.dmt_EditorControl.getDocumentReadyState(request.page_uuid));
    if (document_ready !== 'ready') throw new Error('Page not ready');
    const components = await readComponents();
    const netlist_text = capture(await eda.sch_Netlist.getNetlist('JLCEDA'));
    if (typeof netlist_text !== 'string') throw new Error('Unknown netlist result');
    // Netlist export may reannotate the live document. Never reuse pre-export instances.
    const components_after = await readComponents();
    if (canonical(components_after) !== canonical(components)) {
      console.log('SCHEMATIC_INVENTORY_CHANGED_DURING_NETLIST', JSON.stringify({before: components, after: components_after}));
      throw new Error('Component inventory changed during netlist export; no retry');
    }
    const page_end = capture(await eda.dmt_Schematic.getCurrentSchematicPageInfo());
    const project_end = capture(await eda.dmt_Project.getCurrentProjectInfo());
    const ready_end = capture(await eda.dmt_EditorControl.getDocumentReadyState(request.page_uuid));
    const project_ready_end = capture(await eda.dmt_Project.getReadyState(request.project_uuid));
    if (canonical(page_end) !== canonical(page) || canonical(project_end) !== canonical(project) || ready_end !== 'ready' || project_ready_end !== 'ready') throw new Error('Focus/project/readiness changed during schematic sample');
    return {project, project_ready, page, document_ready, components, netlist_text};
  };
  const before = await sample(), after = await sample();
  return {schema_version: 1, project_uuid: request.project_uuid, page_uuid: request.page_uuid, before, after};
}
export const SCHEMATIC_SOURCE = `return await (${readSchematicHost.toString()})(__CLI__.args);`;
const DOC_METHODS: [string,string,string,boolean][] = [
  ['DMT_Schematic','getCurrentSchematicPageInfo','IDMT_SchematicPageItem',true],
  ['DMT_EditorControl','getDocumentReadyState','EDMT_ProjectReadyState',true],
  ['SCH_PrimitiveComponent','getAll','Array<ISCH_PrimitiveComponent>',true],
  ['ISCH_PrimitiveComponent','getAllPins','Array<ISCH_PrimitiveComponentPin>',true],
  ['SCH_Netlist','getNetlist','string',true],
  ['ISCH_PrimitiveComponent','getState_PrimitiveId','string',false],
  ['ISCH_PrimitiveComponent','getState_ComponentType','ESCH_PrimitiveComponentType',false],
  ['ISCH_PrimitiveComponent','getState_Designator','string | undefined',false],
  ['ISCH_PrimitiveComponent','getState_Name','string | undefined',false],
  ['ISCH_PrimitiveComponent','getState_UniqueId','string | undefined',false],
  ['ISCH_PrimitiveComponent','getState_ManufacturerId','string | undefined',false],
  ['ISCH_PrimitiveComponent','getState_SubPartName','string | undefined',false],
  ['ISCH_PrimitiveComponent','getState_Symbol','ISCH_LibraryObjectInfo',false],
  ['ISCH_PrimitiveComponent','getState_Footprint','ISCH_LibraryObjectInfo',false],
  ['ISCH_PrimitivePin','getState_PrimitiveId','string',false],
  ['ISCH_PrimitivePin','getState_PinNumber','string',false],
  ['ISCH_PrimitivePin','getState_PinName','string',false],
  ['ISCH_PrimitivePin','getState_NoConnected','boolean | undefined',false],
];
export const SCHEMATIC_DOCS = DOC_METHODS.map(([cls,method]) => ['doc','api','--class-name',cls,'--method-name',method]);
export const SCHEMATIC_RETURNS = DOC_METHODS.map(([, , type]) => type);
export const SCHEMATIC_ASYNC = DOC_METHODS.map(([, , , async]) => async);
const object = (v: unknown): v is Record<string,unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const keys = (v: Record<string,unknown>, expected: string[]) => Object.keys(v).sort().join(',') === expected.sort().join(',');
const nonempty = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
function library(v: unknown, footprint = false): boolean {
  // Observed local symbol namespace and explicit unassigned footprint are preserved verbatim.
  if (footprint && object(v) && keys(v,['uuid']) && v.uuid === '') return true;
  return v === null || (object(v) && typeof v.libraryUuid === 'string' && nonempty(v.uuid) &&
    Object.keys(v).every(k => ['libraryUuid','uuid','name'].includes(k)) && (!('name' in v) || typeof v.name === 'string'));
}
export function validateSchematic(value: unknown, request: SchematicRequest) {
  if (!object(value) || value.schema_version !== 1 || value.project_uuid !== request.project_uuid || value.page_uuid !== request.page_uuid ||
      !keys(value,['schema_version','project_uuid','page_uuid','before','after']) || !object(value.before) || !object(value.after) ||
      stableJson(value.before) !== stableJson(value.after)) throw new Error('Invalid or changed schematic observation');
  const s = value.before;
  if (!keys(s,['project','project_ready','page','document_ready','components','netlist_text']) || s.project_ready !== 'ready' || s.document_ready !== 'ready' ||
      !object(s.project) || !object(s.page) || !Array.isArray(s.components) || typeof s.netlist_text !== 'string') throw new Error('Incomplete schematic sample');
  validateTree({schema_version:1,project_uuid:request.project_uuid,ready_before:'ready',ready_after:'ready',before:s.project,after:s.project},request.project_uuid);
  const pages: Record<string,unknown>[] = [];
  for (const node of s.project.data as Record<string,unknown>[]) {
    const candidates = node.itemType === 'Board' ? [node.schematic] : [node];
    for (const candidate of candidates) if (object(candidate) && ['Schematic','CBB Schematic'].includes(String(candidate.itemType))) {
      pages.push(...candidate.page as Record<string,unknown>[]);
    }
  }
  const page = s.page, treePage = pages.find(p => p.uuid === request.page_uuid);
  if (!treePage || !['uuid','itemType','name','parentSchematicUuid'].every(k => page[k] === treePage[k]) || page.itemType !== 'Schematic Page') throw new Error('Focused page conflicts with sampled tree');
  let pin_count = 0, unknown_no_connected_count = 0, empty_pin_number_count = 0;
  const ids = new Set<string>();
  for (const c of s.components) {
    if (!object(c) || !keys(c,['primitive_id','component_type','designator','name','unique_id','manufacturer_id','sub_part','symbol','footprint','pins']) ||
        !nonempty(c.primitive_id) || ids.has(c.primitive_id) || c.component_type !== 'part' || !Array.isArray(c.pins) ||
        !['designator','name','unique_id','manufacturer_id','sub_part'].every(k => c[k] === null || typeof c[k] === 'string') ||
        !library(c.symbol) || !library(c.footprint,true)) throw new Error('Invalid/duplicate component or unknown metadata shape');
    ids.add(c.primitive_id);
    const pinIds = new Set<string>();
    for (const p of c.pins) {
      if (!object(p) || !keys(p,['primitive_id','number','name','no_connected']) || !nonempty(p.primitive_id) || pinIds.has(p.primitive_id) ||
          typeof p.number !== 'string' || typeof p.name !== 'string' || !(p.no_connected === null || typeof p.no_connected === 'boolean')) throw new Error('Invalid/duplicate pin inventory');
      pinIds.add(p.primitive_id); pin_count++;
      if (p.no_connected === null) unknown_no_connected_count++;
      if (p.number === '') empty_pin_number_count++;
    }
  }
  const expected_page_uuids = pages.map(p => p.uuid as string);
  return {project_uuid:request.project_uuid,page_uuid:request.page_uuid,schematic_uuid:page.parentSchematicUuid as string,
    expected_page_uuids,unobserved_page_uuids:expected_page_uuids.filter(p => p !== request.page_uuid),component_count:s.components.length,
    pin_count,unknown_no_connected_count,empty_pin_number_count,netlist_state:s.netlist_text === '' ? 'unavailable' : 'captured-unparsed',
    sampled_consistency:'equal',coverage:'focused-page-parts-and-pins',whole_project_coverage:'not-established',physical_pin_coverage:'not-established',
    network_verification:'not-run',electrical_verification:'not-run',persistence_verification:'not-run'};
}

export async function observeSchematic(binary: string, request: SchematicRequest, timeoutMs = 15000, runner: Runner = runProcess) {
  checkSchematicRequest(request);
  const tree_report = await observeProjectTree(binary,{session:request.session,project_uuid:request.project_uuid,cli_version:request.cli_version},timeoutMs,runner);
  const report = {schema_version:1,kind:'jlceda-schematic-observation',request:{...request},tree_report,
    documentation:[] as {arguments:string[];result:RawResult;value:unknown}[],host_template_sha256:createHash('sha256').update(SCHEMATIC_SOURCE).digest('hex'),
    invocation:null as null | {arguments:string[];result:RawResult;value:unknown},binary_sha256_after_invoke:null as string | null,
    summary:null as null | ReturnType<typeof validateSchematic>,state:'incomplete',error:null as string | null,
    limits:['Only currently focused page ordinary parts and returned symbol pins; no explicit open/activate/edit/save/reload. Netlist export can reannotate the host document and persist changes; use an isolated copy.',
      'Repeated sample equality is not an atomic snapshot or complete physical-pin or whole-project coverage.',
      'Netlist is captured as opaque text; no network, ERC, DRC, simulation or engineering verification.',
      'Unavailable optional metadata and NC markers remain unknown; NC markers do not prove electrical isolation.']};
  try {
    if (tree_report.state !== 'observed') throw new Error('Project tree preflight unavailable');
    for (const [index,args] of SCHEMATIC_DOCS.entries()) {
      const result = await runner(binary,args,timeoutMs), item = {arguments:[...args],result,value:null as unknown};
      report.documentation.push(item);
      if (result.transport !== 'completed' || result.exit_code !== 0) throw new Error('Schematic API documentation unavailable');
      item.value = parseEnvelope(result.stdout);
      if (!object(item.value) || !object(item.value.returns) || item.value.returns.type !== SCHEMATIC_RETURNS[index] || item.value.isAsync !== SCHEMATIC_ASYNC[index]) throw new Error('Unknown schematic API documentation');
    }
    if (await hashFile(binary) !== tree_report.preflight.binary.sha256_after) throw new Error('CLI changed before schematic invocation');
    const args = ['invoke','--session',request.session,'--code',SCHEMATIC_SOURCE,'--args',JSON.stringify({project_uuid:request.project_uuid,page_uuid:request.page_uuid}),'--timeout',String(timeoutMs)];
    const result = await runner(binary,args,timeoutMs); report.invocation={arguments:args,result,value:null};
    report.binary_sha256_after_invoke=await hashFile(binary);
    if (report.binary_sha256_after_invoke !== tree_report.preflight.binary.sha256_after) throw new Error('CLI changed during schematic invocation');
    if (result.transport !== 'completed' || result.exit_code !== 0) throw new Error('Schematic read incomplete; no retry');
    report.invocation.value=parseEnvelope(result.stdout);report.summary=validateSchematic(report.invocation.value,request);report.state='observed';
  } catch(e) { report.error=e instanceof Error?e.message:String(e); }
  return report;
}

/** Plan-aware production consumer. Captures once; comparison never retries or changes the plan. */
export async function observeGeneratedSchematic(binary:string,request:SchematicRequest,planValue:unknown,timeoutMs=15000,runner:Runner=runProcess){
  // Reject invalid plans before any host invocation.
  const plan=validateSchematicSourcePlan(planValue);
  const observation=await observeSchematic(binary,request,timeoutMs,runner);
  const report={schema_version:1,kind:'jlceda-generated-schematic-observation',
    plan_sha256:createHash('sha256').update(JSON.stringify(plan)).digest('hex'),observation,
    comparison:null as ReturnType<typeof compareExportedSchematicToPlan>|null,
    state:'incomplete' as 'incomplete'|'different'|'not-comparable'|'matching-candidate',error:observation.error,
    persistence_verification:'not-run',electrical_verification:'not-run',
    limits:['Only a stable focused-page capture and supported generated single-sheet plan are compared.',
      'Original capture including raw netlist text is retained. No save/reopen, locks, ERC/DRC or engineering acceptance.',
      'Capture errors remain incomplete and do not trigger another host invocation.']};
  if(observation.state!=='observed')return report;
  const value=observation.invocation?.value;
  if(!object(value)||!object(value.before)||typeof value.before.netlist_text!=='string')throw new Error('Missing validated export');
  report.comparison=compareExportedSchematicToPlan(value.before.netlist_text,plan);
  report.state=report.comparison.state;report.error=report.comparison.error;
  return report;
}
