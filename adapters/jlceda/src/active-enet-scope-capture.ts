import {lstatSync,mkdirSync,readdirSync,realpathSync} from 'node:fs';
import {isAbsolute,join,normalize} from 'node:path';
import {buildActiveEnetScript,type ActiveEnetRequest} from './active-enet-export.js';
import {canDistinguishEnetBoardScope,diagnoseEnetBoardScope} from './enet-board-scope-diagnostic.js';
import {readSealedEnet} from './owned-dual-enet-files.js';
import {sealActiveEnet} from './seal-active-enet.js';

type Run = Readonly<Pick<ActiveEnetRequest,'side'|'project_uuid'> & {run_id:string;host_session_id:string}>;
type Controls = Parameters<typeof diagnoseEnetBoardScope>[0];
type ScopeTransport = Readonly<{
  /** Select the requested document and return its observed tab from the pinned host. */
  activate(request: Readonly<ActiveEnetRequest>): Promise<string>;
  /** The pinned transport enforces its response size and timeout before returning. */
  invoke(script:string): Promise<{invocation_id:string;response:unknown}>;
}>;
const pathsEqual = (a:string,b:string) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
const uuid = (v:string) => typeof v === 'string' && /^(?:[a-f0-9]{16}|[a-f0-9]{32}|[a-f0-9]{64})$/u.test(v);
const invocationId = (v:string) => typeof v === 'string' && /^[a-z0-9][a-z0-9-]{0,127}$/iu.test(v);

/** Run only inside an owned experiment with an already verified, pinned transport.
 * No host launch, save, revision claim, retry, or general E5 gate bypass is performed here.
 * On failure a partially populated directory remains evidence and cannot be reused. */
export async function captureActiveEnetScope(root:string, run:Run, controls:Controls, transport:ScopeTransport) {
  const {side,project_uuid,run_id,host_session_id} = run;
  const expected = structuredClone(controls);
  if ((side !== 'schematic' && side !== 'pcb') || !uuid(project_uuid) || !invocationId(run_id) || !invocationId(host_session_id) ||
      !Array.isArray(expected) || expected.some(c => !c || !uuid(c.document_uuid)) ||
      !canDistinguishEnetBoardScope(expected))
    throw Error('Invalid or non-discriminating ENET scope controls');
  if (!isAbsolute(root) || (process.platform === 'win32' && !/^D:[\\/]/iu.test(root))) throw Error('Invalid ENET scope output directory');
  const directory = realpathSync.native(root);
  if (!pathsEqual(directory,normalize(root)) || readdirSync(directory).length !== 0) throw Error('ENET scope needs an empty owned directory');
  const folderIdentity = (path:string) => {
    const s = lstatSync(path,{bigint:true});
    if (!s.isDirectory() || s.ino === 0n || !pathsEqual(realpathSync.native(path),path)) throw Error('Invalid ENET scope directory identity');
    return `${s.dev}:${s.ino}`;
  };
  const rootId = folderIdentity(directory);
  const slots = (['first','second'] as const).map(name => {
    const path = join(directory,name);
    mkdirSync(path);
    return {name,path,id:folderIdentity(path)};
  });
  const assertFolders = () => {
    if (folderIdentity(directory) !== rootId || slots.some(slot => folderIdentity(slot.path) !== slot.id))
      throw Error('ENET scope output directory changed');
  };
  const seen = new Set<string>();
  const captures: Array<ReturnType<typeof sealActiveEnet> & {relative_path:string;tab_id:string}> = [];
  for (const [i,control] of expected.entries()) {
    const slot = slots[i]!;
    const request = Object.freeze({side,project_uuid,document_uuid:control.document_uuid});
    assertFolders();
    const tab = await transport.activate(request);
    if (typeof tab !== 'string' || !tab || tab.length > 256 || tab.trim() !== tab || /[\x00-\x1f\x7f]/u.test(tab))
      throw Error('Invalid ENET scope active tab');
    assertFolders();
    const capture = await transport.invoke(buildActiveEnetScript({...request,expected_tab_id:tab}));
    const {invocation_id,response} = structuredClone(capture);
    if (!invocationId(invocation_id) || seen.has(invocation_id.toLowerCase())) throw Error('Invalid or repeated ENET scope invocation');
    seen.add(invocation_id.toLowerCase());
    if ((response as {tab_id?:unknown} | null)?.tab_id !== tab) throw Error('ENET scope active tab mismatch');
    assertFolders();
    const event = sealActiveEnet(slot.path, request, {run_id,host_session_id,invocation_id}, response);
    captures.push({...event,tab_id:tab,relative_path:`${slot.name}/${event.name}`});
  }
  assertFolders();
  const samples = captures.map((event,i) => ({document_uuid:event.document_uuid,bytes:readSealedEnet(slots[i]!.path,side,event)}));
  assertFolders();
  return {schema_version:1 as const,kind:'active-enet-scope-capture' as const,side,project_uuid,run_id,host_session_id,captures,
    diagnostic:diagnoseEnetBoardScope(expected,samples)};
}
