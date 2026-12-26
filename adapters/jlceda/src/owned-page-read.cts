/** Fixed typed API sequence: opens one existing page; never changes design data. */
type Api = {
  dmt_Project: {getCurrentProjectInfo(): Promise<any>; getReadyState(uuid: string): Promise<unknown>;
    waitForReady?(uuid: string, timeout: number): Promise<unknown>};
  dmt_EditorControl: {openDocument(uuid: string): Promise<unknown>; waitForDocumentReady(uuid: string, timeout: number): Promise<unknown>};
  dmt_SelectControl: {getCurrentDocumentInfo(): Promise<any>};
  sch_PrimitiveComponent: {getAll(type: string, allPages: boolean): Promise<unknown>};
  sch_ManufactureData?: {getNetlistFile(name:undefined,type:'JLCEDA'):Promise<File|undefined>};
  sch_Netlist: {getNetlist(type: string): Promise<unknown>};
  sch_Document?: {waitForAllDocsConsistent(params: {timeoutMs:number}): Promise<unknown>};
};
export type OwnedPageRequest = {project_uuid: string; page_uuid: string; board_uuid?: string; board_title?: string; schematic_uuid?: string;
  source_identity?: {contract:'scoped-multiunit-page-read-v1'; source_identity_sha256:string; board_uuid:string; schematic_uuid:string; page_uuid:string; groups:unknown}};
