/** Compose one two-sided scope experiment from independent source controls. */
import {lstatSync,mkdirSync,readdirSync,realpathSync} from 'node:fs';
import {isAbsolute,join,normalize} from 'node:path';
import {prepareDualBoardSourceControls} from './dual-board-source-controls.js';
import {readSealedEnet} from './owned-dual-enet-files.js';
import {capturePinnedEnetScope} from './pinned-enet-scope-capture.js';
import {diagnoseEnetBoardScope} from './enet-board-scope-diagnostic.js';

type Run = Omit<Parameters<typeof capturePinnedEnetScope>[1],'side'>;
type Fixture = Readonly<{
  manifest:Parameters<typeof prepareDualBoardSourceControls>[0];
  files:Parameters<typeof prepareDualBoardSourceControls>[1];
  request:Parameters<typeof prepareDualBoardSourceControls>[2];
  evaluate:Parameters<typeof prepareDualBoardSourceControls>[3];
}>;
type Invoke = Parameters<typeof capturePinnedEnetScope>[3];
const token = (value:unknown):value is string => typeof value==='string' && /^[a-z0-9][a-z0-9-]{0,127}$/iu.test(value);
const samePath = (a:string,b:string) => process.platform==='win32' ? a.toLowerCase()===b.toLowerCase() : a===b;
function folderId(path:string):string {
  const stat=lstatSync(path,{bigint:true});
  if(!stat.isDirectory()||stat.ino===0n||!samePath(realpathSync.native(path),path))
    throw Error('Invalid source-bound scope directory identity');
  return `${stat.dev}:${stat.ino}`;
}

/** Requires a prevalidated pinned invoker and an immutable source collection.
 * Document IDs bind expected endpoint sets to capture requests. The runtime project
 * UUID comes from the caller and is not derived from or authenticated by the folder.
 * No process startup, save, independent reopen, or common-revision proof is performed. */
export async function captureSourceBoundEnetScopes(root:string,run:Run,fixture:Fixture,invoke:Invoke) {
  const identity=structuredClone(run);
  if(typeof identity?.project_uuid!=='string'||!/^[0-9a-f]{64}$/u.test(identity.project_uuid)||
      !token(identity.run_id)||!token(identity.host_session_id)||typeof invoke!=='function')
    throw Error('Invalid source-bound scope run identity');
  if(!isAbsolute(root)||(process.platform==='win32'&&!/^D:[\\/]/iu.test(root)))
    throw Error('Invalid source-bound scope output directory');
  const directory=realpathSync.native(root);
  if(!samePath(directory,normalize(root))||readdirSync(directory).length)
    throw Error('Source-bound scope needs an empty owned directory');
  const anchor=folderId(directory);
  // Establish both source controls before reserving outputs or invoking the host.
  const controls=prepareDualBoardSourceControls(fixture.manifest,fixture.files,fixture.request,fixture.evaluate);
  if(folderId(directory)!==anchor||readdirSync(directory).length) throw Error('Source-bound scope directory changed');
  const paths={schematic:join(directory,'schematic'),pcb:join(directory,'pcb')};
  mkdirSync(paths.schematic);
  mkdirSync(paths.pcb);
  const identities={schematic:folderId(paths.schematic),pcb:folderId(paths.pcb)};
  const assertFolders=()=>{
    if(folderId(directory)!==anchor||folderId(paths.schematic)!==identities.schematic||folderId(paths.pcb)!==identities.pcb)
      throw Error('Source-bound scope directory changed');
  };
  const seen=new Set<string>();
  const pinned:Invoke=async (script,limits)=>{
    assertFolders();
    const reply=structuredClone(await invoke(script,limits));
    assertFolders();
    const id=reply?.invocation_id;
    if(!token(id)||seen.has(id.toLowerCase())) throw Error('Invalid or repeated source-bound scope invocation');
    seen.add(id.toLowerCase());
    return reply;
  };
  const schematic=await capturePinnedEnetScope(paths.schematic,{...identity,side:'schematic'},controls.schematic,pinned);
  const pcb=await capturePinnedEnetScope(paths.pcb,{...identity,side:'pcb'},controls.pcb,pinned);
  assertFolders();
  // Recheck all raw bytes after the last host response, including the earlier side.
  const finalize=(side:'schematic'|'pcb',report:typeof schematic)=>{
    const captures=report.captures.map((event,i)=>({document_uuid:event.document_uuid,
      bytes:readSealedEnet(join(paths[side],i===0?'first':'second'),side,event)}));
    return {...report,capture_root:side,diagnostic:diagnoseEnetBoardScope(controls[side],captures)};
  };
  const reports={schematic:finalize('schematic',schematic),pcb:finalize('pcb',pcb)};
  assertFolders();
  return {schema_version:1 as const,kind:'source-bound-enet-scope-capture' as const,...reports,
    inventory_sha256:controls.inventory_sha256,source_controls:controls,
    source_authenticated:false as const,common_saved_revision_verified:false as const,host_scope_verified:false as const,engineering_verified:false as const};
}
