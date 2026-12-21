import {createHash} from 'node:crypto';
import {win32} from 'node:path';
import {parseEnvelope} from './probe.js';
import {auditFrozenCbbBlocks} from './source-project.js';
import {ENET_V2_MAX_BYTES} from './enet-v2.js';
import {comparePublishedEnet} from './published-enet-comparison.js';
import type {EnetCaptureReader, EnetSide, RevisionRunContext} from './independent-revision-witness-verifier.js';

// A projection from independently captured supervisor and host records. This
// verifier does not capture processes, authenticate receipt writers or issue A1.
const kinds = ['manifest', 'inventory', 'schematic-config', 'schematic-page', 'pcb-page', 'panel-file', 'simulation-file', 'enet'] as const;
export type E5ArtifactKind = typeof kinds[number];
export type E5ArtifactScope = {kind:E5ArtifactKind; id:string};
type FileRow = {path:string; bytes:number; sha256:string};
type Snapshot = {id:string; scope:'complete-project'; manifest_path:string; files:FileRow[]};
type Run = {run_id:string; pid:number; process_started_ms:number; isolation_root:string; project_root:string};
export type E5ReadbackArtifact = E5ArtifactScope & {state:'observed'|'unknown'|'unsupported'|'failed'|'not-run'; comparison_sha256?:string; [field:string]:unknown};
type Step = {receipt_id:string; parent_receipt_id:string|null; run_id:string; pid:number; process_started_ms:number; observed_ms:number; receipt_sha256:string; artifact_payload_sha256?:string; readback_payload_sha256?:string; [field:string]:unknown};
type Read = Step & {project_root:string; manifest_path:string; snapshot_id:string; artifact_payload_sha256:string; readback_payload_sha256:string; artifacts:E5ReadbackArtifact[]; readback_observation:unknown};
export type IndependentHostReadbackInput = {
  schema_version:1;
  kind:'independent-host-readback';
  // Exact UTF-8 frozen manifest text. Its byte size and hash must match the inventory.
  frozen_manifest_json:string;
  scope:E5ArtifactScope[];
  first:Run;
  second:Run;
  save:Step & {result:'saved'; project_root:string};
  persist:Step & {result:'ready'; pending_documents:[]; project_root:string};
  close:Step & {result:'project-closed'; project_root:string};
  exit:Step & {result:'exited'; exit_code:0; child_tree:'census-complete'; remaining_pids:[]};
  freeze:Step & {project_root:string; snapshot:Snapshot};
  reopen:Step & {result:'project-opened'; project_root:string; input_origin:'post-exit-frozen-copy'; frozen_receipt_id:string; input_snapshot:Snapshot};
  saved_readback:Read;
  independent_readback:Read;
};

