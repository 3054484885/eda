/** Fixed module path: original baseline -> preflight ALL geometry/routes ->
 * typed placement -> original-baseline verification -> existing connect/save/reopen.
 * Helpers are explicit for compilation into the official host command space.
 */
export async function runOwnedSourceAssembly(api: any, request: any, helpers: {
  read: (api: any, target: any) => Promise<any>;
  place: (api: any, before: any, request: any) => Promise<any>;
  verifyPlacement: (before: any, after: any, oldWires: any[], wires: any[], placement: any) => any;
  prepare: (candidate: any, bindings: any[], routes: any[], context: any, boundaryBindings?: any[]) => any;
  resolveBoundary?: (api: any, before: any, context: any, bindings: any[], wires?: any[]) => Promise<any[]>;
  checkRoutes?: (api: any, before: any, context: any, plan: any) => Promise<any>;
  resolveExisting?: (api: any, before: any, context: any, candidate: any, placements: any[]) => Promise<any[]>;
  runConnections: (api: any, request: any, read: (api: any, target: any) => Promise<any>) => Promise<any>;
}) {
  const r: any = {schema_version: 1, kind: 'owned-source-module-assembly', status: 'incomplete',
    mutation_state: 'not-started', engineering_verified: false, fresh_process_verified: false};
  const call = async (label: string, f: () => Promise<any>) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {return await Promise.race([Promise.resolve().then(f), new Promise<never>((_r, reject) => {
      timer = setTimeout(() => reject(Error(label + ' timed out; pending call not cancelled; no replay')), 10000);
    })]);} finally {if (timer !== undefined) clearTimeout(timer);}
  };
  try {
    const module = request?.module;
    if (request?.schema_version !== 1 || !request.page || request.connection || !module ||
        !Array.isArray(module.placements) || !Array.isArray(module.candidate?.connectivity?.components) ||
        module.context?.projectId !== request.page.project_uuid || module.context?.pageId !== request.page.page_uuid)
      throw Error('Invalid assembly request');
    r.original = await call('original-read', () => helpers.read(api, request.page));
    const consistent = await call('original-consistency', () => api.sch_Document.waitForAllDocsConsistent({timeoutMs: 5000}));
    if (consistent?.ok !== true) throw Error('Original canvas consistency not established');
    r.original_wires = JSON.parse(JSON.stringify(await call('original-wires', () => api.sch_PrimitiveWire.getAll())));
    r.original_drc = await call('original-drc', () => api.sch_Drc.check(true, false, true));
    if (!Array.isArray(r.original_wires) || !Array.isArray(r.original_drc)) throw Error('Original wire or DRC inventory missing');
    r.preflight = await call('placement-preflight', () => helpers.place(api, r.original, {
      context: module.context, placements: module.placements, preflightOnly: true}));
    if (r.preflight.status !== 'source-placement-preflight-matched' || r.preflight.mutation_state !== 'not-started') throw Error('Placement preflight failed');
    const components = module.candidate.connectivity.components;
    if (new Set(components.map((c: any) => c.id)).size !== components.length ||
        r.preflight.plan.some((p: any) => !components.some((c: any) => p.componentId === c.id && p.designator === c.ref &&
          p.device === c.device?.deviceUuid && p.libraryUuid === c.device?.libraryUuid))) throw Error('Assembly placement does not match module inventory');
    const hasExisting = components.length !== r.preflight.plan.length;
    if (hasExisting && !helpers.resolveExisting) throw Error('Existing module bindings require fresh resolver');
    r.existing_bindings = hasExisting ? await call('existing-bindings', () => helpers.resolveExisting!(api, r.original, module.context,
      module.candidate, module.placements)) : [];
    if (r.existing_bindings.length + r.preflight.plan.length !== components.length) throw Error('Incomplete assembly bindings');
    if (module.boundaryBindings?.length && !helpers.resolveBoundary) throw Error('Boundary bindings require fresh resolver');
    const boundaries: any[] = module.boundaryBindings?.length ? await call('original-boundary', () =>
      helpers.resolveBoundary!(api, r.original, module.context, module.boundaryBindings, r.original_wires)) : [];
    // Synthetic instance identities are only for validating full pin intents/routes;
    // never execute this plan. Actual instances are freshly resolved after placement.
    r.geometry_preflight = helpers.prepare(module.candidate, [...r.existing_bindings, ...r.preflight.plan.map((p: any, i: number) => ({componentId: p.componentId,
      source: {primitiveId: 'preflight-' + i, designator: p.designator,
        properties: {Device: p.device, 'Unique ID': 'preflight-' + i}, pins: p.pins}}))], module.routes, module.context, boundaries);
    if (boundaries.length) {
      if (!helpers.checkRoutes) throw Error('Boundary route pins require fresh clearance check');
      r.original_route_pin_check = await call('original-route-pins', () => helpers.checkRoutes!(api, r.original, module.context, r.geometry_preflight));
    }
    const originalNetlist = JSON.parse(r.original.netlist);
    if (!originalNetlist.components || typeof originalNetlist.components !== 'object') throw Error('Original netlist missing');
    const plannedNets = new Set<string>(r.geometry_preflight.pinIntents?.map((p: any) => p.net).filter(Boolean) ??
      module.candidate.connectivity.nets.map((n: any) => n.name));
    const mappedNets = new Set(boundaries.map(b => b.targetNet));
    if (r.original_wires.some((w: any) => plannedNets.has(w?.net) && !mappedNets.has(w.net)))
      throw Error('Original wire occupies an unmapped target net');
    for (const part of Object.values(originalNetlist.components) as any[]) {
      if (!part?.pinInfoMap || typeof part.pinInfoMap !== 'object') throw Error('Original pin inventory missing');
      if (Object.values(part.pinInfoMap).some((pin: any) => typeof pin?.net !== 'string' || (plannedNets.has(pin.net) && !mappedNets.has(pin.net))))
        throw Error('Original network unknown or conflicts with module target; occupied external networks unsupported');
    }
    r.mutation_state = 'unknown';
    r.placement = await helpers.place(api, r.original, {context: module.context, placements: module.placements});
    if (r.placement.status !== 'source-placement-pending-fresh-verification') {
      if (r.placement.mutation_state === 'not-started') r.mutation_state = 'not-started';
      throw Error('Placement incomplete');
    }
    const ready = await call('placement-consistency', () => api.sch_Document.waitForAllDocsConsistent({timeoutMs: 5000}));
    if (ready?.ok !== true) throw Error('Placed canvas consistency not established');
    r.placed = await call('placement-read', () => helpers.read(api, request.page));
    r.placed_wires = JSON.parse(JSON.stringify(await call('placement-wires', () => api.sch_PrimitiveWire.getAll())));
    r.placement_check = helpers.verifyPlacement(r.original, r.placed, r.original_wires, r.placed_wires, r.placement);
    const {placements: _placements, ...connectionModule} = module;
    // The wrapped first read proves the connection workflow starts from the same
    // verified placement snapshot, not a later unrelated baseline.
    const stable = (v: any): string => Array.isArray(v) ? '[' + v.map(stable).join(',') + ']' :
      v !== null && typeof v === 'object' ? '{' + Object.keys(v).filter(k => v[k] !== undefined).sort().map(k => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}' : JSON.stringify(v);
    const inventory = (v: any) => [...v].sort((a: any, b: any) => a.uniqueId.localeCompare(b.uniqueId));
    let firstRead = true;
    r.connection = await helpers.runConnections(api, {schema_version: 1, page: request.page, module: connectionModule}, async (a, target) => {
      const fresh = await helpers.read(a, target);
      if (firstRead) {
        const freshWires = await call('connection-baseline-wires', () => api.sch_PrimitiveWire.getAll());
        helpers.verifyPlacement(r.original, fresh, r.original_wires, freshWires, r.placement);
        if (stable(inventory(r.placed.components)) !== stable(inventory(fresh.components)) ||
            stable(JSON.parse(r.placed.netlist)) !== stable(JSON.parse(fresh.netlist))) throw Error('Connection baseline changed after placement');
        firstRead = false;
      }
      return fresh;
    });
    if (!['module-persisted-drc-clean', 'module-persisted-drc-findings'].includes(r.connection?.status) ||
        r.connection.saved !== true || r.connection.closed !== true || firstRead) throw Error('Assembly connection persistence incomplete');
    // The connection executor preserves every placement-baseline component and all
    // old/new pin intents; prove its baseline equals the verified placement state.
    helpers.verifyPlacement(r.original, r.connection.before, r.original_wires, r.connection.baseline_wires, r.placement);
    if (stable(inventory(r.placed.components)) !== stable(inventory(r.connection.before.components)) ||
        stable(JSON.parse(r.placed.netlist)) !== stable(JSON.parse(r.connection.before.netlist))) throw Error('Connection baseline changed after placement');
    r.mutation_state = 'saved-closed-reopened-whole-assembly-matched';
    r.status = r.connection.drc_passed === true && r.connection.drc?.length === 0 ? 'assembly-persisted-drc-clean' : 'assembly-persisted-drc-findings';
  } catch (error) {r.error = error instanceof Error ? error.message : String(error);}
  return r;
}