type VerifyMultiunit = (groups:unknown, components:unknown, observedPins:unknown, enetComponents:unknown)=>void;
export async function readOwnedPage(api: Api, request: OwnedPageRequest, options: {allowEmpty?: boolean; archiveContextOnly?: boolean; scopeControl?: true; netlistFile?: true; instancePins?: true; census?:true; captureEnet?: true} = {}, verifyMultiunit?:VerifyMultiunit) {
  if(Object.keys(options).some(k=>!['allowEmpty','archiveContextOnly','scopeControl','netlistFile','instancePins','census','captureEnet'].includes(k)) || (options.allowEmpty!==undefined&&typeof options.allowEmpty!=='boolean') || (options.archiveContextOnly!==undefined&&typeof options.archiveContextOnly!=='boolean') || (options.archiveContextOnly&&options.allowEmpty!==undefined))
    throw new Error('Invalid empty page read option');
  if (Object.hasOwn(options,'netlistFile') && (options.netlistFile!==true || options.scopeControl!==true))
    throw Error('File comparison requires scope control');
  if (Object.hasOwn(options,'instancePins') && (options.instancePins!==true || options.scopeControl!==true))
    throw Error('Instance observation requires scope control');
  if (Object.hasOwn(options,'census') && (options.census!==true || options.scopeControl!==true))
    throw Error('Census requires scope control');
  if (Object.hasOwn(options, 'scopeControl') && (options.scopeControl !== true || Object.keys(options).length !== (options.netlistFile||options.instancePins||options.census?2:1)))
    throw new Error('Scope control cannot be combined with page acceptance options');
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
  if (options.scopeControl && !hasManifestContext) throw new Error('Scope control requires manifest-bound page context');
  const manifestArchive = options.archiveContextOnly === true && hasManifestContext;
  if (Object.hasOwn(options,'captureEnet') && (options.captureEnet !== true || !manifestArchive))
    throw new Error('ENET capture requires manifest-bound archive context');
  const useExplicitTreeWait = options.scopeControl || manifestArchive;
  const readStage = async <T,>(stage: string, call: () => Promise<T>): Promise<T> => {
    try {return await call();}
    catch (error) {
      if (!useExplicitTreeWait) throw error;
      const e = error as {code?:unknown;message?:unknown} | null;
      const message = typeof error === 'string' ? error : e?.message;
      const cantOpen = e?.code === 'SQLITE_CANTOPEN' ||
        (typeof message === 'string' && /\bSQLITE_CANTOPEN\b/.test(message));
      // Record the public operation that rejected; native paths and causality are unknown.
      throw new Error(`Scoped page ${stage} rejected${cantOpen ? ' (SQLITE_CANTOPEN)' : ''}`);
    }
  };
  const sourceIdentity=request.source_identity;
  if (Object.hasOwn(request,'source_identity') || verifyMultiunit !== undefined) {
    if (!sourceIdentity || typeof verifyMultiunit!=='function' || !hasManifestContext || Object.keys(options).length!==0 ||
        sourceIdentity.contract!=='scoped-multiunit-page-read-v1' || sourceIdentity.board_uuid!==boardUuid ||
        sourceIdentity.schematic_uuid!==schematicUuid || sourceIdentity.page_uuid!==request.page_uuid ||
        typeof sourceIdentity.source_identity_sha256!=='string' || sourceIdentity.source_identity_sha256.length!==64 ||
        /[^a-f0-9]/.test(sourceIdentity.source_identity_sha256) || !Array.isArray(sourceIdentity.groups) || !sourceIdentity.groups.length)
      throw Error('Scoped multiunit source identity and fixed verifier required');
  }
  type BoardIdentity = 'host-board-uuid' | 'manifest-bound-host-board-uuid-unavailable';
  let boardIdentity: BoardIdentity | undefined;
  const scopeFields = () => boardUuid === undefined ? {} : {board_uuid: boardUuid, board_identity: boardIdentity!};
  const pageMemberships = (data: any[]): {board: any; page: any}[] => data.flatMap(board =>
    board?.itemType === 'Board' && Array.isArray(board.schematic?.page)
      ? board.schematic.page.filter((page: any) => page?.itemType === 'Schematic Page' && page.uuid === request.page_uuid).map((page: any) => ({board, page}))
      : []);
  type EmptyTreeWait = {state:'unavailable'|'false'|'unexpected'|'rejected'|'timed-out'|'ready';
    before_nodes:0; after_nodes:number|null; after_truncated:boolean};
  let emptyTreeWait: EmptyTreeWait | undefined;
  const pageMembershipFailure = (data: any[], matches: number, phase: 'readiness' | 'context', reads: number) => {
    const prefix = 'Page membership missing or ambiguous';
    if (!useExplicitTreeWait) return new Error(prefix);
    // Keep failure details safe to carry across the renderer boundary. This only
    // describes shapes and exact-ID equality; nothing here can qualify a page.
    const limit = 256;
    const counts = {
      entries: Math.min(data.length, limit), boards: 0, board_uuid_matches: 0,
      page_uuid_on_board: 0, schematic_object: 0, schematic_array: 0,
      schematic_missing: 0, schematic_other: 0, schematic_uuid_matches: 0,
      page_uuid_on_schematic: 0, page_array: 0, page_object: 0,
      page_missing: 0, page_other: 0, pages_alias_array: 0,
      array_entries: 0, typed_pages: 0, page_uuid_on_page: 0,
      page_uuid_on_untyped_page: 0, page_uuid_on_alias_page: 0,
    };
    const isObject = (v: unknown): boolean => typeof v === 'object' && v !== null && !Array.isArray(v);
    let truncated = data.length > limit;
    let pageBudget = limit;
    for (const entry of data.slice(0, limit)) {
      if (entry?.itemType !== 'Board') continue;
      counts.boards++;
      if (entry.uuid === boardUuid) counts.board_uuid_matches++;
      if (entry.uuid === request.page_uuid) counts.page_uuid_on_board++;
      const schematic = entry.schematic;
      if (!isObject(schematic)) {
        if (Array.isArray(schematic)) counts.schematic_array++;
        else if (schematic == null) counts.schematic_missing++;
        else counts.schematic_other++;
        continue;
      }
      counts.schematic_object++;
      if (schematicUuid !== undefined && schematic.uuid === schematicUuid) counts.schematic_uuid_matches++;
      if (schematic.uuid === request.page_uuid) counts.page_uuid_on_schematic++;
      const entries = schematic.page;
      if (Array.isArray(entries)) {
        counts.page_array++;
        if (entries.length > pageBudget) truncated = true;
        for (const page of entries.slice(0, pageBudget)) {
          pageBudget--;
          counts.array_entries++;
          if (page?.itemType === 'Schematic Page') counts.typed_pages++;
          if (page?.uuid === request.page_uuid) {
            if (page.itemType === 'Schematic Page') counts.page_uuid_on_page++;
            else counts.page_uuid_on_untyped_page++;
          }
        }
      } else if (isObject(entries)) {
        counts.page_object++;
      } else if (entries == null) counts.page_missing++;
      else counts.page_other++;
      if (Array.isArray(schematic.pages)) {
        counts.pages_alias_array++;
        if (schematic.pages.length > pageBudget) truncated = true;
        for (const page of schematic.pages.slice(0, pageBudget)) {
          pageBudget--;
          if (page?.uuid === request.page_uuid) counts.page_uuid_on_alias_page++;
        }
      }
    }
    return new Error(`${prefix}; tree_diagnostic=${JSON.stringify({version:1,phase,reads,
      match_state:matches === 0 ? 'none' : 'multiple', counts, truncated,
      ...(emptyTreeWait === undefined ? {} : {empty_tree_wait:emptyTreeWait})})}`);
  };
  const checkBoard = (current: any) => {
    if (boardUuid === undefined) return;
    if (current?.uuid !== request.project_uuid || current.itemType !== 'Project' || !Array.isArray(current.data))
      throw new Error('Scoped project tree missing or identity changed');
    const boards = current.data.filter((board: any) => board?.itemType === 'Board');
    const matches = boards.filter((board: any) => board.uuid === boardUuid);
    const memberships = pageMemberships(current.data);
    if (memberships.length !== 1) throw pageMembershipFailure(current.data, memberships.length, 'context', 1);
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
  let readinessReads = 1;
  if (useExplicitTreeWait && project.data.length === 0) {
    const wait = api.dmt_Project.waitForReady;
    // ENET archive handshakes allow up to 30s. A cold project can still have
    // an empty tree 4s after its title appears. A ready response returns early.
    const waitMs = options.captureEnet === true ? 10000 : 4000;
    const state: EmptyTreeWait['state'] = typeof wait !== 'function' ? 'unavailable' : await (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          new Promise<'timed-out'>(resolve => {timer = setTimeout(() => resolve('timed-out'), waitMs);}),
          Promise.resolve().then(() => wait.call(api.dmt_Project, request.project_uuid, waitMs)).then(
            value => value === true ? 'ready' as const : value === false ? 'false' as const : 'unexpected' as const,
            () => 'rejected' as const),
        ]);
      } finally {if (timer !== undefined) clearTimeout(timer);}
    })();
    emptyTreeWait = {state,before_nodes:0,after_nodes:null,after_truncated:false};
    const waitFailure = (reason: string) => new Error(`${manifestArchive ? 'Archive context' : 'Scope control'} empty project tree wait ${reason}; empty_tree_wait=${JSON.stringify(emptyTreeWait)}`);
    if (state !== 'ready') throw waitFailure(state);
    let refreshed: any;
    try {refreshed = copy(await api.dmt_Project.getCurrentProjectInfo());}
    catch {throw waitFailure('project tree reread failed');}
    readinessReads++;
    if (refreshed?.uuid !== request.project_uuid || refreshed.itemType !== 'Project' || !Array.isArray(refreshed.data))
      throw waitFailure('project identity mismatch after wait');
    emptyTreeWait.after_nodes = Math.min(refreshed.data.length,256);
    emptyTreeWait.after_truncated = refreshed.data.length > 256;
    project = refreshed;
  }
  // Initial project title may precede tree population. Poll reads, never reopen.
  // A successful explicit wait requires a unique membership in the immediate reread.
  for (let attempt = 0; emptyTreeWait === undefined && attempt < 10; attempt++) {
    if (project.uuid !== request.project_uuid) throw new Error('Project identity changed during tree readiness');
    if (pageMemberships(project.data).length > 0) break;
    if (attempt < 9) {
      await new Promise(resolve => setTimeout(resolve, 200));
      project = copy(await api.dmt_Project.getCurrentProjectInfo());
      readinessReads++;
      if (!Array.isArray(project?.data)) throw new Error('Project tree missing during readiness');
    }
  }
  const readyMemberships = pageMemberships(project.data);
  if (readyMemberships.length !== 1) throw pageMembershipFailure(project.data, readyMemberships.length, 'readiness', readinessReads);
  checkBoard(project);
  if (await readStage('project-ready-state', () => api.dmt_Project.getReadyState(request.project_uuid)) !== 'ready') throw new Error('Project not ready');
  const tab = await readStage('document-open', () => api.dmt_EditorControl.openDocument(request.page_uuid));
  if (typeof tab !== 'string' || !tab) throw new Error('Page open failed; not retried');
  if (await readStage('document-ready', () => api.dmt_EditorControl.waitForDocumentReady(useExplicitTreeWait ? tab : request.page_uuid, useExplicitTreeWait ? 5000 : 10000)) !== true) throw new Error('Page not ready');
  const check = async () => {
    const p = copy(await readStage('active-project-read', () => api.dmt_Project.getCurrentProjectInfo()));
    checkBoard(p);
    const d = copy(await readStage('active-document-read', () => api.dmt_SelectControl.getCurrentDocumentInfo()));
    if (p.uuid !== request.project_uuid || d.parentProjectUuid !== request.project_uuid || d.uuid !== request.page_uuid || d.tabId !== tab || d.documentType !== 1)
      throw new Error('Active context changed');
    return d;
  };
  if (options.archiveContextOnly) {
    const after = await check();
    return {schema_version: 1, scope: 'archive-context-only', design_write: 'not-run', project, after, ...scopeFields(),
      netlist_scope: 'not-run', engineering_verified: false,
      ...(emptyTreeWait === undefined ? {} : {empty_tree_wait:emptyTreeWait})};
  }
  if (options.scopeControl) {
    await check();
    if (typeof api.sch_Document?.waitForAllDocsConsistent !== 'function') throw new Error('Scope control canvas consistency unavailable');
    const settle = async () => {
      const barrier: any = await readStage('canvas-consistency', () => api.sch_Document!.waitForAllDocsConsistent({timeoutMs:options.census?10000:5000}));
      if (barrier?.ok === false && barrier.timeout === true) throw new Error('Scope control canvas consistency timed out');
      if (barrier?.ok !== true || barrier.timeout !== false) throw new Error('Scope control canvas consistency not established');
    };
    await settle();
    await check();
    const parts = await readStage('page-component-read', () => api.sch_PrimitiveComponent.getAll('part', false));
    if (!Array.isArray(parts)) throw new Error('Scope control component inventory unavailable');
    const pageCount = parts.length;
    await check();
    const instance_pins=[];
    if(options.instancePins){
      if(!pageCount||pageCount>512)throw Error('Invalid instance component count');
      const field=(value:unknown,empty=false)=>{
        if(typeof value!=='string'||value.length>128||(!empty&&!value.trim())||/[\p{Cc}\p{Cs}]/u.test(value))
          throw Error('Invalid instance field');
        return value;
      };
      let count=0;
      for(const part of parts){
        if(part?.getState_ComponentType()!=='part')throw Error('Invalid instance type');
        const primitive_id=field(part.getState_PrimitiveId()),unique_id=field(part.getState_UniqueId()),
          designator=field(part.getState_Designator()),sub=part.getState_SubPartName();
        const pins=await readStage('instance-pins',()=>part.getAllPins());
        await check();
        if(!Array.isArray(pins)||!pins.length||pins.length>256||(count+=pins.length)>2048)
          throw Error('Invalid instance pin count');
        instance_pins.push({primitive_id,unique_id,designator,subpart_name:sub===undefined?null:field(sub,true),
          pins:Array.from(pins,p=>{
            const nc=p.getState_NoConnected();
            if(nc!==undefined&&typeof nc!=='boolean')throw Error('Invalid instance flag');
            return {primitive_id:field(p.getState_PrimitiveId()),number:field(p.getState_PinNumber()),
              name:field(p.getState_PinName(),true),no_connected:nc===undefined?null:nc};
          })});
      }
      await settle();
      await check();
    }
    const raw = await readStage('enet-read', () => api.sch_Netlist.getNetlist('JLCEDA'));
    const after = await check();
    if (typeof raw !== 'string' || raw.length > 350000 || new TextEncoder().encode(raw).byteLength > 1048576) throw new Error('Scope control ENET missing or over budget');
    const envelope = JSON.parse(raw);
    if (envelope?.projectId !== request.project_uuid || !envelope.components ||
        typeof envelope.components !== 'object' || Array.isArray(envelope.components))
      throw new Error('Scope control ENET project identity or inventory missing');
    let netlist_file;
    if(options.netlistFile){
      if(typeof api.sch_ManufactureData?.getNetlistFile!=='function')throw Error('Netlist file API unavailable');
      await settle();
      await check();
      const file=await readStage('enet-file',()=>api.sch_ManufactureData!.getNetlistFile(undefined,'JLCEDA'));
      await check();
      const size=file?.size;
      if(!file)throw Error('ENET file not returned');
      if(typeof file.arrayBuffer!=='function')throw Error('Invalid ENET file shape');
      if(typeof size!=='number'||!Number.isSafeInteger(size)||size<1||size>1048576)throw Error('Invalid ENET file size');
      const buffer=await readStage('enet-file-bytes',()=>file.arrayBuffer());
      // A host File may belong to a different renderer realm.
      if(Object.getOwnPropertyDescriptor(ArrayBuffer.prototype,'byteLength')!.get!.call(buffer)!==size||file.size!==size)
        throw Error('ENET file bytes changed');
      const bytes=new Uint8Array(buffer);
      let binary='';
      for(let i=0;i<size;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
      netlist_file={size,base64:btoa(binary)};
      await settle();
      await check();
    }
    return {...(options.instancePins?{instance_pins}:{}),...(netlist_file?{netlist_file}:{}),scope: 'enet-context-control-only', design_write: 'not-run', engineering_verified: false,
      project_uuid: request.project_uuid, schematic_uuid: schematicUuid, page_uuid: request.page_uuid, tab_id: after.tabId,
      ...scopeFields(), page_component_count: pageCount, enet_component_count: Object.keys(envelope.components).length,
      canvas_consistency: 'settled', enet_page_scope: 'unknown', revision_authority: 'unknown', raw_enet: raw,
      ...(emptyTreeWait === undefined ? {} : {empty_tree_wait:emptyTreeWait})};
  }
  const sample = async () => {
  const before = await check();
  const liveComponents = await api.sch_PrimitiveComponent.getAll('part', false);
  const components = copy(liveComponents);
  if (Array.isArray(components) && components.length === 0 && hasManifestContext &&
      !sourceIdentity && options.allowEmpty !== true && Object.keys(options).length === 0) {
    // A project export can be nonempty while the active page has no electrical parts.
    // Record the distinction on the rejected path; never issue a scoped receipt here.
    await check();
    let raw: unknown;
    let state = 'returned';
    try { raw = await api.sch_Netlist.getNetlist('JLCEDA'); } catch { state = 'read-failed'; }
    await check();
    let componentCount: number | null = null;
    if (state === 'returned') {
      if (typeof raw !== 'string' || !raw.trim()) state = 'missing-or-invalid-shape';
      else if (raw.length > 4 * 1024 * 1024) state = 'over-observation-budget';
      else {
        try {
          const parsed = JSON.parse(raw);
          if (parsed?.projectId !== request.project_uuid) state = 'project-identity-unverified';
          else if (!parsed.components || typeof parsed.components !== 'object' || Array.isArray(parsed.components)) state = 'missing-or-invalid-shape';
          else { state = 'project-envelope-matched'; componentCount = Object.keys(parsed.components).length; }
        } catch { state = 'invalid-json'; }
      }
    }
    throw new Error('Nonempty component inventory required; ' + JSON.stringify({
      kind: 'scoped-empty-page-enet-observation-v1', board_identity: boardIdentity, page_component_count: 0,
      enet_state: state, enet_component_count: componentCount, enet_page_scope: 'unknown', engineering_verified: false,
    }));
  }
  if (!Array.isArray(components) || (components.length === 0 && options.allowEmpty !== true)) throw new Error('Nonempty component inventory required');
  await check();
  const netlist = await api.sch_Netlist.getNetlist('JLCEDA');
  if (typeof netlist !== 'string' || !netlist.trim()) throw new Error('Netlist missing');
  const parsed = JSON.parse(netlist);
  if (!parsed || parsed.projectId !== request.project_uuid || !parsed.components || typeof parsed.components !== 'object' || Array.isArray(parsed.components))
    throw new Error('Netlist project identity or component map missing');
  if(components.length===0&&Object.keys(parsed.components).length!==0)
    throw new Error('Empty page requires explicit empty project netlist');
  if (boardUuid !== undefined && !sourceIdentity) {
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
  const observedPins: {primitive_id:string; pins:any[]}[]=[];
  if (sourceIdentity && verifyMultiunit) {
    const counts=new Map<string,number>();
    const primitiveIds=new Set<string>();
    for(const c of components) {
      if(typeof c?.primitiveId!=='string'||!c.primitiveId||primitiveIds.has(c.primitiveId)||typeof c.uniqueId!=='string'||!c.uniqueId)
        throw Error('Scoped multiunit primitive identity missing or repeated');
      primitiveIds.add(c.primitiveId);
      counts.set(c.uniqueId,(counts.get(c.uniqueId)??0)+1);
    }
    for(const [i,c] of components.entries()) if(counts.get(c.uniqueId)!>1) {
      const live=Array.isArray(liveComponents)?liveComponents[i]:undefined;
      if(live?.primitiveId!==c.primitiveId||typeof live.getAllPins!=='function') throw Error('Scoped multiunit pin API unavailable');
      await check();
      const fetched=copy(await live.getAllPins());
      await check();
      if(!Array.isArray(fetched))throw Error('Scoped multiunit pin inventory missing');
      observedPins.push({primitive_id:c.primitiveId,pins:fetched});
    }
    verifyMultiunit(sourceIdentity.groups,components,observedPins,parsed.components);
  }
  const ids = new Set<string>();
  let pins = 0;
  for (const component of components) {
    if (typeof component?.uniqueId !== 'string' || !component.uniqueId) throw new Error('Component identity missing or duplicate');
    if (ids.has(component.uniqueId)) {
      if (!sourceIdentity) throw new Error('Component identity missing or duplicate');
      continue; // Only after the fixed matcher has checked every duplicate occurrence.
    }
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
    ...(sourceIdentity ? {multiunit:{contract:sourceIdentity.contract,source_identity_sha256:sourceIdentity.source_identity_sha256,observed_pins:observedPins}} : {}),
    selected_component_count: ids.size, selected_pin_count: pins, netlist_scope: 'project-export-selected-page-components-matched', engineering_verified: false};
  };
  const first = await sample();
  const second = await sample();
  const canonical = (v: any): string => {
    if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
    if (v !== null && typeof v === 'object') return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
    return JSON.stringify(v);
  };
  const inventory = (v: typeof first) => [...v.components].sort((a, b) => String(a.uniqueId).localeCompare(String(b.uniqueId)) || (sourceIdentity ? String(a.primitiveId).localeCompare(String(b.primitiveId)) : 0));
  if (canonical(inventory(first)) !== canonical(inventory(second)) || (sourceIdentity
      ? first.netlist !== second.netlist || canonical(first.multiunit) !== canonical(second.multiunit)
      : canonical(JSON.parse(first.netlist)) !== canonical(JSON.parse(second.netlist))))
    throw new Error('Inventory or project netlist changed between samples');
  if(first.components.length===0){
    const third=await sample();
    if(canonical(inventory(second))!==canonical(inventory(third))||canonical(JSON.parse(second.netlist))!==canonical(JSON.parse(third.netlist)))
      throw new Error('Empty inventory or project netlist changed between samples');
    return {...third,samples:[first,second,third],stability:'three-consecutive-empty-samples-equal',atomic_snapshot:false};
  }
  return {...second, samples: [first, second], stability: 'two-consecutive-samples-equal', atomic_snapshot: false};
}

export async function observeOwnedEnetContextSequence(api: Api, pages: readonly OwnedPageRequest[], read: typeof readOwnedPage) {
  const [a,b] = pages;
  if (pages.length !== 2 || !a || !b || a.project_uuid !== b.project_uuid || a.page_uuid === b.page_uuid ||
      [a,b].some(p => !p.board_uuid || !p.board_title || !p.schematic_uuid || Object.hasOwn(p,'source_identity')))
    throw new Error('Scope control requires two distinct manifest-bound pages from the same project');
  const observations = [];
  for (const [index, page] of [a,b,a].entries()) {
    const observation = await read(api, page, {scopeControl:true}).catch((error: unknown) => {
      const step = ['A-first', 'B', 'A-return'][index];
      const message = error instanceof Error ? error.message : 'Page read failed';
      throw new Error(`ENET context sample ${step}: ${message}`);
    });
    if (observation.scope !== 'enet-context-control-only' || !('raw_enet' in observation) ||
        observation.project_uuid !== page.project_uuid || observation.board_uuid !== page.board_uuid ||
        observation.schematic_uuid !== page.schematic_uuid || observation.page_uuid !== page.page_uuid)
      throw new Error('Scope control observation identity mismatch');
    observations.push(observation);
  }
  const [first,middle,last] = observations;
  if (!first || !middle || !last || first.tab_id === middle.tab_id || middle.tab_id === last.tab_id)
    throw new Error('Scope control tab identity ambiguous');
  return {schema_version:1, scope:'enet-context-sequence-only', design_write:'not-run', engineering_verified:false,
    project_uuid:a.project_uuid, board_changed:a.board_uuid !== b.board_uuid,
    first_page_exact_enet_repeat:first.raw_enet === last.raw_enet,
    first_page_count_repeat:first.page_component_count === last.page_component_count,
    enet_page_scope:'unknown', revision_authority:'unknown', observations};
}
