/** Fixed RA6E2 second-pair scope. These checks bind observations; they do not authenticate a design revision. */
import crypto = require('node:crypto');
import fs = require('node:fs');
import path = require('node:path');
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

const schematic1Control = Object.freeze({
  side:'schematic', uuid:'e6a2528e624140759706b28dea1a71e6', board_uuid:'0d6fdceced7bb345',
  collection_uuid:'cb80613e63c347e58ccbc447b4a65b2a', board_title:'地奇星RA6E2', collection_name:'Schematic1',
  source:Object.freeze({path:'sch/Schematic1/P1.esch2',bytes:1238050,sha256:'ecb4666f49c29286117ddb1d373ccae57e73bc3872a2a91a4a5236a2de0cce05'}),
} as const);
const pcb3Control = Object.freeze({
  side:'pcb', uuid:RA6E2_SECOND_PAIR.pcb_document_uuid, board_uuid:RA6E2_SECOND_PAIR.board_uuid,
  board_title:'Board1', source:RA6E2_SECOND_PAIR.pcb,
} as const);
const pcb2Control = Object.freeze({
  side:'pcb', uuid:'ea7c232c881335e0', board_uuid:'0d6fdceced7bb345', board_title:'地奇星RA6E2', pcb_title:'PCB2',
  manifest:Object.freeze({path:'RA6E2-UI-Reopen.eprj3',bytes:4563,sha256:'d3e28d2767293e7309f7768d3ac3e7eaf61640752782f1fb8b6f73d2eee3f39a'}),
  source:Object.freeze({path:'pcb/PCB2.epcb2',bytes:1058915,sha256:'fd1104389f09c0edb541475cbee62b15261ee6513e877418023ee1bdc0661e03'}),
} as const);
const singleControls = Object.freeze({'ra6e2-single-pcb3-enet':pcb3Control,'ra6e2-single-pcb2-enet':pcb2Control,'ra6e2-single-schematic1-p1-enet':schematic1Control});
export type Ra6e2SingleControlOperation = keyof typeof singleControls;
export function getRa6e2SingleControl(operation: unknown) {
  return operation === 'ra6e2-single-pcb3-enet' || operation === 'ra6e2-single-pcb2-enet' || operation === 'ra6e2-single-schematic1-p1-enet'
    ? singleControls[operation] : undefined;
}

export type Ra6e2SecondPairSide = 'schematic' | 'pcb';
export type Ra6e2SecondPairActiveTab = Readonly<{uuid:string;project:string;type:1|3;tab:string}>;
const fixed = RA6E2_SECOND_PAIR;
const row = (value: unknown): Record<string,unknown> | null => value !== null && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string,unknown> : null;
const sha256 = (bytes: Uint8Array) => crypto.createHash('sha256').update(bytes).digest('hex');
const validProject = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
const validTab = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 256 &&
  value.trim() === value && !/[\u0000-\u001f\u007f]/u.test(value);

function assertSourceBytes(name: string, value: Uint8Array, expected: Readonly<{bytes:number;sha256:string}>) {
  if (!(value instanceof Uint8Array) || value.length !== expected.bytes || sha256(value) !== expected.sha256)
    throw Error(`RA6E2 ${name} byte identity mismatch`);
}
function readProfile(manifest: Uint8Array) {
  const parsed = row(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(manifest)));
  if(parsed?.format !== 'folder') throw Error('RA6E2 manifest is not a folder project');
  return row(parsed.profile);
}