const record = (v:unknown):Record<string,unknown> => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string,unknown> : {};
const token = (v:unknown):v is string => typeof v === 'string' && v.length <= 512 && v.length > 0 && v.trim() === v && !/[\x00-\x1f\x7f]/.test(v);
const digest = (v:unknown):v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const number = (v:unknown):v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const positive = (v:unknown):v is number => number(v) && v > 0;
const segment = (v:string) => token(v) && v !== '.' && v !== '..' && !/[<>:"/\\|?*]|[. ]$|^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(v);
const relative = (v:unknown):v is string => typeof v === 'string' && v.split('/').every(segment);
const dpath = (v:unknown):v is string => typeof v === 'string' && v.startsWith('D:\\') && win32.normalize(v) === v && v.slice(3).split('\\').every(segment);
const inside = (root:string, item:string) => item.toLowerCase().startsWith(root.toLowerCase() + '\\');
const empty = (v:unknown) => Array.isArray(v) && v.length === 0;
const isKind = (v:unknown):v is E5ArtifactKind => kinds.some(kind => kind === v);
const key = (kind:E5ArtifactKind, id:string) => JSON.stringify([kind,id]);

const sha256 = (value:string) => createHash('sha256').update(value,'utf8').digest('hex');
const canonicalJson = (value:unknown):string => {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('Receipt payload must contain finite JSON numbers');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return '[' + value.map(item => canonicalJson(item)).join(',') + ']';
  if (typeof value === 'object' && value !== null) {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) throw new TypeError('Receipt payload must contain plain JSON objects');
    const object = value as Record<string,unknown>;
    return '{' + Object.keys(object).sort().map(key => JSON.stringify(key) + ':' + canonicalJson(object[key])).join(',') + '}';
  }
  throw new TypeError('Receipt payload must contain JSON values');
};
export function computeReadbackPayloadSha256(payload:unknown):string {
  return sha256(canonicalJson(payload));
}
// The supervisor samples project bytes at interval endpoints. This audit is an
// additive report field; it does not authenticate the host or prove no transient writes.
export const e5InventoryBoundaries = ['first-export', 'first-close-exit', 'second-open', 'second-export', 'second-dispose'] as const;
export type E5InventoryObservation = {boundary:typeof e5InventoryBoundaries[number]; snapshot:Snapshot};
export type E5InventoryAudit = {schema_version:1; kind:'e5-inventory-endpoints'; input_sha256:string; observations:E5InventoryObservation[]};

export function verifyE5InventoryEndpointsAudit(input:IndependentHostReadbackInput, value:unknown, frozenSource?:ReadonlyMap<string,Buffer>):boolean {
  try {
    if (verifyIndependentHostReadback(input,frozenSource).state !== 'consistent-receipts') return false;
    const audit = record(value);
    if (audit.schema_version !== 1 || audit.kind !== 'e5-inventory-endpoints' ||
        audit.input_sha256 !== computeReadbackPayloadSha256(input) ||
        !Array.isArray(audit.observations) || audit.observations.length !== e5InventoryBoundaries.length) return false;
    return e5InventoryBoundaries.every((boundary, index) => {
      const row = record((audit.observations as unknown[])[index]);
      const anchor = index < 2 ? input.freeze.snapshot : input.reopen.input_snapshot;
      return row.boundary === boundary && computeReadbackPayloadSha256(row.snapshot) === computeReadbackPayloadSha256(anchor);
    });
  } catch { return false; }
}

