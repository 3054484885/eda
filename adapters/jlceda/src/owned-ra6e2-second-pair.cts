/** Fixed RA6E2 second-pair scope. These checks bind observations; they do not authenticate a design revision. */
import crypto = require('node:crypto');
import {ENET_V2_MAX_BYTES} from './enet-v2.js';

export const RA6E2_SECOND_PAIR = Object.freeze({
  acquisition_revision: '6afb7258e8e46bd636240e8113a48a883f9488f8',
  acquisition_receipt_sha256: 'c700431060ee41967a680f24c7bcde6912cf1292e12ea127261e97f1151a2bbb',
  board_uuid: 'bba5797d971f7fd8',
  schematic_collection_uuid: 'a3f02ae8238916b9',
  schematic_document_uuid: '7981a0a73859af77',
  pcb_document_uuid: '0826ab7fe62d4b7d',
  manifest: Object.freeze({path:'RA6E2.eprj3',bytes:4351,sha256:'a4b1f839d15161699fb45189b556bd2dc7ce4ab0a65726cb2833e0cefaf7222a'}),
  schematic: Object.freeze({path:'sch/Schematic2/P1.esch2',bytes:71593,sha256:'a0c0f029a0d715c8d7082b00fc71b49842cc8b2e27e7ae2a007eacb8809298f9'}),
  pcb: Object.freeze({path:'pcb/PCB3.epcb2',bytes:933639,sha256:'1acde2f870ec1f1be935b5ffb0c300b817afe290c08bf26c2451dc982a90ec7f'}),
});

export type Ra6e2SecondPairSide = 'schematic' | 'pcb';
export type Ra6e2SecondPairActiveTab = Readonly<{uuid:string;project:string;type:1|3;tab:string}>;
const fixed = RA6E2_SECOND_PAIR;
const row = (value: unknown): Record<string,unknown> | null => value !== null && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string,unknown> : null;
const sha256 = (bytes: Uint8Array) => crypto.createHash('sha256').update(bytes).digest('hex');
const validTab = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 256 &&
  value.trim() === value && !/[\u0000-\u001f\u007f]/u.test(value);

/** The caller supplies bytes already read from the isolated copy, using the fixed relative paths above. */
export function assertRa6e2SecondPairSource(bytes: Readonly<{manifest:Uint8Array;schematic:Uint8Array;pcb:Uint8Array}>) {
  for (const key of ['manifest','schematic','pcb'] as const) {
    const value = bytes[key], expected = fixed[key];
    if (!(value instanceof Uint8Array) || value.length !== expected.bytes || sha256(value) !== expected.sha256)
      throw Error(`RA6E2 second pair ${key} byte identity mismatch`);
  }
  const manifest = row(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.manifest)));
  const profile = row(manifest?.profile);
  const board = row(row(profile?.boards)?.[fixed.board_uuid]);
  const collection = row(row(profile?.schematics)?.[fixed.schematic_collection_uuid]);
  const schematic = row(row(profile?.sheets)?.[fixed.schematic_document_uuid]);
  const pcb = row(row(profile?.pcbs)?.[fixed.pcb_document_uuid]);
  if (manifest?.format !== 'folder' || board?.uuid !== fixed.board_uuid || board.title !== 'Board1' ||
      collection?.uuid !== fixed.schematic_collection_uuid || collection.name !== 'Schematic2' || collection.board !== fixed.board_uuid ||
      schematic?.uuid !== fixed.schematic_document_uuid || schematic.title !== 'P1' || schematic.schematic_uuid !== fixed.schematic_collection_uuid ||
      pcb?.uuid !== fixed.pcb_document_uuid || pcb.title !== 'PCB3' || pcb.board !== fixed.board_uuid)
    throw Error('RA6E2 second pair manifest binding mismatch');
  return fixed;
}

/** Validate the current active tab (before/after export). Reject other project, page, board, type, and tab identities. */
export function assertRa6e2SecondPairActiveTab(side: Ra6e2SecondPairSide, project: string,
  observation: unknown, expectedTab?: string): Ra6e2SecondPairActiveTab {
  const active = row(observation);
  if ((side !== 'schematic' && side !== 'pcb') || !/^[a-f0-9]{64}$/u.test(project) || !active)
    throw Error('Invalid RA6E2 second pair active tab input');
  const uuid = side === 'schematic' ? fixed.schematic_document_uuid : fixed.pcb_document_uuid;
  const type = side === 'schematic' ? 1 : 3;
  if (active.project !== project || active.uuid !== uuid || active.type !== type || !validTab(active.tab) ||
      (expectedTab !== undefined && active.tab !== expectedTab)) throw Error('RA6E2 second pair active tab identity mismatch');
  return {uuid,project,type,tab:active.tab};
}

/** Bind the returned SDK file envelope to the active tab. Use sealActiveEnet to validate and seal the bytes. */
export function assertRa6e2SecondPairEnetResponse(side: Ra6e2SecondPairSide, project: string,
  active: unknown, response: unknown): void {
  const expected = assertRa6e2SecondPairActiveTab(side,project,active);
  const report = row(response);
  const size = report?.byte_length;
  if (report?.schema_version !== 1 || report.kind !== 'active-enet-file' || report.side !== side ||
      report.project_uuid !== expected.project || report.document_uuid !== expected.uuid || report.tab_id !== expected.tab ||
      typeof size !== 'number' || !Number.isSafeInteger(size) || size < 1 || size > ENET_V2_MAX_BYTES ||
      typeof report.base64 !== 'string' || report.base64.length !== 4 * Math.ceil(size / 3))
    throw Error('RA6E2 second pair ENET response envelope mismatch');
}
