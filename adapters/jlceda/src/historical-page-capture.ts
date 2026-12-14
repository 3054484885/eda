import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {parseEnvelope} from './probe.js';
import {verifyScopedMultiunitSample} from './scoped-multiunit-match.cjs';

type JsonObject = Record<string, unknown>;
export type HistoricalPageIdentity = {
  project_uuid: string;
  page_uuid: string;
  session_id: string;
};

export type HistoricalPageScope = {
  board_uuid: string;
  board_title: string;
  schematic_uuid: string;
};
type BoardIdentity = 'host-board-uuid' | 'manifest-bound-host-board-uuid-unavailable';
const SCOPE_FIELDS = ['board_uuid', 'board_identity'] as const;
const MULTIUNIT_CONTRACT = 'scoped-multiunit-page-read-v1';
export type HistoricalMultiunitSourceIdentity = {source_identity_sha256: string; groups: unknown};

const MAX_FRAME_BYTES = 16 * 1024 * 1024;
const MAX_PAGE_BYTES = 16 * 1024 * 1024;
const FIELDS = ['schema_version', 'scope', 'design_write', 'engineering_verified', 'project',
  'before', 'after', 'components', 'netlist', 'selected_component_count', 'selected_pin_count', 'netlist_scope'] as const;

function object(value: unknown, context: string): JsonObject {
  if (value === null || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype)
    throw new Error(`${context}: object required`);
  return value as JsonObject;
}
function present(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 4096 && value.trim().length > 0;
}
function projectId(value: unknown): boolean {
  return typeof value === 'string' && value.length >= 16 && value.length <= 64 && !/[^a-f0-9]/.test(value);
}
function boundedText(value: unknown, limit: number, context: string): string {
  if (typeof value !== 'string' || !value.length || value.length > limit || Buffer.byteLength(value, 'utf8') > limit)
    throw new Error(`${context}: missing text or byte limit exceeded`);
  if (/[\uD800-\uDFFF]/u.test(value)) throw new Error(`${context}: invalid UTF-8 source text`);
  return value;
}
function parse(text: string, context: string, strict = false): JsonObject {
  let decoded: unknown;
  // Use the existing strict JSON walker to reject duplicate decoded keys before projection.
  try { decoded = JSON.parse(text); if (strict) decoded = parseEnvelope('{"ok":true,"value":' + text + '}'); }
  catch (error) { throw new Error(`${context}: invalid JSON: ${error instanceof Error ? error.message : 'parse failed'}`); }

  return object(decoded, context);
}
function projectPageFields(value: JsonObject, scoped: boolean, multiunit: boolean): JsonObject {
  // Archive/library export metadata is outside page consistency. In historical
  // captures the receiver may fill the archive digest only in the decoded copy.
  if (!scoped && SCOPE_FIELDS.some(key => Object.hasOwn(value, key)))
    throw new Error('Board scope fields require an explicit expected scope');
  if (!multiunit && Object.hasOwn(value, 'multiunit'))
    throw new Error('Multiunit fields require the explicit scoped multiunit historical verifier');
  if (multiunit && (Object.hasOwn(value, 'library_export') || Object.hasOwn(value, 'project_export')))
    throw new Error('Scoped multiunit read cannot carry export data');
  const fields = [...FIELDS, ...(scoped ? SCOPE_FIELDS : []), ...(multiunit ? ['multiunit'] : [])];
  return Object.fromEntries(fields.map(key => {
    if (!Object.hasOwn(value, key)) throw new Error(`Page read field missing: ${key}`);
    return [key, value[key]];
  }));
}
function boundedJson(value: unknown) {
  let nodes = 0, bytes = 0;
  const seen = new WeakSet<object>();
  const addText = (text: string) => {
    if (text.length > MAX_PAGE_BYTES) throw new Error('Page data byte limit exceeded');
    bytes += Buffer.byteLength(text, 'utf8');
    if (bytes > MAX_PAGE_BYTES) throw new Error('Page data byte limit exceeded');
  };
  const visit = (v: unknown, depth: number) => {
    if (depth > 64 || ++nodes > 250_000) throw new Error('Page data complexity limit exceeded');
    if (typeof v === 'string') return addText(v);
    if (v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) return;
    if (typeof v !== 'object' || seen.has(v)) throw new Error('Page data must be a JSON tree');
    seen.add(v);
    if (Array.isArray(v)) {
      if (v.length > 250_000) throw new Error('Page data complexity limit exceeded');
      for (const child of v) visit(child, depth + 1);
    } else {
      const record = object(v, 'Page data');
      for (const key of Object.keys(record)) {
        addText(key);
        visit(record[key], depth + 1);
      }
    }
    seen.delete(v);
  };
  visit(value, 0);
}
function assertContext(value: unknown, expected: HistoricalPageIdentity, tabId: string) {
  const context = object(value, 'Page context');
  if (context.uuid !== expected.page_uuid || context.parentProjectUuid !== expected.project_uuid ||
      context.tabId !== tabId || context.documentType !== 1)
    throw new Error('Page context project, page, tab or schematic type mismatch');
}
function validateMembership(project: JsonObject, expected: HistoricalPageIdentity, scope?: HistoricalPageScope): BoardIdentity | undefined {
  if (project.uuid !== expected.project_uuid || project.itemType !== 'Project' || !Array.isArray(project.data))
    throw new Error('Page read project mismatch');
  const memberships: {board: JsonObject; schematic: JsonObject; page: JsonObject}[] = [];
  const boardUuidClaims: JsonObject[] = [];
  const schematicClaims: JsonObject[] = [];
  const boardTitleClaims: JsonObject[] = [];
  for (const rawBoard of project.data) {
    const board = object(rawBoard, 'Project child');
    if (board.itemType !== 'Board') continue;
    if (scope && board.uuid === scope.board_uuid) boardUuidClaims.push(board);
    if (scope && board.name === scope.board_title) boardTitleClaims.push(board);
    if (board.schematic === undefined || board.schematic === null) continue;
    const schematic = object(board.schematic, 'Board schematic');
    if (scope && schematic.uuid === scope.schematic_uuid) schematicClaims.push(board);
    if (!Array.isArray(schematic.page)) continue;
    for (const rawPage of schematic.page) {
      const page = object(rawPage, 'Schematic page');
      if (page.itemType === 'Schematic Page' && page.uuid === expected.page_uuid)
        memberships.push({board, schematic, page});
    }
  }
  const selected = memberships[0];
  if (memberships.length !== 1 || !selected) throw new Error('Page membership missing or ambiguous');
  if (!scope) return undefined;
  const {board, schematic, page} = selected;
  if (boardTitleClaims.length !== 1 || boardTitleClaims[0] !== board ||
      schematicClaims.length !== 1 || schematicClaims[0] !== board || schematic.itemType !== 'Schematic' ||
      page.parentSchematicUuid !== scope.schematic_uuid || schematic.parentBoardName !== scope.board_title ||
      schematic.parentProjectUuid !== expected.project_uuid || board.parentProjectUuid !== expected.project_uuid)
    throw new Error('Manifest-bound board, schematic or page membership mismatch');
  if (!Object.hasOwn(board, 'uuid')) {
    if (boardUuidClaims.length) throw new Error('Board UUID claims conflict with manifest-bound page membership');
    return 'manifest-bound-host-board-uuid-unavailable';
  }
  if (boardUuidClaims.length !== 1 || boardUuidClaims[0] !== board)
    throw new Error('Host board UUID missing, mismatched or ambiguous');
  return 'host-board-uuid';
}
function validateSample(sample: JsonObject, expected: HistoricalPageIdentity, tabId: string, netlist: string,
  netlistComponents: JsonObject, scope?: HistoricalPageScope, sourceIdentity?: HistoricalMultiunitSourceIdentity) {
  if (sample.schema_version !== 1 || sample.scope !== 'one-existing-page-read' || sample.design_write !== 'not-run' ||
      sample.engineering_verified !== false || sample.netlist_scope !== 'project-export-selected-page-components-matched')
    throw new Error('Page read scope or status mismatch');
  const boardIdentity = validateMembership(object(sample.project, 'Page read project'), expected, scope);
  if (scope && (sample.board_uuid !== scope.board_uuid || sample.board_identity !== boardIdentity))
    throw new Error('Board scope fields disagree with expected board or observed host identity');
  assertContext(sample.before, expected, tabId);
  assertContext(sample.after, expected, tabId);
  if (sample.netlist !== netlist) throw new Error('ENET text differs between page read copies');
  if (!Array.isArray(sample.components) || sample.components.length === 0 || (!sourceIdentity && sample.components.length !== sample.selected_component_count))
    throw new Error('Selected component inventory mismatch');
  let observedPins: unknown[] | undefined;
  if (sourceIdentity) {
    const multiunit = object(sample.multiunit, 'Multiunit sample');
    if (multiunit.contract !== MULTIUNIT_CONTRACT || multiunit.source_identity_sha256 !== sourceIdentity.source_identity_sha256 ||
        Object.keys(multiunit).length !== 3 || !Array.isArray(multiunit.observed_pins))
      throw new Error('Multiunit sample contract or source identity digest mismatch');
    verifyScopedMultiunitSample(sourceIdentity.groups, sample.components, multiunit.observed_pins, netlistComponents);
    observedPins = multiunit.observed_pins;
  }
  const byId = new Map<string, JsonObject>();
  const logicalIds = new Set<string>();
  let pins = 0;
  for (const rawComponent of sample.components) {
    const component = object(rawComponent, 'Selected component');
    const id = component.uniqueId;
    const primitiveId = sourceIdentity ? component.primitiveId : id;
    const device = object(component.component, 'Selected device');
    if (!present(id) || !present(primitiveId) || byId.has(primitiveId) || !present(component.designator) || !present(device.uuid) || !Object.hasOwn(netlistComponents, id))
      throw new Error('Selected component identity missing, duplicate or absent from ENET');
    const entry = object(netlistComponents[id], 'Selected ENET entry');
    const props = object(entry.props, 'Selected ENET properties');
    if (props.Designator !== component.designator || props.Device !== device.uuid)
      throw new Error('Selected ENET component identity mismatch');
    byId.set(primitiveId, component);
    if (logicalIds.has(id)) continue;
    logicalIds.add(id);
    const pinMap = Object.entries(object(entry.pinInfoMap, 'Selected ENET pins'));
    if (!pinMap.length) throw new Error('Selected ENET pin map is empty');
    for (const [number, value] of pinMap) {
      const pin = object(value, 'Selected ENET pin');
      if (pin.number !== number || typeof pin.name !== 'string' || typeof pin.net !== 'string')
        throw new Error('Selected ENET pin is malformed');
    }
    pins += pinMap.length;
  }
  if (logicalIds.size !== sample.selected_component_count) throw new Error('Selected logical component count mismatch');
  if (pins !== sample.selected_pin_count) throw new Error('Selected pin count mismatch');
  return {byId, logicalCount: logicalIds.size, observedPins, boardIdentity};
}
function pagePayload(value: unknown, scoped: boolean, multiunit: boolean) {
  const payload = object(value, 'Page read payload');
  if (payload.stability !== 'two-consecutive-samples-equal' || payload.atomic_snapshot !== false ||
      !Array.isArray(payload.samples) || payload.samples.length !== 2)
    throw new Error('Expected two consecutive samples with non-atomic capture status');
  return {
    result: projectPageFields(payload, scoped, multiunit),
    first: projectPageFields(object(payload.samples[0], 'First sample'), scoped, multiunit),
    second: projectPageFields(object(payload.samples[1], 'Second sample'), scoped, multiunit),
  };
}

