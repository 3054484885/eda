import { createHash } from 'node:crypto';
import { closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { ENET_V2_MAX_BYTES, normalizeEnetV2 } from './enet-v2.js';
import type { BigIntStats } from 'node:fs';
import { isAbsolute, join, normalize } from 'node:path';
import type { EnetCaptureReader, EnetSide, RevisionRunContext } from './independent-revision-witness-verifier.js';

const sides = ['schematic', 'pcb'] as const;
const maxFileBytes = ENET_V2_MAX_BYTES;
const fileName = /^[\p{L}\p{N}][\p{L}\p{N} _().-]{0,105}\.enet$/iu;
const identity = (s: BigIntStats) => `${s.dev}:${s.ino}`;
const samePath = (a: string, b: string) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
const unchanged = (a: BigIntStats, b: BigIntStats) => b.isFile() && identity(a) === identity(b) && a.size === b.size &&
  a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs && a.nlink === b.nlink;

/** Read only direct entries preselected by the supervisor in a closed run directory. */
function readOwnedEnetEntries(root: string, entries: readonly {side:EnetSide;name:string}[]) {
  if (!isAbsolute(root) || (process.platform === 'win32' && !/^D:[\\/]/i.test(root))) throw Error('Invalid owned ENET directory');
  const directory = realpathSync.native(root);
  const anchor = lstatSync(directory, {bigint: true});
  if (!samePath(directory, normalize(root)) || !anchor.isDirectory() || anchor.ino === 0n) throw Error('Invalid owned ENET directory');
  const files = entries.map(entry => entry.name);
  if (files.some(name => typeof name !== 'string' || !fileName.test(name) || /^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?:[ .]|$)/i.test(name)) ||
      (files.length === 2 && samePath(files[0]!, files[1]!))) throw Error('Distinct direct ENET names required');
  const opened: Array<{side: EnetSide; name: string; path: string; fd: number; initial: BigIntStats}> = [];
  try {
    for (const {side,name} of entries) {
      const path = join(directory, name);
      const before = lstatSync(path, {bigint: true});
      if (!before.isFile() || before.ino === 0n || before.size < 1n || before.size > BigInt(maxFileBytes) ||
          !samePath(realpathSync.native(path), path)) throw Error('Invalid owned ENET input file');
      const fd = openSync(path, 'r');
      opened.push({side, name, path, fd, initial: before});
      if (!unchanged(before, fstatSync(fd, {bigint: true}))) throw Error('Owned ENET changed during open');
    }
    if (opened.length === 2 && identity(opened[0]!.initial) === identity(opened[1]!.initial)) throw Error('ENET inputs identify the same file');
    const output = opened.map(({side, name, fd, initial}) => {
      const bytes = Buffer.alloc(Number(initial.size));
      for (let offset = 0; offset < bytes.length;) {
        const size = readSync(fd, bytes, offset, bytes.length - offset, offset);
        if (size === 0) throw Error('Owned ENET truncated during read');
        offset += size;
      }
      return {side, locator: name, file_identity: identity(initial), bytes};
    });
    if (identity(lstatSync(directory, {bigint: true})) !== identity(anchor) || !samePath(realpathSync.native(root), directory))
      throw Error('Owned ENET directory changed during read');
    for (const {path, fd, initial} of opened) {
      if (!unchanged(initial, fstatSync(fd, {bigint: true})) || !unchanged(initial, lstatSync(path, {bigint: true})))
        throw Error('Owned ENET changed during read');
    }
    return output;
  } finally {
    for (const file of opened) closeSync(file.fd);
  }
}

export function readOwnedEnetPair(root: string, names: Readonly<Record<EnetSide, string>>) {
  return readOwnedEnetEntries(root,sides.map(side => ({side,name:names[side]})));
}

/** Check that a direct sealed entry still has the captured identity and bytes. */
export function readSealedEnet(root:string, side:EnetSide, event:ExportEvent) {
  const [file] = readOwnedEnetEntries(root,[{side,name:event.name}]);
  if (!file || event.file_identity !== file.file_identity || event.byte_length !== file.bytes.length ||
      event.sha256 !== createHash('sha256').update(file.bytes).digest('hex')) throw Error('Sealed ENET no longer matches its capture');
  return file.bytes;
}

type ExportEvent = Readonly<{name: string; export_id: string; run_id: string; host_session_id: string; document_uuid: string; file_identity: string; byte_length: number; sha256: string}>;

/** The supervisor must seal each file on export completion. Re-reading it cannot prove event provenance. */
export function createOwnedEnetCaptureReader(root: string, events: Readonly<Record<EnetSide, ExportEvent>>): EnetCaptureReader {
  const metadata = {schematic: {...events.schematic}, pcb: {...events.pcb}};
  const captures = readOwnedEnetPair(root, {schematic: metadata.schematic.name, pcb: metadata.pcb.name});
  const projectIds = captures.map(file => {
    const text = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(file.bytes);
    const normalized = normalizeEnetV2(text);
    if (!normalized.graph || normalized.graph.summary.pin_count === 0) throw Error('Owned ENET has no supported endpoint graph');
    const value = JSON.parse(text.replace(/^\uFEFF/, ''));
    if (typeof value.projectId !== 'string' || !value.projectId.trim()) throw Error('Owned ENET lacks project identity');
    return value.projectId as string;
  });
  if (projectIds[0] !== projectIds[1]) throw Error('Owned ENET project identities differ');
  return {read(side: EnetSide, run: RevisionRunContext) {
    const event = metadata[side];
    const file = captures.find(item => item.side === side);
    const doc = side === 'schematic' ? run.schematic_document_uuid : run.pcb_document_uuid;
    if (projectIds[0] !== run.project_uuid || !file || !event?.export_id?.trim() || !event.host_session_id?.trim() || !event.document_uuid?.trim() ||
        event.run_id !== run.run_id || event.host_session_id !== run.host_session_id || event.document_uuid !== doc) return;
    if (event.file_identity !== file.file_identity || event.byte_length !== file.bytes.length ||
        event.sha256 !== createHash('sha256').update(file.bytes).digest('hex')) return;
    return {...event, ...file, bytes: Buffer.from(file.bytes)};
  }};
}
