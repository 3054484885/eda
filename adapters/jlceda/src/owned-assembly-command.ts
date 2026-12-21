/** Fixed compiled command factory. JSON input is data, never caller-provided code. */
import {readOwnedPage} from './owned-page-read.cjs';
import {requireFolderPersistSnapshot} from './folder-persist-snapshot.cjs';
import {placeOwnedSourceComponents, verifyOwnedSourcePlacement} from './owned-source-place.cjs';
import {runOwnedSourceAssembly} from './owned-source-assembly.cjs';
import {runOwnedSourceConnection} from './owned-source-workflow.cjs';
import {connectOwnedSourcePins, verifyOwnedSourceConnection} from './owned-source-connect.cjs';
import {planOwnedSourceModule, resolveOwnedExistingComponents, resolveOwnedBoundaryBindings, verifyOwnedBoundaryRoutePins} from './owned-module-plan.cjs';
import {verifyOwnedModuleConnections} from './owned-module-verify.cjs';
import {prepareModuleSourcePlan} from './module-source-plan.js';
import {validateLibraryImportRequest, runOwnedLibraryImport, verifyLibraryImportObservation} from './owned-library-import.cjs';

const object = (v: unknown): v is Record<string, any> => v !== null && typeof v === 'object' && !Array.isArray(v);
export function validateAssemblyRequest(value: unknown, page: {project_uuid: string; page_uuid: string}) {
  if (object(value) && value.kind === 'owned-library-file-placement-request') return validateLibraryImportRequest(value, page);
  // Roundtrip rejects JSON-incompatible request values before emitting executable text.
  const json = JSON.stringify(value);
  if (typeof json !== 'string' || Buffer.byteLength(json) > 1048576) throw Error('Assembly JSON exceeds request limit');
  const request: unknown = JSON.parse(json);
  const keys = (v: Record<string, any>, allowed: string[]) => Object.keys(v).every(k => allowed.includes(k));
  if (!object(request) || !keys(request, ['schema_version', 'kind', 'page', 'module']) || request.schema_version !== 1 ||
      request.kind !== 'owned-source-module-assembly-request' || !object(request.page) ||
      !keys(request.page, ['project_uuid', 'page_uuid']) || !/^[a-f0-9]{64}$/.test(page.project_uuid) ||
      !/^[a-f0-9]{16,64}$/.test(page.page_uuid) || request.page.project_uuid !== page.project_uuid || request.page.page_uuid !== page.page_uuid ||
      !object(request.module) || !keys(request.module, ['context', 'placements', 'candidate', 'routes', 'boundaryBindings']) ||
      !object(request.module.context) || !keys(request.module.context, ['projectId', 'pageId', 'schematicName', 'pageName']) ||
      request.module.context.projectId !== page.project_uuid || request.module.context.pageId !== page.page_uuid ||
      !['schematicName', 'pageName'].every(k => typeof request.module.context[k] === 'string' && request.module.context[k].trim()) ||
      !Array.isArray(request.module.placements) || !request.module.placements.length || request.module.placements.length > 128 ||
      !Array.isArray(request.module.routes) || !request.module.routes.length || request.module.routes.length > 2048 ||
      (request.module.boundaryBindings !== undefined && (!Array.isArray(request.module.boundaryBindings) || request.module.boundaryBindings.length > 128)) ||
      !object(request.module.candidate) || !object(request.module.candidate.connectivity) ||
      request.module.candidate.connectivity.projectId !== page.project_uuid || request.module.candidate.connectivity.documentId !== page.page_uuid)
    throw Error('Invalid fixed assembly request or project identity');
  return request;
}

export function buildOwnedAssemblyCommand(value: unknown, page: {project_uuid: string; page_uuid: string}): string {
  const request = validateAssemblyRequest(value, page);
  if (request.kind === 'owned-library-file-placement-request') return `const read=(${readOwnedPage.toString()});return await (${runOwnedLibraryImport.toString()})(eda,${JSON.stringify(request)},(api,page)=>read(api,page,{allowEmpty:true}),(${verifyLibraryImportObservation.toString()}),(${requireFolderPersistSnapshot.toString()}));`;
  // Only compiled reviewed function bodies become code; all input is a JSON literal.
  return `const request=${JSON.stringify(request)};
const checkPersistSnapshot=(${requireFolderPersistSnapshot.toString()});
const read=(${readOwnedPage.toString()}),prepare=(${prepareModuleSourcePlan.toString()}),resolveBoundary=(${resolveOwnedBoundaryBindings.toString()}),checkRoutes=(${verifyOwnedBoundaryRoutePins.toString()});
return await (${runOwnedSourceAssembly.toString()})(eda,request,{
read,prepare,resolveBoundary,checkRoutes,resolveExisting:(${resolveOwnedExistingComponents.toString()}),place:(api,before,request)=>(${placeOwnedSourceComponents.toString()})(api,before,request,checkPersistSnapshot),verifyPlacement:(${verifyOwnedSourcePlacement.toString()}),
runConnections:async(api,request,read)=>(${runOwnedSourceConnection.toString()})(api,request,{
read,connect:(api,request)=>(${connectOwnedSourcePins.toString()})(api,request,checkPersistSnapshot),verify:(${verifyOwnedSourceConnection.toString()}),
verifyModule:(${verifyOwnedModuleConnections.toString()}),
planModule:async(api,before,module)=>(${planOwnedSourceModule.toString()})(api,before,module,prepare,resolveBoundary,checkRoutes)})});`;
}