/** Offline comparison of JSON capture data. A coherent capture is not authenticated source evidence. */
export function verifyHistoricalPageCapture(value: unknown, expected: HistoricalPageIdentity, scope?: HistoricalPageScope) {
  return verifyPageCapture(value, expected, scope);
}

/** Independently sourced witness input is required; no capture field can substitute for it. */
export function verifyScopedMultiunitHistoricalPageCapture(value: unknown, expected: HistoricalPageIdentity,
  scope: HistoricalPageScope, sourceIdentity: HistoricalMultiunitSourceIdentity) {
  if (!scope || !sourceIdentity || typeof sourceIdentity.source_identity_sha256 !== 'string' ||
      sourceIdentity.source_identity_sha256.length !== 64 || /[^a-f0-9]/.test(sourceIdentity.source_identity_sha256) ||
      !Array.isArray(sourceIdentity.groups) || !sourceIdentity.groups.length)
    throw new Error('Explicit scoped source identity digest and groups required for multiunit verification');
  boundedJson(sourceIdentity.groups);
  return verifyPageCapture(value, expected, scope, sourceIdentity);
}

function verifyPageCapture(value: unknown, expected: HistoricalPageIdentity, scope?: HistoricalPageScope,
  sourceIdentity?: HistoricalMultiunitSourceIdentity) {
  if (scope !== undefined && (!scope || !projectId(scope.board_uuid) || !projectId(scope.schematic_uuid) ||
      !present(scope.board_title) || scope.board_title.length > 512 || /[\x00-\x1f\x7f]/.test(scope.board_title)))
    throw new Error('Explicit expected board UUID, board title and schematic UUID required');
  if (!expected || !projectId(expected.project_uuid) || !projectId(expected.page_uuid) || !present(expected.session_id))
    throw new Error('Explicit expected project, page and editor session required');
  const handshake = object(value, 'Handshake');
  const ack = object(handshake.ack, 'Acknowledgement');
  const frame = object(handshake.frame, 'Frame');
  const reply = object(frame.reply, 'Frame reply');
  if (handshake.scope !== 'read-only-handshake' || handshake.design_write !== 'not-run' ||
      ack.ok !== true || ack.accepted !== true || !present(frame.invocationId) || ack.invocationId !== frame.invocationId ||
      frame.sessionId !== expected.session_id || reply.ok !== true)
    throw new Error('Handshake acknowledgement, invocation, session or read-only status mismatch');
  if ([handshake, frame, reply].some(part => Object.hasOwn(part, 'multiunit')))
    throw new Error('Unexpected multiunit field outside page read payload');
  const raw = pagePayload(parse(boundedText(reply.json, MAX_FRAME_BYTES, 'Frame reply'), 'Frame reply', sourceIdentity !== undefined), scope !== undefined, sourceIdentity !== undefined);
  const decoded = pagePayload(handshake.payload, scope !== undefined, sourceIdentity !== undefined);
  boundedJson(raw);
  boundedJson(decoded);
  const netlist = boundedText(raw.result.netlist, MAX_FRAME_BYTES, 'ENET');
  for (const sample of [raw.first, raw.second, decoded.result, decoded.first, decoded.second]) {
    if (sample.netlist !== netlist) throw new Error('ENET text differs between page read copies');
  }
  if (!isDeepStrictEqual(raw, decoded)) throw new Error('Frame and decoded page fields differ');
  const parsed = parse(netlist, 'ENET', sourceIdentity !== undefined);
  if (sourceIdentity) boundedJson(parsed);
  if (parsed.projectId !== expected.project_uuid) throw new Error('ENET project identity mismatch');
  const netlistComponents = object(parsed.components, 'ENET component map');
  const tabId = object(raw.result.before, 'Page context').tabId;
  if (!present(tabId)) throw new Error('Page tab identity missing');
  const result = validateSample(raw.result, expected, tabId, netlist, netlistComponents, scope, sourceIdentity);
  const first = validateSample(raw.first, expected, tabId, netlist, netlistComponents, scope, sourceIdentity);
  const second = validateSample(raw.second, expected, tabId, netlist, netlistComponents, scope, sourceIdentity);
  if (first.boardIdentity !== second.boardIdentity || result.boardIdentity !== second.boardIdentity)
    throw new Error('Board identity mode changed between samples');
  if (!isDeepStrictEqual(raw.result, raw.second)) throw new Error('Page result differs from final sample');
  if (!isDeepStrictEqual(first.byId, second.byId)) throw new Error('Selected inventory changed between samples');
  if (!isDeepStrictEqual(first.observedPins, second.observedPins)) throw new Error('Observed pins changed between samples');
  return {
    status: 'historical-consistency-only',
    project_uuid: expected.project_uuid,
    page_uuid: expected.page_uuid,
    session_id: expected.session_id,
    ...(scope && second.boardIdentity ? {board_uuid: scope.board_uuid, schematic_uuid: scope.schematic_uuid,
      board_identity: second.boardIdentity} : {}),
    invocation_id: frame.invocationId,
    tab_id: tabId,
    sample_count: 2,
    selected_component_count: second.logicalCount,
    ...(sourceIdentity ? {contract: MULTIUNIT_CONTRACT, source_identity_sha256: sourceIdentity.source_identity_sha256,
      selected_primitive_count: second.byId.size} : {}),
    selected_pin_count: raw.result.selected_pin_count as number,
    enet_bytes: Buffer.byteLength(netlist, 'utf8'),
    enet_sha256: createHash('sha256').update(netlist, 'utf8').digest('hex'),
    atomic_snapshot: false,
    source_authenticated: false,
    engineering_verified: false,
  } as const;
}
