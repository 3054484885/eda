import type {observeProjectReadOnly} from './source-project.js';
import type {SourceAtom, SourceDocument} from './source-snapshot.js';

type SourceBinding = ReturnType<typeof observeProjectReadOnly>['bindings'][number];
export type ScopedMultiunitSource = {
  unique_id: string;
  designator: string;
  device: string;
  symbol: string;
  units: {primitive_id: string; part_id: string; pins: {source_pin_id: string; number: string; name: string}[]}[];
};

type JsonObject = Record<string, unknown>;
const object = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
const valid = (v: unknown): v is string => typeof v === 'string' && v.length <= 512 && v.trim().length > 0 && !/[\x00-\x1f\x7f]/.test(v);
const uuid = (v: unknown): v is string => typeof v === 'string' && v.length >= 16 && v.length <= 64 && !/[^a-f0-9]/.test(v);
const order = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

function activeById(document: SourceDocument): Map<string, SourceAtom> {
  const active = new Map<string, SourceAtom>();
  for (const row of document.atoms) if (!row.deleted) {
    if (active.has(row.id) || !row.data) throw new Error('Ambiguous active source atom');
    active.set(row.id, row);
  }
  return active;
}
function append<T>(map: Map<string, T[]>, key: string, value: T) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}
function indexAttributes(atoms: Map<string, SourceAtom>) {
  const index = new Map<string, SourceAtom[]>();
  for (const row of atoms.values()) if (row.type === 'ATTR' && typeof row.data?.parentId === 'string')
    append(index, row.data.parentId, row);
  return index;
}
function attr(rows: SourceAtom[], key: string, required: boolean): SourceAtom | undefined {
  const claims = rows.filter(row => row.data?.key === key);
  if ((!claims.length && required) || claims.length > 1 || (claims[0] && !valid(claims[0].data?.value)))
    throw new Error(`Missing, invalid or ambiguous source ${key} attribute`);
  return claims[0];
}

