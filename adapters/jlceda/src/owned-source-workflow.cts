/** Fixed workflow around the tested typed Source connection. Host caller must own
 * the full project copy, IPC correlation, deadline and process teardown.
 * Helpers are explicit so the compiled body can run in the official command space.
 */
export async function runOwnedSourceConnection(api: any, request: any, helpers: {
  read: (api: any, target: any) => Promise<any>;
  connect: (api: any, plan: any) => Promise<any>;
  verify: (before: any, after: any, wires: any[], expected: any) => any;
  planModule?: (api: any, before: any, module: any) => Promise<any>;
  verifyModule?: (before: any, after: any, oldWires: any[], wires: any[], plan: any, wireIds: string[], preflightOnly?: boolean) => any;
}) {
  const result: any = {schema_version: 1, kind: 'owned-source-connection-workflow', status: 'incomplete',
    mutation_state: 'not-started', engineering_verified: false, fresh_process_verified: false, steps: []};
  const call = async (label: string, f: () => Promise<any>) => {
    result.steps.push(label + '-started');let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const r = await Promise.race([Promise.resolve().then(f), new Promise<never>((_r, reject) => {
        timer = setTimeout(() => reject(new Error(label + ' timed out; no cancellation or replay')), 10000);
      })]);
      result.steps.push(label + '-returned');return r;
    } finally {if (timer !== undefined) clearTimeout(timer);}
  };
  try {
    if (!request || request.schema_version !== 1 || !request.page || Boolean(request.connection) === Boolean(request.module) ||
        (request.connection && request.page.project_uuid !== request.connection.projectId)) throw new Error('Page and plan project mismatch');
    result.before = await call('baseline', () => helpers.read(api, request.page));
    const doc = result.before.after;
    if (!doc || doc.uuid !== request.page.page_uuid || doc.parentProjectUuid !== request.page.project_uuid ||
        typeof doc.tabId !== 'string' || !doc.tabId || doc.documentType !== 1) throw new Error('Baseline document identity mismatch');
    const batch = Boolean(request.module);
    if (batch) {
      if (!helpers.planModule || !helpers.verifyModule) throw new Error('Module planning and whole-module verification required');
      result.module_plan = await call('module-plan', () => helpers.planModule!(api, result.before, request.module));
    }
    const plans = batch ? result.module_plan?.connections : [request.connection];
    if (!Array.isArray(plans) || !plans.length || plans.length > 2048 || plans.some((p: any) =>
      p?.projectId !== request.page.project_uuid || p.schematicName !== plans[0].schematicName || p.pageName !== plans[0].pageName))
      throw new Error('Invalid connection batch');
    const source = plans[0];
    const pages = result.before.project?.data?.flatMap((b: any) => b.itemType === 'Board' && b.schematic?.name === source.schematicName
      && Array.isArray(b.schematic.page) ? b.schematic.page : []) ?? [];
    if (pages.filter((p: any) => p.uuid === doc.uuid && p.name === source.pageName).length !== 1)
      throw new Error('Source page names do not identify the active page');
    const context = async () => {
      const d = await call('context', () => api.dmt_SelectControl.getCurrentDocumentInfo());
      if (!d || d.uuid !== doc.uuid || d.tabId !== doc.tabId || d.parentProjectUuid !== doc.parentProjectUuid || d.documentType !== 1)
        throw new Error('Active document changed');
    };
    const canonical = (v: any): string => Array.isArray(v) ? '[' + v.map(x => x === undefined ? 'null' : canonical(x)).join(',') + ']' :
      v !== null && typeof v === 'object' ? '{' + Object.keys(v).filter(k => v[k] !== undefined).sort().map(k => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}' : JSON.stringify(v);
    const wireInventory = (wires: any) => {
      if (!Array.isArray(wires)) throw new Error('Wire inventory missing');
      const map = new Map<string, string>();
      for (const w of wires) {
        if (typeof w?.primitiveId !== 'string' || !w.primitiveId.trim() || map.has(w.primitiveId)) throw new Error('Wire identity missing or duplicate');
        map.set(w.primitiveId, canonical(w));
      }
      return map;
    };
    const findings = (items: any) => {
      if (!Array.isArray(items)) throw new Error('DRC detail array missing');
      const rows: string[] = [];
      for (const item of items) {
        if (!item || !['fatalError', 'error', 'warn', 'info'].includes(item.type) || typeof item.rule !== 'string' ||
            !item.rule.trim() || !Array.isArray(item.primitives)) throw new Error('Unsupported DRC finding');
        // Compare complete primitive observations; item/primitive order is immaterial.
        rows.push(canonical({...item, primitives: item.primitives.map(canonical).sort().map((p: string) => JSON.parse(p))}));
      }
      return rows.sort();
    };
    result.baseline_consistency = await call('baseline-consistency', () => api.sch_Document.waitForAllDocsConsistent({timeoutMs: 5000}));
    if (result.baseline_consistency?.ok !== true) throw new Error('Baseline canvas consistency not established');
    result.baseline_wires = JSON.parse(JSON.stringify(await call('baseline-wires', () => api.sch_PrimitiveWire.getAll())));
    const oldWires = wireInventory(result.baseline_wires);
    result.baseline_drc = await call('baseline-drc', () => api.sch_Drc.check(true, false, true));
    const oldFindings = findings(result.baseline_drc);
    if (batch) {
      result.module_preflight = helpers.verifyModule!(result.before, result.before, result.baseline_wires, result.baseline_wires, result.module_plan, [], true);
      result.connection_preflights = [];
      for (const plan of plans) {
        await context();
        const preflight = await call('connection-preflight', () => helpers.connect(api, {...plan, preflightOnly: true}));
        result.connection_preflights.push(preflight);
        if (preflight.status !== 'source-connection-preflight-matched' || preflight.mutation_state !== 'not-started')
          throw new Error('Module connection preflight incomplete');
      }
    }
    await context();
    // Conservatively unknown before entering a helper that can start a mutation.
    result.mutation_state = 'unknown';
    result.connections = [];
    for (const plan of plans) {
      await context();
      const connection = await call('connection', () => helpers.connect(api, plan));
      result.connections.push(connection);
      if (connection.status !== 'source-connection-pending-fresh-verification') throw new Error('Connection incomplete');
    }
    result.connection = result.connections[0];
    result.mutation_state = 'source-accepted-persist-queue-drained';
    result.consistency = await call('consistency', () => api.sch_Document.waitForAllDocsConsistent({timeoutMs: 5000}));
    if (result.consistency?.ok !== true) throw new Error('Canvas consistency not established');
    const wireIds = result.connections.map((r: any) => r.add.value.primitiveId);
    const expected = {wireId: wireIds[0], points: source.points, net: source.net,
      fromId: source.from.uniqueId, fromPin: source.from.pin,
      toId: source.to.uniqueId, toPin: source.to.pin};
    const preserveWires = (wires: any) => {
      const current = wireInventory(wires);
      if (new Set(wireIds).size !== wireIds.length || wireIds.some((id: string) => oldWires.has(id) || !current.has(id)) || current.size !== oldWires.size + plans.length ||
          [...oldWires].some(([id, observation]) => current.get(id) !== observation)) throw new Error('Existing wire changed or unexpected wire inventory');
    };
    result.immediate = await call('immediate-read', () => helpers.read(api, request.page));
    result.wires = JSON.parse(JSON.stringify(await call('wire-read', () => api.sch_PrimitiveWire.getAll())));
    preserveWires(result.wires);
    const verify = (after: any, wires: any[]) => batch
      ? helpers.verifyModule!(result.before, after, result.baseline_wires, wires, result.module_plan, wireIds)
      : helpers.verify(result.before, after, wires, expected);
    result.immediate_check = verify(result.immediate, result.wires);
    await context();result.saved = await call('save', () => api.sch_Document.save());
    if (result.saved !== true) throw new Error('Save must return true');
    await context();result.closed = await call('close', () => api.dmt_EditorControl.closeDocument(doc.tabId));
    if (result.closed !== true) throw new Error('Close must return true');
    result.reopened = await call('reopen-read', () => helpers.read(api, request.page));
    result.reopened_wires = JSON.parse(JSON.stringify(await call('reopen-wires', () => api.sch_PrimitiveWire.getAll())));
    preserveWires(result.reopened_wires);
    result.reopened_check = verify(result.reopened, result.reopened_wires);
    result.persistence_state = 'save-close-reopen-pin-net-segments-matched';
    // DRC findings remain findings; successful transport is never a clean gate.
    result.drc = await call('drc-details', () => api.sch_Drc.check(true, false, true));
    if (!Array.isArray(result.drc)) throw new Error('DRC detail array missing');
    const newFindings = findings(result.drc);
    const difference = (left: string[], right: string[]) => {
      const remaining = [...right];
      return left.filter(item => {const i = remaining.indexOf(item);if (i < 0) return true;remaining.splice(i, 1);return false;}).map(item => JSON.parse(item));
    };
    result.drc_delta = {added: difference(newFindings, oldFindings), removed: difference(oldFindings, newFindings),
      comparison: 'complete-finding-multiset', engineering_verified: false};
    const atoms = (items: any[]) => items.flatMap(item => item.primitives.length
      ? item.primitives.map((primitive: any) => canonical({...item, primitives: [primitive]})) : [canonical(item)]).sort();
    result.drc_primitive_delta = {added: difference(atoms(result.drc), atoms(result.baseline_drc)),
      removed: difference(atoms(result.baseline_drc), atoms(result.drc)), comparison: 'finding-per-primitive-multiset',
      limits: 'Diagnostic grouping only; no inference of electrical safety or causal attribution.'};
    result.drc_passed = await call('drc-gate', () => api.sch_Drc.check(true, false, false));
    if (typeof result.drc_passed !== 'boolean') throw new Error('DRC boolean missing');
    result.status = (batch ? 'module' : 'connection') + (result.drc_passed && result.drc.length === 0 ? '-persisted-drc-clean' : '-persisted-drc-findings');
  } catch (error) {result.error = error instanceof Error ? error.message : String(error);}
  return result;
}
