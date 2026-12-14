/** Fixed typed API sequence: opens one existing page; never changes design data. */
type Api = {
  dmt_Project: {getCurrentProjectInfo(): Promise<any>; getReadyState(uuid: string): Promise<unknown>};
  dmt_EditorControl: {openDocument(uuid: string): Promise<unknown>; waitForDocumentReady(uuid: string, timeout: number): Promise<unknown>};
  dmt_SelectControl: {getCurrentDocumentInfo(): Promise<any>};
  sch_PrimitiveComponent: {getAll(type: string, allPages: boolean): Promise<unknown>};
  sch_Netlist: {getNetlist(type: string): Promise<unknown>};
};
export async function readOwnedPage(api: Api, request: {project_uuid: string; page_uuid: string}, options: {allowEmpty?: boolean; archiveContextOnly?: boolean} = {}) {
  if(Object.keys(options).some(k=>!['allowEmpty','archiveContextOnly'].includes(k)) || (options.allowEmpty!==undefined&&typeof options.allowEmpty!=='boolean') || (options.archiveContextOnly!==undefined&&typeof options.archiveContextOnly!=='boolean') || (options.archiveContextOnly&&options.allowEmpty!==undefined))
    throw new Error('Invalid empty page read option');
  const copy = (v: any): any => {
    if (v === undefined) throw new Error('Missing API result');
    return JSON.parse(JSON.stringify(v));
  };
  const identity = (v: unknown): v is string => typeof v === 'string' && v.length >= 16 && v.length <= 64 && !/[^a-f0-9]/.test(v);
  if (!request || !identity(request.project_uuid) || !identity(request.page_uuid))
    throw new Error('Explicit project and page identities required');
  let project = copy(await api.dmt_Project.getCurrentProjectInfo());
  if (project?.uuid !== request.project_uuid || project.itemType !== 'Project' || !Array.isArray(project.data))
    throw new Error('Project identity mismatch');
  // Initial project title may precede tree population. Poll reads, never reopen.
  for (let attempt = 0; attempt < 10; attempt++) {
    if (project.uuid !== request.project_uuid) throw new Error('Project identity changed during tree readiness');
    const matching = project.data.flatMap((b: any) => b.itemType === 'Board' && Array.isArray(b.schematic?.page) ? b.schematic.page : [])
      .filter((p: any) => p.itemType === 'Schematic Page' && p.uuid === request.page_uuid);
    if (matching.length > 0) break;
    if (attempt < 9) {
      await new Promise(resolve => setTimeout(resolve, 200));
      project = copy(await api.dmt_Project.getCurrentProjectInfo());
      if (!Array.isArray(project?.data)) throw new Error('Project tree missing during readiness');
    }
  }
  const pages: string[] = [];
  for (const board of project.data) {
    if (board.itemType === 'Board' && Array.isArray(board.schematic?.page)) {
      for (const page of board.schematic.page) if (page.itemType === 'Schematic Page') pages.push(page.uuid);
    }
  }
  if (pages.filter(id => id === request.page_uuid).length !== 1) throw new Error('Page membership missing or ambiguous');
  if (await api.dmt_Project.getReadyState(request.project_uuid) !== 'ready') throw new Error('Project not ready');
  const tab = await api.dmt_EditorControl.openDocument(request.page_uuid);
  if (typeof tab !== 'string' || !tab) throw new Error('Page open failed; not retried');
  if (await api.dmt_EditorControl.waitForDocumentReady(request.page_uuid, 10000) !== true) throw new Error('Page not ready');
  const check = async () => {
    const p = copy(await api.dmt_Project.getCurrentProjectInfo());
    const d = copy(await api.dmt_SelectControl.getCurrentDocumentInfo());
    if (p.uuid !== request.project_uuid || d.parentProjectUuid !== request.project_uuid || d.uuid !== request.page_uuid || d.tabId !== tab || d.documentType !== 1)
      throw new Error('Active context changed');
    return d;
  };
  if (options.archiveContextOnly) {
    const after = await check();
    return {schema_version: 1, scope: 'archive-context-only', design_write: 'not-run', project, after,
      netlist_scope: 'not-run', engineering_verified: false};
  }
  const sample = async () => {
  const before = await check();
  const components = copy(await api.sch_PrimitiveComponent.getAll('part', false));
  if (!Array.isArray(components) || (components.length === 0 && options.allowEmpty !== true)) throw new Error('Nonempty component inventory required');
  await check();
  const netlist = await api.sch_Netlist.getNetlist('JLCEDA');
  if (typeof netlist !== 'string' || !netlist.trim()) throw new Error('Netlist missing');
  const parsed = JSON.parse(netlist);
  if (!parsed || parsed.projectId !== request.project_uuid || !parsed.components || typeof parsed.components !== 'object' || Array.isArray(parsed.components))
    throw new Error('Netlist project identity or component map missing');
  if(components.length===0&&Object.keys(parsed.components).length!==0)
    throw new Error('Empty page requires explicit empty project netlist');
  const ids = new Set<string>();
  let pins = 0;
  for (const component of components) {
    if (typeof component?.uniqueId !== 'string' || !component.uniqueId || ids.has(component.uniqueId)) throw new Error('Component identity missing or duplicate');
    ids.add(component.uniqueId);
    const entry = parsed.components[component.uniqueId];
    const present = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
    if (!present(component.designator) || !present(component.component?.uuid) ||
        !entry || !present(entry.props?.Designator) || !present(entry.props?.Device) ||
        entry.props.Designator !== component.designator || entry.props.Device !== component.component.uuid ||
        !entry.pinInfoMap || typeof entry.pinInfoMap !== 'object' || Array.isArray(entry.pinInfoMap) || !Object.keys(entry.pinInfoMap).length)
      throw new Error('Netlist component identity or supported pinInfoMap missing');
    for (const [number, pin] of Object.entries(entry.pinInfoMap) as Array<[string, any]>) {
      if (pin?.number !== number || typeof pin.name !== 'string' || typeof pin.net !== 'string') throw new Error('Invalid explicit netlist pin');
      pins++;
    }
  }
  const after = await check();
  return {schema_version: 1, scope: 'one-existing-page-read', design_write: 'not-run', project, before, after, components, netlist,
    selected_component_count: ids.size, selected_pin_count: pins, netlist_scope: 'project-export-selected-page-components-matched', engineering_verified: false};
  };
  const first = await sample();
  const second = await sample();
  const canonical = (v: any): string => {
    if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
    if (v !== null && typeof v === 'object') return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
    return JSON.stringify(v);
  };
  const inventory = (v: typeof first) => [...v.components].sort((a, b) => String(a.uniqueId).localeCompare(String(b.uniqueId)));
  if (canonical(inventory(first)) !== canonical(inventory(second)) || canonical(JSON.parse(first.netlist)) !== canonical(JSON.parse(second.netlist)))
    throw new Error('Inventory or project netlist changed between samples');
  if(first.components.length===0){
    const third=await sample();
    if(canonical(inventory(second))!==canonical(inventory(third))||canonical(JSON.parse(second.netlist))!==canonical(JSON.parse(third.netlist)))
      throw new Error('Empty inventory or project netlist changed between samples');
    return {...third,samples:[first,second,third],stability:'three-consecutive-empty-samples-equal',atomic_snapshot:false};
  }
  return {...second, samples: [first, second], stability: 'two-consecutive-samples-equal', atomic_snapshot: false};
}