export function assertRa6e2SingleControlSource(operation: Ra6e2SingleControlOperation, manifest: Uint8Array, source: Uint8Array) {
  const control = getRa6e2SingleControl(operation);
  if(!control) throw Error('Unknown RA6E2 single ENET control');
  assertSourceBytes('single control manifest',manifest,'manifest' in control ? control.manifest : fixed.manifest);
  assertSourceBytes('single control document',source,control.source);
  const profile = readProfile(manifest), board = row(row(profile?.boards)?.[control.board_uuid]);
  if(board?.uuid !== control.board_uuid || board.title !== control.board_title) throw Error('RA6E2 single control board binding mismatch');
  if(control.side === 'schematic') {
    const collection = row(row(profile?.schematics)?.[control.collection_uuid]), page = row(row(profile?.sheets)?.[control.uuid]);
    if(collection?.uuid !== control.collection_uuid || collection.name !== control.collection_name || collection.board !== control.board_uuid ||
        page?.uuid !== control.uuid || page.title !== 'P1' || page.schematic_uuid !== control.collection_uuid)
      throw Error('RA6E2 single control schematic binding mismatch');
  } else {
    const pcb = row(row(profile?.pcbs)?.[control.uuid]);
    if(pcb?.uuid !== control.uuid || pcb.title !== ('pcb_title' in control ? control.pcb_title : 'PCB3') || pcb.board !== control.board_uuid)
      throw Error('RA6E2 single control PCB binding mismatch');
  }
  return control;
}

/** The caller supplies bytes already read from the isolated copy, using the fixed relative paths above. */
export function assertRa6e2SecondPairSource(bytes: Readonly<{manifest:Uint8Array;schematic:Uint8Array;pcb:Uint8Array}>) {
  for (const key of ['manifest','schematic','pcb'] as const) {
    assertSourceBytes(`second pair ${key}`,bytes[key],fixed[key]);
  }
  const profile = readProfile(bytes.manifest);
  const board = row(row(profile?.boards)?.[fixed.board_uuid]);
  const collection = row(row(profile?.schematics)?.[fixed.schematic_collection_uuid]);
  const schematic = row(row(profile?.sheets)?.[fixed.schematic_document_uuid]);
  const pcb = row(row(profile?.pcbs)?.[fixed.pcb_document_uuid]);
  if (board?.uuid !== fixed.board_uuid || board.title !== 'Board1' ||
      collection?.uuid !== fixed.schematic_collection_uuid || collection.name !== 'Schematic2' || collection.board !== fixed.board_uuid ||
      schematic?.uuid !== fixed.schematic_document_uuid || schematic.title !== 'P1' || schematic.schematic_uuid !== fixed.schematic_collection_uuid ||
      pcb?.uuid !== fixed.pcb_document_uuid || pcb.title !== 'PCB3' || pcb.board !== fixed.board_uuid)
    throw Error('RA6E2 second pair manifest binding mismatch');
  return fixed;
}

/** Validate the current active tab (before/after export). */
function assertActiveTab(side: Ra6e2SecondPairSide, uuid: string, project: string,
  observation: unknown, expectedTab?: string): Ra6e2SecondPairActiveTab {
  const active = row(observation);
  if ((side !== 'schematic' && side !== 'pcb') || !validProject(project) || !active)
    throw Error('Invalid RA6E2 active tab input');
  const type = side === 'schematic' ? 1 : 3;
  if (active.project !== project || active.uuid !== uuid || active.type !== type || !validTab(active.tab) ||
      (expectedTab !== undefined && active.tab !== expectedTab)) throw Error('RA6E2 active tab identity mismatch');
  return {uuid,project,type,tab:active.tab};
}
export function assertRa6e2SecondPairActiveTab(side: Ra6e2SecondPairSide, project: string,
  observation: unknown, expectedTab?: string) {
  const uuid = side === 'schematic' ? fixed.schematic_document_uuid : fixed.pcb_document_uuid;
  return assertActiveTab(side,uuid,project,observation,expectedTab);
}
export function assertRa6e2SingleControlActiveTab(operation: Ra6e2SingleControlOperation, project: string,
  observation: unknown, expectedTab?: string) {
  const control = getRa6e2SingleControl(operation);
  if(!control) throw Error('Unknown RA6E2 single ENET control');
  return assertActiveTab(control.side,control.uuid,project,observation,expectedTab);
}

