export type ActiveSchematicSaveRequest = {project_uuid: string; schematic_uuid: string; tab_id: string};

/** Request one SDK save of the active schematic. This is not a filesystem receipt. */
export async function saveActiveSchematic(eda: any, request: ActiveSchematicSaveRequest) {
  const id = (v: unknown) => typeof v === 'string' && /^(?:[a-f0-9]{16}|[a-f0-9]{32}|[a-f0-9]{64})$/u.test(v);
  if (!request || Object.keys(request).sort().join(',') !== 'project_uuid,schematic_uuid,tab_id' ||
      !id(request.project_uuid) || !id(request.schematic_uuid) || typeof request.tab_id !== 'string' || !request.tab_id) throw Error('Invalid active schematic save request');
  const {project_uuid, schematic_uuid} = request;
  type Read<T> = {state:'returned'; value:T} | {state:'threw'|'timeout'};
  const call = async <T>(run: () => Promise<T>): Promise<Read<T>> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        Promise.resolve().then(run).then(value => ({state:'returned' as const, value}), () => ({state:'threw' as const})),
        new Promise<Read<T>>(resolve => {timer = setTimeout(() => resolve({state:'timeout'}), 3000);}),
      ]);
    } finally { if (timer !== undefined) clearTimeout(timer); }
  };
  const context = async (tab?: string) => {
    if (typeof eda?.dmt_SelectControl?.getCurrentDocumentInfo !== 'function') return {state:'unavailable' as const, tab_id:null};
    const read = await call<any>(() => eda.dmt_SelectControl.getCurrentDocumentInfo());
    if (read.state !== 'returned') return {state:read.state, tab_id:null};
    const d = read.value;
    if (d?.uuid !== schematic_uuid || d.parentProjectUuid !== project_uuid || d.documentType !== 1 ||
        typeof d.tabId !== 'string' || !d.tabId || d.tabId.length > 256 || d.tabId.trim() !== d.tabId ||
        /[\x00-\x1f\x7f]/u.test(d.tabId) || (tab !== undefined && d.tabId !== tab))
      return {state:'mismatch' as const, tab_id:null};
    return {state:'matched' as const, tab_id:d.tabId as string};
  };
  const header = {schema_version:1 as const, kind:'active-schematic-save' as const, project_uuid, schematic_uuid};
  const before = await context(request.tab_id);
  if (before.state !== 'matched') return {...header, before, after:null, sdk_result:'not-attempted' as const, saved:false};
  if (typeof eda?.sch_Document?.save !== 'function') return {...header, before, after:null, sdk_result:'unavailable' as const, saved:false};
  const returned = await call<unknown>(() => eda.sch_Document.save());
  const sdk_result = returned.state !== 'returned' ? returned.state : returned.value === true ? 'true' :
    returned.value === false ? 'false' : returned.value === undefined ? 'undefined' : 'invalid-type';
  // An unresolved save may still complete; stop without issuing more SDK calls.
  const after = returned.state === 'timeout' ? null : await context(before.tab_id);
  return {...header, before, after, sdk_result, saved:sdk_result === 'true' && after?.state === 'matched'};
}

/** Build fixed renderer code with data-only request serialization. */
export function buildActiveSchematicSaveScript(request: ActiveSchematicSaveRequest) {
  const args = JSON.stringify(request).replace(/[\u2028\u2029]/gu, c => `\\u${c.charCodeAt(0).toString(16)}`);
  return `return await (${saveActiveSchematic.toString()})(eda, ${args});`;
}
