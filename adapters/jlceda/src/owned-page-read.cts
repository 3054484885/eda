/** Fixed typed API sequence: opens one existing page; never changes design data. */
type Api = {
  dmt_Project: {getCurrentProjectInfo(): Promise<any>; getReadyState(uuid: string): Promise<unknown>};
  dmt_EditorControl: {openDocument(uuid: string): Promise<unknown>; waitForDocumentReady(uuid: string, timeout: number): Promise<unknown>};
  dmt_SelectControl: {getCurrentDocumentInfo(): Promise<any>};
  sch_PrimitiveComponent: {getAll(type: string, allPages: boolean): Promise<unknown>};
  sch_Netlist: {getNetlist(type: string): Promise<unknown>};
};
export async function readOwnedPage(api: Api, request: {project_uuid: string; page_uuid: string; board_uuid?: string; board_title?: string; schematic_uuid?: string}, options: {allowEmpty?: boolean; archiveContextOnly?: boolean} = {}) {
  if(Object.keys(options).some(k=>!['allowEmpty','archiveContextOnly'].includes(k)) || (options.allowEmpty!==undefined&&typeof options.allowEmpty!=='boolean') || (options.archiveContextOnly!==undefined&&typeof options.archiveContextOnly!=='boolean') || (options.archiveContextOnly&&options.allowEmpty!==undefined))
    throw new Error('Invalid empty page read option');
  const copy = (v: any): any => {
    if (v === undefined) throw new Error('Missing API result');
    return JSON.parse(JSON.stringify(v));
  };
  const identity = (v: unknown): v is string => typeof v === 'string' && v.length >= 16 && v.length <= 64 && !/[^a-f0-9]/.test(v);
  if (!request || !identity(request.project_uuid) || !identity(request.page_uuid))
    throw new Error('Explicit project and page identities required');
  const boardUuid = Object.hasOwn(request, 'board_uuid') ? request.board_uuid : undefined;
  if (Object.hasOwn(request, 'board_uuid') && !identity(boardUuid))
    throw new Error('Explicit board identity required for scoped page read');
  const hasManifestContext = Object.hasOwn(request, 'board_title') || Object.hasOwn(request, 'schematic_uuid');
  const boardTitle = request.board_title, schematicUuid = request.schematic_uuid;
  if (hasManifestContext && (boardUuid === undefined || !Object.hasOwn(request, 'board_title') || !Object.hasOwn(request, 'schematic_uuid') ||
      typeof boardTitle !== 'string' || !boardTitle.trim() || /[\x00-\x1f\x7f]/.test(boardTitle) || !identity(schematicUuid)))
    throw new Error('Manifest-bound page read requires exact board title and schematic identity');
  type BoardIdentity = 'host-board-uuid' | 'manifest-bound-host-board-uuid-unavailable';
  let boardIdentity: BoardIdentity | undefined;
  const scopeFields = () => boardUuid === undefined ? {} : {board_uuid: boardUuid, board_identity: boardIdentity!};
  const pageMemberships = (data: any[]): {board: any; page: any}[] => data.flatMap(board =>
    board?.itemType === 'Board' && Array.isArray(board.schematic?.page)
      ? board.schematic.page.filter((page: any) => page?.itemType === 'Schematic Page' && page.uuid === request.page_uuid).map((page: any) => ({board, page}))
      : []);
  const checkBoard = (current: any) => {
    if (boardUuid === undefined) return;
    if (current?.uuid !== request.project_uuid || current.itemType !== 'Project' || !Array.isArray(current.data))
      throw new Error('Scoped project tree missing or identity changed');
    const boards = current.data.filter((board: any) => board?.itemType === 'Board');
    const matches = boards.filter((board: any) => board.uuid === boardUuid);
    const memberships = pageMemberships(current.data);
    if (memberships.length !== 1) throw new Error('Page membership missing or ambiguous');
    const {board, page} = memberships[0]!;
    if (hasManifestContext) {
      const schematic = board.schematic;
      const parents = boards.filter((candidate: any) => candidate.schematic?.uuid === schematicUuid);
      if (parents.length !== 1 || parents[0] !== board || schematic?.itemType !== 'Schematic' ||
          page.parentSchematicUuid !== schematicUuid || schematic.parentBoardName !== boardTitle || board.name !== boardTitle ||
          schematic.parentProjectUuid !== request.project_uuid || board.parentProjectUuid !== request.project_uuid)
        throw new Error('Manifest-bound board, schematic, or page membership mismatch');
    }
    let observed: BoardIdentity;
    if (!Object.hasOwn(board, 'uuid') && hasManifestContext) {
      if (matches.length) throw new Error('Board UUID claims conflict with manifest-bound page membership');
      observed = 'manifest-bound-host-board-uuid-unavailable';
    } else {
      if (matches.length !== 1 || matches[0] !== board || board.uuid !== boardUuid)
        throw new Error('Board membership missing or ambiguous');
      observed = 'host-board-uuid';
    }
    if (boardIdentity !== undefined && observed !== boardIdentity)
      throw new Error('Board identity mode changed during page read');
    boardIdentity = observed;
  };
  let project = copy(await api.dmt_Project.getCurrentProjectInfo());
  if (project?.uuid !== request.project_uuid || project.itemType !== 'Project' || !Array.isArray(project.data))
    throw new Error('Project identity mismatch');
  // Initial project title may precede tree population. Poll reads, never reopen.
  for (let attempt = 0; attempt < 10; attempt++) {
    if (project.uuid !== request.project_uuid) throw new Error('Project identity changed during tree readiness');
    if (pageMemberships(project.data).length > 0) break;
    if (attempt < 9) {
      await new Promise(resolve => setTimeout(resolve, 200));
      project = copy(await api.dmt_Project.getCurrentProjectInfo());
      if (!Array.isArray(project?.data)) throw new Error('Project tree missing during readiness');
    }
  }
  if (pageMemberships(project.data).length !== 1) throw new Error('Page membership missing or ambiguous');
  checkBoard(project);
  if (await api.dmt_Project.getReadyState(request.project_uuid) !== 'ready') throw new Error('Project not ready');
  const tab = await api.dmt_EditorControl.openDocument(request.page_uuid);
  if (typeof tab !== 'string' || !tab) throw new Error('Page open failed; not retried');
  if (await api.dmt_EditorControl.waitForDocumentReady(request.page_uuid, 10000) !== true) throw new Error('Page not ready');
  const check = async () => {
    const p = copy(await api.dmt_Project.getCurrentProjectInfo());
    checkBoard(p);
    const d = copy(await api.dmt_SelectControl.getCurrentDocumentInfo());
    if (p.uuid !== request.project_uuid || d.parentProjectUuid !== request.project_uuid || d.uuid !== request.page_uuid || d.tabId !== tab || d.documentType !== 1)
      throw new Error('Active context changed');
    return d;
  };
  if (options.archiveContextOnly) {
    const after = await check();
    return {schema_version: 1, scope: 'archive-context-only', design_write: 'not-run', project, after, ...scopeFields(),
      netlist_scope: 'not-run', engineering_verified: false};
  }
  const sample = async () => {
  const before = await check();
  const liveComponents = await api.sch_PrimitiveComponent.getAll('part', false);
  const components = copy(liveComponents);
  if (!Array.isArray(components) || (components.length === 0 && options.allowEmpty !== true)) throw new Error('Nonempty component inventory required');
  await check();
  const netlist = await api.sch_Netlist.getNetlist('JLCEDA');
  if (typeof netlist !== 'string' || !netlist.trim()) throw new Error('Netlist missing');
  const parsed = JSON.parse(netlist);
  if (!parsed || parsed.projectId !== request.project_uuid || !parsed.components || typeof parsed.components !== 'object' || Array.isArray(parsed.components))
    throw new Error('Netlist project identity or component map missing');
  if(components.length===0&&Object.keys(parsed.components).length!==0)
    throw new Error('Empty page requires explicit empty project netlist');
  if (boardUuid !== undefined) {
    // Report counts only. A renderer primitive is not an ENET component by default.
    const distinct = new Set<string>();
    let missing = 0, duplicates = 0, missingWithDesignator = 0, missingWithDevice = 0;
    for (const component of components) {
      const id = component?.uniqueId;
      if (typeof id !== 'string' || !id) {
        missing++;
        if (typeof component?.designator === 'string' && component.designator.trim()) missingWithDesignator++;
        if (typeof component?.component?.uuid === 'string' && component.component.uuid.trim()) missingWithDevice++;
      } else if (distinct.has(id)) duplicates++;
      else distinct.add(id);
    }
    if (missing || duplicates) {
      const counts = `Component identity missing or duplicate (page=${components.length}, missing=${missing}, duplicates=${duplicates}, missing_with_designator=${missingWithDesignator}, missing_with_device=${missingWithDevice}, project_enet=${Object.keys(parsed.components).length})`;
      // Bounded, rejected observation only. Preserve duplicate primitives independently of the ENET part.
      const field = (v: unknown) => typeof v === 'string' && v.length <= 128 ? v : null;
      const byId = new Map<string, number[]>();
      for (const [i,c] of components.entries()) if (typeof c?.uniqueId === 'string' && c.uniqueId) {
        const positions = byId.get(c.uniqueId);
        if (positions) positions.push(i); else byId.set(c.uniqueId,[i]);
      }
      const duplicateGroups = [...byId].filter(([,positions])=>positions.length>1);
      const groups = [];
      for (const [id,positions] of duplicateGroups.slice(0,4)) {
        const entry = Object.hasOwn(parsed.components,id) ? parsed.components[id] : null;
        const map = entry?.pinInfoMap;
        const pinNumbers = map && typeof map === 'object' && !Array.isArray(map) ? Object.keys(map) : null;
        const primitives = [];
        for (const i of positions.slice(0,8)) {
          const c = components[i], live = Array.isArray(liveComponents) ? liveComponents[i] : undefined;
          let pinStatus = 'unsupported', pinCount: number|null = null, pins: unknown[] = [];
          if (typeof live?.getAllPins === 'function') {
            await check();
            try {
              const fetched = copy(await live.getAllPins());
              if (Array.isArray(fetched)) {
                pinCount=fetched.length;
                pins=fetched.slice(0,64).map(pin=>({id:field(pin?.primitiveId),number:field(pin?.pinNumber),name:field(pin?.pinName)}));
                pinStatus=fetched.length>64?'truncated':'observed';
              } else pinStatus='invalid-shape';
            } catch { pinStatus='read-failed'; }
            await check();
          }
          primitives.push({id:field(c.primitiveId),designator:field(c.designator),device:field(c.component?.uuid),
            subpart:field(c.subPartName),pin_status:pinStatus,pin_count:pinCount,pins});
        }
        groups.push({unique_id:field(id),primitive_count:positions.length,primitives,
          enet:{present:entry!==null,designator:field(entry?.props?.Designator),device:field(entry?.props?.Device),
            pin_count:pinNumbers?.length??null,pin_numbers:pinNumbers?.slice(0,128).map(field)??null}});
      }
      await check();
      const diagnostic = JSON.stringify({kind:'scoped-duplicate-identity-observation-v1',board_identity:boardIdentity,
        duplicate_group_count:duplicateGroups.length,groups});
      throw new Error(`${counts}; ${diagnostic.length<=16000?diagnostic:'duplicate detail exceeds diagnostic budget'}`);
    }
  }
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
  return {schema_version: 1, scope: 'one-existing-page-read', design_write: 'not-run', project, before, after, components, netlist, ...scopeFields(),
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
