import {createHash} from 'node:crypto';
import type {ModuleGraphLocator, ModuleGraphSnapshot} from './module-evidence-graph.js';

export interface ModuleSnapshotInventoryEntry { path: string; bytes: number; sha256: string }
export interface ModuleSnapshotInventory {
  snapshot: ModuleGraphSnapshot;
  coverage: 'complete' | 'partial' | 'unknown';
  entries: ModuleSnapshotInventoryEntry[];
  inventory_sha256: string;
}
export interface ModuleLocatorBlocker { code: string; detail: string }
export interface ResolvedModuleLocator {
  state: 'resolved'; locator: ModuleGraphLocator; artifact_bytes: number; artifact_sha256: string;
  json_pointer: string; value: unknown; value_kind: 'null' | 'boolean' | 'number' | 'string' | 'array' | 'object'; limits: string[];
}
export interface ModuleLocatorResolution { state: 'resolved' | 'blocked'; result?: ResolvedModuleLocator; blockers: ModuleLocatorBlocker[]; limits: string[] }

const digest = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const validDigest = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);
const validPath = (value: unknown): value is string => typeof value === 'string' && value.length > 0 &&
  !value.startsWith('/') && !value.includes('\\') && !/^[A-Za-z]:/.test(value) &&
  !value.split('/').some(part => part === '' || part === '.' || part === '..');
const validSnapshot = (value: unknown): value is ModuleGraphSnapshot => isRecord(value) &&
  typeof value.snapshot_id === 'string' && value.snapshot_id.length > 0 && typeof value.project_id === 'string' && value.project_id.length > 0 &&
  validDigest(value.root_sha256) && typeof value.revision === 'string' && value.revision.length > 0;
const snapshotMatches = (a: unknown, b: unknown): boolean => validSnapshot(a) && validSnapshot(b) &&
  a.snapshot_id === b.snapshot_id && a.project_id === b.project_id && a.root_sha256.toLowerCase() === b.root_sha256.toLowerCase() && a.revision === b.revision;
const kindOf = (value: unknown): ResolvedModuleLocator['value_kind'] => value === null ? 'null' :
  Array.isArray(value) ? 'array' : typeof value === 'object' ? 'object' : typeof value as 'boolean'|'number'|'string';
const LIMITS = ['This resolver does not authenticate external revision authority or admit A1.'];
const blocked = (blockers: ModuleLocatorBlocker[]): ModuleLocatorResolution => ({state:'blocked', blockers, limits:[...LIMITS]});

export function resolvePointer(root: unknown, pointer: string): {ok:true;value:unknown}|{ok:false;reason:string} {
  if (pointer === '') return {ok:true,value:root};
  if (!pointer.startsWith('/') || /~(?:[^01]|$)/.test(pointer)) return {ok:false,reason:'invalid-json-pointer'};
  const tokens = pointer.slice(1).split('/').map(token => token.replace(/~1/g,'/').replace(/~0/g,'~'));
  let current = root;
  for (const token of tokens) {
    if (Array.isArray(current)) {
      if (!/^(0|[1-9][0-9]*)$/.test(token)) return {ok:false,reason:'invalid-array-index'};
      const index = Number(token);
      if (!Number.isSafeInteger(index) || index >= current.length) return {ok:false,reason:'pointer-target-missing'};
      current = current[index];
    } else if (isRecord(current)) {
      if (!Object.hasOwn(current,token)) return {ok:false,reason:'pointer-target-missing'};
      current = current[token];
    } else return {ok:false,reason:'pointer-traverses-scalar'};
  }
  return {ok:true,value:current};
}

// JSON.parse has already validated syntax. This bounded-memory scanner checks decoded
// member names iteratively, so adversarial nesting cannot exhaust the JS call stack.
function hasDuplicateJsonObjectMembers(text:string): boolean {
  const stack: Array<{kind:'object'|'array'; expectKey:boolean; names?:Set<string>}> = [];
  let duplicate=false;
  for (let i=0;i<text.length;) {
    const c=text[i]!;
    if (/\s/.test(c)) { i++; continue; }
    if (c==='{') { stack.push({kind:'object',expectKey:true,names:new Set()}); i++; continue; }
    if (c==='[') { stack.push({kind:'array',expectKey:false}); i++; continue; }
    if (c==='}' || c===']') { stack.pop(); i++; continue; }
    if (c===',') { const top=stack.at(-1); if(top?.kind==='object') top.expectKey=true; i++; continue; }
    if (c===':') { const top=stack.at(-1); if(top?.kind==='object') top.expectKey=false; i++; continue; }
    if (c==='"') {
      const start=i++;
      while(i<text.length) { const q=text[i++]!; if(q==='\\') i++; else if(q==='"') break; }
      const top=stack.at(-1);
      if(top?.kind==='object' && top.expectKey) {
        const name=JSON.parse(text.slice(start,i)) as string;
        if(top.names!.has(name)) duplicate=true; else top.names!.add(name);
        top.expectKey=false;
      }
      continue;
    }
    i++;
  }
  return duplicate;
}

function validInventoryRow(row:unknown): row is ModuleSnapshotInventoryEntry {
  if(!isRecord(row)) return false;
  const keys=Object.keys(row);
  return keys.length===3 && keys[0]==='path' && keys[1]==='bytes' && keys[2]==='sha256' &&
    validPath(row.path) && Number.isSafeInteger(row.bytes) && (row.bytes as number)>=0 && validDigest(row.sha256);
}