export function computeReadbackArtifactPayloadSha256(artifacts:readonly unknown[]):string {
  return computeReadbackPayloadSha256(artifacts);
}
export function computeIndependentReadbackReceiptSha256(receipt:Record<string,unknown>):string {
  const {receipt_sha256:_ignored, ...payload} = receipt;
  return computeReadbackPayloadSha256(payload);
}
const fileScope = (manifestPath:string, manifestJson:string, rows:ReadonlyMap<string,FileRow>, inventorySha256:string, frozenSource?:ReadonlyMap<string,Buffer>) => {
  const entry = rows.get(manifestPath);
  if (!entry || manifestJson.length > 16*1024*1024 || Buffer.byteLength(manifestJson,'utf8') !== entry.bytes || sha256(manifestJson) !== entry.sha256)
    throw new Error('Manifest bytes do not match frozen inventory');
  JSON.parse(manifestJson);
  const manifest = record(parseEnvelope('{"ok":true,"value":'+manifestJson+'}'));
  if (manifest.format !== 'folder') throw new Error('Unsupported manifest format');
  const profile = record(manifest.profile);
  const map = (name:string, optional=false):Record<string,unknown> => {
    if (optional && !Object.hasOwn(profile,name)) return {};
    const value = profile[name];
    if (record(value) !== value) throw new Error('Invalid manifest section');
    return value as Record<string,unknown>;
  };
  const entries = (name:string, optional=false) => Object.entries(map(name,optional)).map(([uuid,value]) => {
    const row = record(value);
    if (!token(uuid) || row.uuid !== uuid) throw new Error('Invalid manifest document identity');
    return [uuid,row] as const;
  });
  const name = (value:unknown):string => {
    if (typeof value !== 'string' || !segment(value)) throw new Error('Invalid manifest document path');
    return value;
  };
  if (Object.keys(map('blockSymbols',true)).length &&
      (!frozenSource || auditFrozenCbbBlocks(manifestPath,frozenSource,inventorySha256).status !== 'observed-excluded'))
    throw new Error('Frozen CBB identity unverified');
  const result:E5ArtifactScope[] = [{kind:'manifest',id:manifestPath}];
  const paths = new Set([manifestPath.toLowerCase()]);
  const add = (path:string,kind?:E5ArtifactKind) => {
    const folded = path.toLowerCase();
    if (paths.has(folded) || !rows.get(path)?.bytes) throw new Error('Mapped document missing, empty or ambiguous');
    paths.add(folded);
    if (kind) result.push({kind,id:path});
  };
  const schematics = new Map<string,string>(), simulations = new Map<string,string>();
  for (const [uuid,row] of entries('schematics')) {
    const group = name(row.name);
    schematics.set(uuid,group);
    add(`sch/${group}/${group}.ecfg`,'schematic-config');
  }
  for (const [,row] of entries('sheets')) {
    const group = token(row.schematic_uuid) ? schematics.get(row.schematic_uuid) : undefined;
    if (!group) throw new Error('Schematic parent unknown');
    add(`sch/${group}/${name(row.title)}.esch2`,'schematic-page');
  }
  for (const [,row] of entries('pcbs')) add(`pcb/${name(row.title)}.epcb2`,'pcb-page');
  // Panel coverage binds opaque file bytes; it does not attest panel geometry or connectivity.
  for (const [,row] of entries('panels')) add(`panel/${name(row.title)}.epan2`,'panel-file');
  for (const [uuid,row] of entries('simSchematics',true)) {
    const group = name(row.title);
    simulations.set(uuid,group);
    add(`sch/${group}/${group}.ecfg`,'simulation-file');
  }
  for (const [,row] of entries('simulations',true)) {
    const group = token(row.simSchematic) ? simulations.get(row.simSchematic) : undefined;
    if (!group || (row.docType !== 8 && row.docType !== 9)) throw new Error('Unsupported simulation page');
    add(`sch/${group}/${name(row.title)}.esch2`,'simulation-file');
  }
  for (const path of rows.keys()) {
    if (!paths.has(path.toLowerCase()) && (/\.(eprj3|esch2|epcb2|epan2|ecfg)$/i.test(path) || /^(sch|pcb|panel)\//i.test(path)))
      throw new Error('Unmapped design path in inventory');
  }
  return result;
};

export function verifyIndependentHostReadback(input:unknown, frozenSource?:ReadonlyMap<string,Buffer>) {
  const issues:Array<{code:string; locator:string}> = [];
  const guard = (condition:unknown, code:string, locator:string) => {if (!condition) issues.push({code, locator});};
  const data = record(input);
  guard(data.schema_version === 1 && data.kind === 'independent-host-readback','contract-invalid','/');
  const first = record(data.first), second = record(data.second);
  for (const [label, run] of [['first',first],['second',second]] as const) {
    guard(token(run.run_id) && positive(run.pid) && positive(run.process_started_ms),'run-identity-invalid',`/${label}`);
    guard(dpath(run.isolation_root) && dpath(run.project_root) && inside(run.isolation_root, run.project_root),'run-path-invalid',`/${label}`);
  }
  guard(first.run_id !== second.run_id && first.pid !== second.pid,'run-identity-reused','/second');
  if (dpath(first.isolation_root) && dpath(second.isolation_root)) {
    guard(first.isolation_root.toLowerCase() !== second.isolation_root.toLowerCase() && !inside(first.isolation_root,second.isolation_root) &&
      !inside(second.isolation_root,first.isolation_root),'isolation-not-independent','/second/isolation_root');
  }

  const receiptIds = new Set<string>(), receiptDigests = new Set<string>();
  let previous:Record<string,unknown> = {};
  for (const label of ['save','persist','saved_readback','close','exit','freeze','reopen','independent_readback'] as const) {
    const step = record(data[label]), run = label === 'reopen' || label === 'independent_readback' ? second : first;
    const loc = `/${label}`;
    if (token(step.receipt_id) && digest(step.receipt_sha256)) {
      guard(!receiptIds.has(step.receipt_id) && !receiptDigests.has(step.receipt_sha256),'receipt-reused',loc);
      receiptIds.add(step.receipt_id); receiptDigests.add(step.receipt_sha256);
      try { guard(step.receipt_sha256 === computeIndependentReadbackReceiptSha256(step),'receipt-digest-mismatch',loc); }
      catch { guard(false,'receipt-digest-mismatch',loc); }
    } else guard(false,'receipt-reference-invalid',loc);
    guard(step.parent_receipt_id === (label === 'save' ? null : previous.receipt_id),'receipt-parent-mismatch',loc);
    guard(step.run_id === run.run_id && step.pid === run.pid && step.process_started_ms === run.process_started_ms,'receipt-run-mismatch',loc);
    guard(positive(step.observed_ms) && positive(run.process_started_ms) && step.observed_ms >= run.process_started_ms &&
      (label === 'save' || (positive(previous.observed_ms) && step.observed_ms >= previous.observed_ms)),'receipt-time-invalid',loc);
    if (label !== 'exit') guard(step.project_root === run.project_root,'receipt-project-root-mismatch',loc);
    if (label === 'reopen') guard(positive(run.process_started_ms) && positive(previous.observed_ms) && run.process_started_ms > previous.observed_ms,'fresh-start-not-after-freeze',loc);
    previous = step;
  }
  const persist = record(data.persist), exit = record(data.exit), freeze = record(data.freeze), reopen = record(data.reopen);
  guard(record(data.save).result === 'saved','save-not-observed','/save');
  guard(persist.result === 'ready' && empty(persist.pending_documents),'persist-not-confirmed','/persist');
  guard(record(data.close).result === 'project-closed','project-close-not-confirmed','/close');
  guard(exit.result === 'exited' && exit.exit_code === 0 && exit.child_tree === 'census-complete' && empty(exit.remaining_pids),'process-tree-exit-not-confirmed','/exit');
  guard(reopen.result === 'project-opened' && reopen.input_origin === 'post-exit-frozen-copy' && reopen.frozen_receipt_id === freeze.receipt_id,'saved-input-lineage-unconfirmed','/reopen');

  const validateSnapshot = (value:unknown, loc:string) => {
    const snap = record(value), rows = new Map<string,{path:string; bytes:number; sha256:string}>();
    const paths = new Set<string>();
    guard(token(snap.id) && snap.scope === 'complete-project' && relative(snap.manifest_path) && !snap.manifest_path.includes('/') &&
      /\.eprj3$/i.test(snap.manifest_path) && Array.isArray(snap.files),'complete-snapshot-required',loc);
    for (const entry of Array.isArray(snap.files) ? snap.files : []) {
      const row = record(entry);
      if (!relative(row.path) || !number(row.bytes) || !digest(row.sha256)) {guard(false,'inventory-row-invalid',`${loc}/files`); continue;}
      if (paths.has(row.path.toLowerCase())) {guard(false,'inventory-path-ambiguous',`${loc}/files`); continue;}
      paths.add(row.path.toLowerCase());
      rows.set(row.path,{path:row.path, bytes:row.bytes, sha256:row.sha256});
    }
    guard(typeof snap.manifest_path === 'string' && (rows.get(snap.manifest_path)?.bytes ?? 0) > 0 &&
      [...rows.values()].some(row => /^(?:sch\/.+\.esch2|pcb\/.+\.epcb2)$/i.test(row.path) && row.bytes > 0),'manifest-or-sibling-source-missing',loc);
    return {snap, rows};
  };
  const frozen = validateSnapshot(freeze.snapshot,'/freeze/snapshot'), opened = validateSnapshot(reopen.input_snapshot,'/reopen/input_snapshot');
  guard(frozen.snap.id === opened.snap.id && frozen.snap.manifest_path === opened.snap.manifest_path && frozen.rows.size === opened.rows.size &&
    [...frozen.rows].every(([path,row]) => opened.rows.get(path)?.sha256 === row.sha256 && opened.rows.get(path)?.bytes === row.bytes),
    'reopen-inventory-mismatch','/reopen/input_snapshot');

  const scope = new Map<string,E5ArtifactScope>();
  for (const entry of Array.isArray(data.scope) ? data.scope : []) {
    const row = record(entry);
    if (!isKind(row.kind) || !token(row.id)) {guard(false,'invalid-artifact-scope','/scope'); continue;}
    const id = key(row.kind,row.id);
    guard(!scope.has(id),'duplicate-artifact-scope','/scope');
    scope.set(id,{kind:row.kind,id:row.id});
  }
  const scopeRows = [...scope.values()];
  for (const kind of ['manifest','inventory','enet','schematic-page','pcb-page'] as const) {
    const count = scopeRows.filter(row => row.kind === kind).length;
    const singleton = kind === 'manifest' || kind === 'inventory' || kind === 'enet';
    guard(singleton ? count === 1 : count > 0,'artifact-scope-incomplete',`/scope/${kind}`);
  }
  const inventorySha256 = sha256(JSON.stringify([...frozen.rows.values()].sort((a,b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)));
  let expectedFiles:E5ArtifactScope[]|undefined;
  try {
    if (typeof frozen.snap.manifest_path === 'string' && typeof data.frozen_manifest_json === 'string')
      expectedFiles = fileScope(frozen.snap.manifest_path,data.frozen_manifest_json,frozen.rows,inventorySha256,frozenSource);
  } catch { /* Invalid, missing or unsupported scope always blocks. */ }
  guard(expectedFiles !== undefined,'manifest-file-scope-unverified','/freeze/snapshot');
  const fileRows = scopeRows.filter(row => row.kind !== 'inventory' && row.kind !== 'enet');
  if (expectedFiles) guard(expectedFiles.length === fileRows.length && expectedFiles.every(row => scope.has(key(row.kind,row.id))),
    'artifact-file-scope-mismatch','/scope');
  const baseline = new Map<string,string>();
  const counts = {expected:scope.size, saved_observed:0, reopened_observed:0, matched:0};
  for (const label of ['saved_readback','independent_readback'] as const) {
    const reading = record(data[label]), seen = new Set<string>();
    const readbackLoc = '/' + label;
    guard(reading.manifest_path === frozen.snap.manifest_path && reading.snapshot_id === frozen.snap.id,'readback-project-mismatch',readbackLoc);
    const observation = record(reading.readback_observation);
    let actualArtifactDigest:string|undefined, observedArtifactDigest:string|undefined, actualReadbackDigest:string|undefined;
    try {
      if (Array.isArray(reading.artifacts)) actualArtifactDigest = computeReadbackArtifactPayloadSha256(reading.artifacts);
      if (Array.isArray(observation.artifacts)) observedArtifactDigest = computeReadbackArtifactPayloadSha256(observation.artifacts);
      actualReadbackDigest = computeReadbackPayloadSha256(reading.readback_observation);
    } catch { /* invalid payload remains blocked */ }
    guard(digest(reading.artifact_payload_sha256) && reading.artifact_payload_sha256 === actualArtifactDigest &&
      reading.artifact_payload_sha256 === observedArtifactDigest &&
      digest(reading.readback_payload_sha256) && reading.readback_payload_sha256 === actualReadbackDigest &&
      observation.manifest_path === reading.manifest_path && observation.snapshot_id === reading.snapshot_id,
      'artifact-payload-digest-mismatch',readbackLoc + '/artifacts');
    for (const entry of Array.isArray(reading.artifacts) ? reading.artifacts : []) {
      const row = record(entry);
      if (!isKind(row.kind) || !token(row.id)) {guard(false,'artifact-row-invalid',`/${label}/artifacts`); continue;}
      const id = key(row.kind,row.id);
      if (!scope.has(id) || seen.has(id)) {guard(false,'artifact-outside-scope-or-duplicate',`/${label}/artifacts`); continue;}
      seen.add(id);
      if (row.state !== 'observed' || !digest(row.comparison_sha256)) {guard(false,'artifact-observation-incomplete',`/${label}/artifacts/${row.kind}`); continue;}
      const expectedSha256 = row.kind === 'enet' ? row.comparison_sha256 :
        row.kind === 'inventory' ? inventorySha256 : frozen.rows.get(row.id)?.sha256;
      if (row.comparison_sha256 !== expectedSha256) {
        guard(false,'artifact-frozen-binding-mismatch',`/${label}/artifacts/${row.kind}`); continue;
      }
      if (label === 'saved_readback') {baseline.set(id,row.comparison_sha256); counts.saved_observed++;}
      else {
        counts.reopened_observed++;
        if (baseline.get(id) === row.comparison_sha256) counts.matched++;
        else guard(false,'artifact-readback-mismatch',`/${label}/artifacts/${row.kind}`);
      }
    }
    guard(seen.size === scope.size && Array.isArray(reading.artifacts),'artifact-coverage-incomplete',`/${label}/artifacts`);
  }
  return {state: issues.length === 0 ? 'consistent-receipts' as const : 'blocked' as const, issues, counts,
    source_authenticated:false as const, engineering_verified:false as const, authority:'structural-receipt-correlation-only' as const};
}

export type E5EnetSource = Readonly<{context:RevisionRunContext; reader:EnetCaptureReader}>;
export type E5EnetSources = Readonly<Partial<Record<'saved'|'reopened',E5EnetSource>>>;
const enetSides = ['schematic','pcb'] as const;

export function verifyE5InventoryAudit(input:IndependentHostReadbackInput, value:unknown,
    frozenSource?:ReadonlyMap<string,Buffer>, sources?:E5EnetSources):boolean {
  return verifyE5InventoryEndpointsAudit(input,value,frozenSource) &&
    verifyE5DualEnetReadback(input,sources,frozenSource).state === 'consistent-dual-enet';
}

/** Offline check of the current capture shape, with no host authority. */
export function inspectE5EnetDocumentScope(manifestJson:string) {
  try {
    const profile = record(record(parseEnvelope('{"ok":true,"value":'+manifestJson+'}')).profile);
    const sheets = Object.entries(record(profile.sheets)), pcbs = Object.entries(record(profile.pcbs));
    if (sheets.length !== 1 || pcbs.length !== 1)
      return {state:'blocked',code:'enet-document-scope-unsupported'} as const;
    const [sheetId,sheet] = sheets[0]!, [pcbId,pcb] = pcbs[0]!;
    const parentId = record(sheet).schematic_uuid;
    const boardId = record(pcb).board;
    if (sheetId === pcbId || !token(parentId) || !token(boardId) ||
        !Object.hasOwn(record(profile.schematics),parentId) ||
        !Object.hasOwn(record(profile.boards),boardId) || record(record(profile.boards)[boardId]).uuid !== boardId ||
        record(record(profile.schematics)[parentId]).board !== boardId)
      return {state:'blocked',code:'enet-board-binding-invalid'} as const;
    const documents:Record<EnetSide,string> = {schematic:sheetId,pcb:pcbId};
    return {state:'supported-shape',documents} as const;
  } catch { return {state:'blocked',code:'enet-evidence-unreadable'} as const; }
}

/** Evidence is supplied independently of the JSON receipt; never resolve its file locators. */
export function verifyE5DualEnetReadback(input:IndependentHostReadbackInput, sources?:E5EnetSources,
    frozenSource?:ReadonlyMap<string,Buffer>) {
  const limits = {source_authenticated:false, engineering_verified:false, revision_authority_verified:false} as const;
  const blocked = (code:string, locator:string) => ({...limits,state:'blocked' as const,issues:[{code,locator}]});
  let locator = '/freeze/snapshot';
  try {
    if (verifyIndependentHostReadback(input,frozenSource).state !== 'consistent-receipts')
      return blocked('enet-structural-receipts-invalid',locator);
    const scope = inspectE5EnetDocumentScope(input.frozen_manifest_json);
    if (scope.state === 'blocked') return blocked(scope.code,locator);
    const {documents} = scope;
    const files = new Set<string>(), exports = new Set<string>(), sessions = new Set<string>();
    const baseline = new Map<EnetSide,Buffer>();
    for (const [phase, run, reading] of [
      ['saved',input.first,input.saved_readback], ['reopened',input.second,input.independent_readback],
    ] as const) {
      locator = '/' + (phase === 'saved' ? 'saved_readback' : 'independent_readback') + '/readback_observation/enet_exports';
      const source = sources?.[phase];
      const context = source?.context;
      if (!context || context.run_id !== run.run_id || context.snapshot_id !== input.freeze.snapshot.id ||
          !token(context.project_uuid) || !token(context.host_session_id) || sessions.has(context.host_session_id) ||
          context.schematic_document_uuid !== documents.schematic || context.pcb_document_uuid !== documents.pcb)
        return blocked('enet-run-context-invalid',locator);
      sessions.add(context.host_session_id);
      const seals = record(record(reading.readback_observation).enet_exports);
      if (Object.keys(seals).length !== 2 || enetSides.some(side => !Object.hasOwn(seals,side)))
        return blocked('enet-pair-incomplete',locator);
      const pairLocator = locator;
      for (const side of enetSides) {
        locator = pairLocator + '/' + side;
        const seal = record(seals[side]);
        const capture = source.reader.read(side,{...context});
        if (!capture || !token(capture.locator) || !token(capture.export_id) || !token(capture.file_identity) ||
            capture.run_id !== run.run_id || capture.host_session_id !== context.host_session_id ||
            capture.document_uuid !== documents[side] || seal.document_uuid !== capture.document_uuid ||
            seal.export_id !== capture.export_id || seal.file_identity !== capture.file_identity ||
            files.has(capture.file_identity) || exports.has(capture.export_id) ||
            !(capture.bytes instanceof Uint8Array) || capture.bytes.byteLength < 1 ||
            capture.bytes.byteLength > ENET_V2_MAX_BYTES || seal.bytes !== capture.bytes.byteLength)
          return blocked('enet-capture-binding-invalid',locator);
        const bytes = Buffer.from(capture.bytes);
        if (seal.sha256 !== createHash('sha256').update(bytes).digest('hex'))
          return blocked('enet-capture-digest-mismatch',locator);
        const text = new TextDecoder('utf-8',{fatal:true}).decode(bytes);
        if (record(JSON.parse(text)).projectId !== context.project_uuid)
          return blocked('enet-project-identity-mismatch',locator);
        const comparison = comparePublishedEnet(baseline.get(side) ?? bytes,bytes);
        if (comparison.status !== 'matching-projection') return blocked('enet-endpoint-projection-unverified',locator);
        if (!comparison.summary?.matching_nonempty_net_endpoints) return blocked('enet-nonempty-net-endpoints-missing',locator);
        files.add(capture.file_identity);
        exports.add(capture.export_id);
        if (phase === 'saved') baseline.set(side,bytes);
      }
    }
    return {...limits,state:'consistent-dual-enet' as const,issues:[],captures_verified:4,same_side_projections_matched:2};
  } catch { return blocked('enet-evidence-unreadable',locator); }
}
