/** Exact source inventory and page selection for the isolated read-only route. */
import {createHash} from 'node:crypto';
import {deriveScopedMultiunitSource} from './scoped-multiunit-source.js';
import {observeProjectDiagnosticPcb, observeProjectReadOnly} from './source-project.js';
import type {DiagnosticPcbFile} from './project-inventory.js';

type PageRequest={board_uuid:string; page_uuid:string; inventory_sha256:string; multiunit?:true};
type ProjectReport=Pick<ReturnType<typeof observeProjectReadOnly>,'inventory'|'bindings'|'manifest'|'excluded_design_files'>;

export function selectPage(report:ProjectReport, request:PageRequest) {
  if(!/^[a-f0-9]{16,64}$/.test(request.board_uuid)||! /^[a-f0-9]{16,64}$/.test(request.page_uuid)||
    !/^[a-f0-9]{64}$/.test(request.inventory_sha256)) throw new Error('Explicit scoped board/page and source inventory digest required');

  // The source observer orders by exact relative path and emits fixed field order.
  const inventory_sha256=createHash('sha256').update(JSON.stringify(report.inventory),'utf8').digest('hex');
  if(inventory_sha256!==request.inventory_sha256) throw new Error('Scoped source inventory digest mismatch');
  const bindings=report.bindings.filter(b=>b.doc_type==='SCH_PAGE'&&b.uuid===request.page_uuid);
  const selected=bindings[0];
  if(bindings.length!==1||!selected||selected.board!==request.board_uuid||!selected.parent) throw new Error('Scoped source page does not belong to requested board');
  const profile=report.manifest.profile as Record<string,unknown>;
  const boards=profile.boards as Record<string,Record<string,unknown>>;
  const board_title=boards[request.board_uuid]?.title;
  if(typeof board_title!=='string'||!board_title.trim()||board_title.length>512||/[\x00-\x1f\x7f]/.test(board_title))
    throw new Error('Scoped source board title missing or invalid');
  const identity=request.multiunit===true ? {
    contract:'scoped-multiunit-page-read-v1' as const, inventory_sha256, page_sha256:selected.observation.source.sha256,
    board_uuid:request.board_uuid, schematic_uuid:selected.parent, page_uuid:request.page_uuid, path:selected.path,
    groups:deriveScopedMultiunitSource(selected),
  } : undefined;
  const source_identity=identity ? {...identity,
    source_identity_sha256:createHash('sha256').update(JSON.stringify(identity),'utf8').digest('hex')} : undefined;
  return {schema_version:1,kind:'isolated-scoped-page-preflight', inventory_sha256, inventory:report.inventory,
    selected:{board_uuid:request.board_uuid,page_uuid:request.page_uuid,board_title,schematic_uuid:selected.parent,path:selected.path,
      sha256:selected.observation.source.sha256},excluded_design_files:report.excluded_design_files,
    ...(source_identity ? {source_identity} : {}),
    host_verification:'not-run',engineering_verified:false} as const;
}

export function observeScopedPagePreflight(manifest:string, files:ReadonlyMap<string,Buffer>, request:PageRequest) {
  return selectPage(observeProjectReadOnly(manifest,files),request);
}

/** Scope diagnostics use a separate result kind and cannot produce formal source identity. */
export function observeScopedEnetContextDiagnostic(manifest:string, files:ReadonlyMap<string,Buffer>, request:{
  board_uuid:string; page_uuid:string; second_page_uuid:string; inventory_sha256:string; pcb:DiagnosticPcbFile;
}) {
  const {board_uuid,page_uuid,second_page_uuid,inventory_sha256,pcb}=request;
  if(page_uuid===second_page_uuid||Object.hasOwn(request,'multiunit')) throw new Error('Diagnostic requires two distinct same-board pages');
  const report=observeProjectDiagnosticPcb(manifest,files,pcb);
  if(report.diagnostic_pcb.board!==board_uuid) throw new Error('Diagnostic PCB does not belong to requested board');
  const observe=(id:string)=>({...selectPage(report,{board_uuid,page_uuid:id,inventory_sha256}),
    kind:'isolated-scoped-enet-context-preflight' as const,diagnostic_pcb:report.diagnostic_pcb});
  return {first:observe(page_uuid),second:observe(second_page_uuid)};
}