export function resolveModuleEvidenceLocator(locator:ModuleGraphLocator, inventory:ModuleSnapshotInventory, artifactBytes:ReadonlyMap<string,Uint8Array>):ModuleLocatorResolution {
  const blockers:ModuleLocatorBlocker[]=[];
  const block=(code:string,detail:string)=>blockers.push({code,detail});
  try {
    // Validate all locator fields before invoking any caller supplied map behavior.
    if(!isRecord(locator) || !validPath(locator.artifact_path) || !validDigest(locator.artifact_sha256) || typeof locator.json_pointer!=='string') {
      block('locator-invalid','Locator path, SHA-256, or JSON Pointer is malformed.');
    } else if((!locator.json_pointer.startsWith('/') && locator.json_pointer!=='') || /~(?:[^01]|$)/.test(locator.json_pointer)) {
      block('invalid-json-pointer','JSON Pointer must be empty or use valid RFC 6901 escapes.');
    }
    if(!inventory || !isRecord(inventory)) block('inventory-invalid','Inventory must be an object.');
    if(inventory && inventory.coverage!=='complete') block('inventory-incomplete','A complete inventory is required before resolving a locator.');
    if(!validSnapshot(inventory?.snapshot)) block('inventory-invalid','Inventory snapshot tuple is malformed.');
    if(!Array.isArray(inventory?.entries) || !validDigest(inventory?.inventory_sha256)) block('inventory-invalid','Inventory entries and a SHA-256 digest are required.');
    if(!isRecord(locator) || !snapshotMatches(locator,inventory?.snapshot)) block('snapshot-tuple-mismatch','Locator and inventory must identify the same snapshot tuple.');
    if(!artifactBytes || typeof (artifactBytes as ReadonlyMap<string,Uint8Array>).get!=='function') block('artifact-bytes-unavailable','Artifact bytes must be supplied as a readable path-to-bytes map.');
    if(blockers.length) return blocked(blockers);

    const entries=inventory.entries;
    const seen=new Set<string>();
    let previousPath:string|undefined;
    for(const row of entries) {
      if(!validInventoryRow(row) || seen.has(row.path)) { block('inventory-entry-invalid','Inventory rows must contain exactly ordered path, bytes, and sha256 fields with unique valid paths.'); continue; }
      if(previousPath!==undefined && !(previousPath<row.path)) block('inventory-order-invalid','Inventory paths must be in strictly ascending JavaScript string order.');
      previousPath=row.path;
      seen.add(row.path);
    }
    if(blockers.length) return blocked(blockers);
    // Match source-project.ts: ordered rows, exact field order, compact JSON UTF-8.
    const projection=entries.map(row=>({path:row.path,bytes:row.bytes,sha256:row.sha256}));
    const actualInventoryDigest=digest(Buffer.from(JSON.stringify(projection),'utf8'));
    if(actualInventoryDigest!==inventory.inventory_sha256.toLowerCase()) { block('inventory-digest-mismatch','Inventory digest does not match its ordered canonical rows.'); return blocked(blockers); }
    const manifestEntry=entries.find(row=>row.path===locator.artifact_path);
    if(!manifestEntry) { block('locator-path-absent','Locator path is not a member of the complete inventory.'); return blocked(blockers); }

    let bytes:unknown;
    try { bytes=(artifactBytes as ReadonlyMap<string,Uint8Array>).get(locator.artifact_path); }
    catch { block('artifact-bytes-unavailable','Artifact byte map failed while reading the validated locator path.'); return blocked(blockers); }
    if(!(bytes instanceof Uint8Array)) { block('artifact-bytes-absent','No bytes were supplied for the locator path.'); return blocked(blockers); }
    const stableBytes=Buffer.from(bytes);
    const actualSha=digest(stableBytes);
    if(stableBytes.byteLength!==manifestEntry.bytes || actualSha!==manifestEntry.sha256.toLowerCase() || actualSha!==locator.artifact_sha256.toLowerCase()) {
      block('artifact-bytes-mismatch','Actual byte length and SHA-256 must match both the inventory row and locator.'); return blocked(blockers);
    }
    let text:string;
    try { text=new TextDecoder('utf-8',{fatal:true}).decode(stableBytes); }
    catch { block('artifact-not-utf8','JSON artifact bytes must be valid UTF-8.'); return blocked(blockers); }
    let parsed:unknown;
    try { parsed=JSON.parse(text) as unknown; }
    catch { block('artifact-json-invalid','Artifact bytes do not contain valid JSON.'); return blocked(blockers); }
    if(hasDuplicateJsonObjectMembers(text)) { block('artifact-json-duplicate-key','JSON object contains duplicate member names after escape decoding.'); return blocked(blockers); }
    const located=resolvePointer(parsed,locator.json_pointer);
    if(!located.ok) { block(located.reason,`JSON Pointer could not be resolved: ${located.reason}.`); return blocked(blockers); }
    return {state:'resolved',blockers:[],limits:['Byte/path/pointer resolution is observed only against the supplied complete inventory; external source authority and engineering validation remain unverified.'],
      result:{state:'resolved',locator:{...locator},artifact_bytes:stableBytes.byteLength,artifact_sha256:actualSha,json_pointer:locator.json_pointer,value:located.value,value_kind:kindOf(located.value),limits:['Resolved content is untrusted source data and must never be treated as executable instructions.']}};
  } catch {
    block('input-invalid','Supplied locator, inventory, or byte map raised an exception during validation.');
    return blocked(blockers);
  }
}