/** Derive only complete, same-page multi-unit source witnesses; no host, ENET, or electrical claim. */
export function deriveScopedMultiunitSource(binding: SourceBinding): ScopedMultiunitSource[] {
  if (binding.doc_type !== 'SCH_PAGE' || !uuid(binding.uuid) || !uuid(binding.board) || !uuid(binding.parent))
    throw new Error('Selected source page binding required');
  const documents = new Map<string, SourceDocument>();
  for (const doc of binding.observation.documents) {
    if (documents.has(doc.uuid)) throw new Error('Ambiguous embedded document identity');
    documents.set(doc.uuid, doc);
  }
  const page = documents.get(binding.uuid);
  if (!page || page.doc_type !== 'SCH_PAGE') throw new Error('Selected source page document does not match binding');
  const pageAtoms = activeById(page);
  const pageAttrs = indexAttributes(pageAtoms);
  const components = new Map<string, {row: SourceAtom; attrs: SourceAtom[]}[]>();
  const designatorOwners = new Map<string, Set<string>>();
  for (const row of pageAtoms.values()) if (row.type === 'COMPONENT') {
    const attrs = pageAttrs.get(row.id) ?? [];
    const inline = row.data?.attrs;
    const fields = ['Unique ID', 'Designator', 'Device', 'Symbol'];
    // This subset requires separate ATTR rows as identity authority. Inline
    // claims are checked for disagreement, never used to fill missing rows.
    if (object(inline)) for (const key of fields) if (Object.hasOwn(inline, key)) {
      const claim = attr(attrs, key, true);
      if (inline[key] !== claim?.data?.value) throw new Error(`Conflicting inline ${key} attribute`);
    }
    const hasDesignator = attrs.some(a => a.data?.key === 'Designator');
    const uid = attr(attrs, 'Unique ID', hasDesignator)?.data?.value;
    // Page symbols with neither identity field are outside the witness. This
    // includes observed passive diagram primitives; it is not a physical verdict.
    if (typeof uid !== 'string') continue;
    append(components, uid, {row, attrs});
    for (const claim of attrs) if (claim.data?.key === 'Designator' && valid(claim.data.value)) {
      const owners = designatorOwners.get(claim.data.value) ?? new Set<string>();
      owners.add(uid);
      designatorOwners.set(claim.data.value, owners);
    }
  }
  const deviceSymbols = new Map<string, string>();
  const symbolPins = new Map<string, Map<string, ScopedMultiunitSource['units'][number]['pins']>>();
  const getSymbol = (device: string) => {
    const cached = deviceSymbols.get(device);
    if (cached) return cached;
    const doc = documents.get(device);
    if (!doc || doc.doc_type !== 'DEVICE') throw new Error('Embedded source device required');
    const rows = [...activeById(doc).values()].filter(a => a.type === 'META');
    const meta = rows[0];
    const attrs = meta?.data?.attributes;
    if (rows.length !== 1 || meta?.id !== 'META' || !object(attrs) || !uuid(attrs.Symbol))
      throw new Error('Missing or ambiguous embedded device Symbol binding');
    deviceSymbols.set(device, attrs.Symbol);
    return attrs.Symbol;
  };
  const getParts = (symbol: string) => {
    const cached = symbolPins.get(symbol);
    if (cached) return cached;
    const doc = documents.get(symbol);
    if (!doc || doc.doc_type !== 'SYMBOL') throw new Error('Embedded source symbol required');
    const atoms = activeById(doc);
    const attrs = indexAttributes(atoms);
    const parts = new Map<string, ScopedMultiunitSource['units'][number]['pins']>();
    for (const row of atoms.values()) if (row.type === 'PART') {
      if (!valid(row.id)) throw new Error('Invalid source PART identity');
      parts.set(row.id, []);
    }
    const physicalNumbers = new Set<string>();
    for (const row of atoms.values()) if (row.type === 'PIN') {
      const part = row.data?.partId;
      const bucket = typeof part === 'string' ? parts.get(part) : undefined;
      if (!bucket || !valid(row.id)) throw new Error('Missing source PIN part or atom identity');
      const claims = attrs.get(row.id) ?? [];
      const n = attr(claims, 'Pin Number', true)?.data;
      const s = attr(claims, 'Pin Name', true)?.data;
      if (!n || !s || n.partId !== part || s.partId !== part || !valid(n.value) || !valid(s.value))
        throw new Error('Pin attributes do not belong to the declared source part');
      if (physicalNumbers.has(n.value)) throw new Error('Duplicate physical pin number in embedded symbol');
      physicalNumbers.add(n.value);
      bucket.push({source_pin_id: row.id, number: n.value, name: s.value});
    }
    if (parts.size < 2 || [...parts.values()].some(pins => !pins.length))
      throw new Error('Source symbol needs multiple declared parts with complete pin evidence');
    for (const pins of parts.values()) pins.sort((a,b) => order(a.source_pin_id, b.source_pin_id));
    symbolPins.set(symbol, parts);
    return parts;
  };
  const witnesses: ScopedMultiunitSource[] = [];
  for (const [unique_id, group] of components) {
    if (group.length < 2) continue;
    let identity: Pick<ScopedMultiunitSource, 'designator' | 'device' | 'symbol'> | undefined;
    const units: ScopedMultiunitSource['units'] = [];
    const seenParts = new Set<string>();
    for (const {row, attrs} of group) {
      const designator = attr(attrs, 'Designator', true)?.data?.value;
      const device = attr(attrs, 'Device', true)?.data?.value;
      const claimedSymbol = attr(attrs, 'Symbol', false)?.data?.value;
      const part = row.data?.partId;
      if (!valid(designator) || !uuid(device) || !valid(part) || !valid(row.id))
        throw new Error('Incomplete multi-unit component identity');
      if (designatorOwners.get(designator)?.size !== 1)
        throw new Error('Conflicting Unique ID claims for multi-unit designator');
      const symbol = getSymbol(device);
      if ((claimedSymbol !== undefined && claimedSymbol !== symbol) ||
        (identity && (identity.designator !== designator || identity.device !== device || identity.symbol !== symbol)))
        throw new Error('Conflicting multi-unit designator, device or Symbol claims');
      identity = {designator, device, symbol};
      const pins = getParts(symbol).get(part);
      if (!pins || seenParts.has(part)) throw new Error('Missing or duplicate source unit part');
      seenParts.add(part);
      units.push({primitive_id: row.id, part_id: part, pins: pins.map(pin => ({...pin}))});
    }
    if (!identity || seenParts.size !== getParts(identity.symbol).size)
      throw new Error('Incomplete selected-page source unit coverage');
    units.sort((a,b) => order(a.primitive_id, b.primitive_id));
    witnesses.push({unique_id, ...identity, units});
  }
  return witnesses.sort((a,b) => order(a.unique_id, b.unique_id));
}