/** Bind the SDK file envelope to a validated active tab. Use sealActiveEnet to validate and seal the bytes. */
function assertEnetEnvelope(side: Ra6e2SecondPairSide, expected: Ra6e2SecondPairActiveTab, response: unknown) {
  const report = row(response), size = report?.byte_length;
  if (report?.schema_version !== 1 || report.kind !== 'active-enet-file' || report.side !== side ||
      report.project_uuid !== expected.project || report.document_uuid !== expected.uuid || report.tab_id !== expected.tab ||
      typeof size !== 'number' || !Number.isSafeInteger(size) || size < 1 || size > ENET_V2_MAX_BYTES ||
      typeof report.base64 !== 'string' || report.base64.length !== 4 * Math.ceil(size / 3))
    throw Error('RA6E2 ENET response envelope mismatch');
}
export function assertRa6e2SecondPairEnetResponse(side: Ra6e2SecondPairSide, project: string, active: unknown, response: unknown) {
  return assertEnetEnvelope(side,assertRa6e2SecondPairActiveTab(side,project,active),response);
}
export function assertRa6e2SingleControlEnetResponse(operation: Ra6e2SingleControlOperation, project: string, active: unknown, response: unknown) {
  const control = getRa6e2SingleControl(operation);
  if(!control) throw Error('Unknown RA6E2 single ENET control');
  return assertEnetEnvelope(control.side,assertRa6e2SingleControlActiveTab(operation,project,active),response);
}

/** Reopen one supervisor-owned ENET after sealing. No empty counterpart or shared revision claim. */
export function assertRa6e2SingleControlSealedFile(operation: Ra6e2SingleControlOperation, root: string,
  expected: Readonly<{run_id:string;host_session_id:string}>, sealed: unknown): void {
  const control = getRa6e2SingleControl(operation), receipt = row(sealed), length = receipt?.byte_length;
  if(!control || receipt?.name !== `${control.side}.enet` || receipt.document_uuid !== control.uuid ||
     receipt.run_id !== expected.run_id || receipt.host_session_id !== expected.host_session_id ||
     typeof receipt.file_identity !== 'string' || !/^\d+:\d+$/u.test(receipt.file_identity) ||
     typeof receipt.sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(receipt.sha256) ||
     typeof length !== 'number' || !Number.isSafeInteger(length) || length < 1 || length > ENET_V2_MAX_BYTES)
    throw Error('RA6E2 single control sealed file receipt mismatch');
  const samePath = (a:string,b:string) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  if(!path.isAbsolute(root) || (process.platform === 'win32' && !/^D:[\\/]/iu.test(root))) throw Error('Invalid single ENET output directory');
  const dir=fs.realpathSync.native(root), anchor=fs.lstatSync(dir,{bigint:true});
  if(!samePath(dir,path.normalize(root)) || !anchor.isDirectory() || anchor.ino === 0n) throw Error('Invalid single ENET output directory');
  const file=path.join(dir,receipt.name), before=fs.lstatSync(file,{bigint:true});
  const identity = (stat:fs.BigIntStats) => `${stat.dev}:${stat.ino}`;
  const stable = (stat:fs.BigIntStats) => stat.isFile() && identity(stat) === identity(before) && stat.size === before.size &&
    stat.nlink === before.nlink && stat.mtimeNs === before.mtimeNs && stat.ctimeNs === before.ctimeNs;
  if(!before.isFile() || before.ino === 0n || before.size !== BigInt(length) || identity(before) !== receipt.file_identity ||
      !samePath(fs.realpathSync.native(file),file)) throw Error('RA6E2 single control ENET file identity mismatch');
  const fd=fs.openSync(file,'r');
  try {
    if(!stable(fs.fstatSync(fd,{bigint:true}))) throw Error('RA6E2 single control ENET changed during open');
    const bytes=Buffer.alloc(length);
    for(let offset=0;offset<length;) {
      const count=fs.readSync(fd,bytes,offset,length-offset,offset);
      if(count === 0) throw Error('RA6E2 single control ENET truncated during read');
      offset+=count;
    }
    if(!stable(fs.fstatSync(fd,{bigint:true})) || !stable(fs.lstatSync(file,{bigint:true})) ||
       identity(fs.lstatSync(dir,{bigint:true})) !== identity(anchor) || !samePath(fs.realpathSync.native(root),dir) ||
       sha256(bytes) !== receipt.sha256) throw Error('RA6E2 single control ENET changed during read');
  } finally { fs.closeSync(fd); }
}
