/** Fixed workflow around the tested typed Source connection. Host caller must own
 * the full project copy, IPC correlation, deadline and process teardown.
 * Helpers are explicit so the compiled body can run in the official command space.
 */
export async function runOwnedSourceConnection(api: any, request: any, helpers: {
  read: (api: any, target: any) => Promise<any>;
  connect: (api: any, plan: any) => Promise<any>;
  verify: (before: any, after: any, wires: any[], expected: any) => any;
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
    if (!request || request.schema_version !== 1 || !request.page || !request.connection ||
        request.page.project_uuid !== request.connection.projectId) throw new Error('Page and plan project mismatch');
    result.before = await call('baseline', () => helpers.read(api, request.page));
    const doc = result.before.after;
    if (!doc || doc.uuid !== request.page.page_uuid || doc.parentProjectUuid !== request.page.project_uuid ||
        typeof doc.tabId !== 'string' || !doc.tabId || doc.documentType !== 1) throw new Error('Baseline document identity mismatch');
    const pages = result.before.project?.data?.flatMap((b: any) => b.itemType === 'Board' && b.schematic?.name === request.connection.schematicName
      && Array.isArray(b.schematic.page) ? b.schematic.page : []) ?? [];
    if (pages.filter((p: any) => p.uuid === doc.uuid && p.name === request.connection.pageName).length !== 1)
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
    await context();
    // Conservatively unknown before entering a helper that can start a mutation.
    result.mutation_state = 'unknown';
    result.connection = await call('connection', () => helpers.connect(api, request.connection));
    result.mutation_state = result.connection.mutation_state;
    if (result.connection.status !== 'source-connection-pending-fresh-verification') throw new Error('Connection incomplete');
    result.consistency = await call('consistency', () => api.sch_Document.waitForAllDocsConsistent({timeoutMs: 5000}));
    if (result.consistency?.ok !== true) throw new Error('Canvas consistency not established');
    const expected = {wireId: result.connection.add.value.primitiveId, points: request.connection.points, net: request.connection.net,
      fromId: request.connection.from.uniqueId, fromPin: request.connection.from.pin,
      toId: request.connection.to.uniqueId, toPin: request.connection.to.pin};
    const preserveWires = (wires: any) => {
      const current = wireInventory(wires);
      if (oldWires.has(expected.wireId) || !current.has(expected.wireId) || current.size !== oldWires.size + 1 ||
          [...oldWires].some(([id, observation]) => current.get(id) !== observation)) throw new Error('Existing wire changed or unexpected wire inventory');
    };
    result.immediate = await call('immediate-read', () => helpers.read(api, request.page));
    result.wires = JSON.parse(JSON.stringify(await call('wire-read', () => api.sch_PrimitiveWire.getAll())));
    preserveWires(result.wires);
    result.immediate_check = helpers.verify(result.before, result.immediate, result.wires, expected);
    await context();result.saved = await call('save', () => api.sch_Document.save());
    if (result.saved !== true) throw new Error('Save must return true');
    await context();result.closed = await call('close', () => api.dmt_EditorControl.closeDocument(doc.tabId));
    if (result.closed !== true) throw new Error('Close must return true');
    result.reopened = await call('reopen-read', () => helpers.read(api, request.page));
    result.reopened_wires = JSON.parse(JSON.stringify(await call('reopen-wires', () => api.sch_PrimitiveWire.getAll())));
    preserveWires(result.reopened_wires);
    result.reopened_check = helpers.verify(result.before, result.reopened, result.reopened_wires, expected);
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
    result.status = result.drc_passed && result.drc.length === 0 ? 'connection-persisted-drc-clean' : 'connection-persisted-drc-findings';
  } catch (error) {result.error = error instanceof Error ? error.message : String(error);}
  return result;
}
