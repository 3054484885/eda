/** Narrow typed write experiment. Caller supplies a separately owned project copy.
 * No retry or automatic rollback: partial mutations remain in the returned journal.
 */
export async function writeOwnedStub(api: any, readPage: (api: any, request: any) => Promise<any>,
  request: {project_uuid: string; page_uuid: string; source_unique_id: string; x: number; y: number; pin_number: string; net: string}) {
  const report: any = {schema_version: 1, kind: 'owned-schematic-stub-write', status: 'incomplete', steps: [], persistence_verified: false,
    engineering_verified: false, mutation_state: 'not-started', scope: 'one-component-one-named-stub', request};
  const copy = (v: any): any => {if (v === undefined) throw new Error('Missing typed result');return JSON.parse(JSON.stringify(v));};
  const mark = (step: string) => {report.steps.push(step);};
  const bounded = async (operation: Promise<any>, label: string) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {return await Promise.race([operation, new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(label + ' timed out; pending operation not cancelled, no retry')), 6000);
    })]);} finally {if (timer !== undefined) clearTimeout(timer);}
  };
  const requireTrue = (v: unknown, label: string) => {if (v !== true) throw new Error(label + ' must return true');};
  try {
    if (!request || !Number.isFinite(request.x) || !Number.isFinite(request.y) || request.x % 5 || request.y % 5 ||
        typeof request.source_unique_id !== 'string' || !request.source_unique_id || typeof request.pin_number !== 'string' || !request.pin_number ||
        typeof request.net !== 'string' || !/^[A-Z][A-Z0-9_]{0,47}$/.test(request.net) || request.net.trim() !== request.net) throw new Error('Invalid explicit write request');
    mark('baseline-read-started');
    const before = await bounded(readPage(api, request), 'Baseline read');report.before = before;mark('baseline-read-returned');
    const baseline = JSON.parse(before.netlist);
    if (Object.values(baseline.components).some((c: any) => Object.values(c.pinInfoMap ?? {}).some((p: any) => p.net === request.net)))
      throw new Error('Probe net already exists');
    const sources = before.components.filter((p: any) => p.uniqueId === request.source_unique_id);
    if (sources.length !== 1) throw new Error('Source instance missing or ambiguous');
    const source = sources[0];
    if (typeof source.component?.uuid !== 'string' || typeof source.component?.libraryUuid !== 'string' || typeof source.subPartName !== 'string')
      throw new Error('Explicit device reference required');
    // A document's historical reference does not prove the source library is installed.
    // Resolve it before entering the mutating API, which may otherwise wait indefinitely.
    const device = await bounded(api.lib_Device.get(source.component.uuid, source.component.libraryUuid), 'Source library device');
    if (!device || typeof device.uuid !== 'string' || !device.uuid.trim() || typeof device.libraryUuid !== 'string' ||
        !device.libraryUuid.trim() || device.uuid !== source.component.uuid || device.libraryUuid !== source.component.libraryUuid)
      throw new Error('Source library device unavailable or identity mismatched; creation not attempted');
    // Only this horizontal two-pin fixture geometry is presently supported.
    const live = await bounded(api.sch_PrimitiveComponent.getAll('part', false), 'Live parts');
    const template = live.filter((p: any) => p.getState_UniqueId() === request.source_unique_id);
    if (template.length !== 1) throw new Error('Live source changed');
    const sourcePins = copy(await bounded(template[0].getAllPins(), 'Source pins'));
    if (sourcePins.length !== 2 || !sourcePins.every((p: any) => p.y === source.y && Math.abs(p.x - source.x) === 20))
      throw new Error('Unsupported source pin geometry');
    mark('wire-inventory-started');
    const wires = copy(await bounded(api.sch_PrimitiveWire.getAll(), 'Wire inventory'));report.wires_before = wires;mark('wire-inventory-returned');
    const box = {left: request.x - 50, right: request.x + 70, bottom: request.y - 50, top: request.y + 50};
    if (before.components.some((p: any) => !Number.isFinite(p.x) || !Number.isFinite(p.y) ||
        (p.x >= box.left - 50 && p.x <= box.right + 50 && p.y >= box.bottom - 50 && p.y <= box.top + 50)))
      throw new Error('Experiment area is not isolated from existing component anchors');
    for (const wire of wires) {
      const lines = Array.isArray(wire.line?.[0]) ? wire.line : [wire.line];
      for (const line of lines) {
        if (!Array.isArray(line) || line.length < 4 || line.length % 2 || !line.every(Number.isFinite)) throw new Error('Unknown wire geometry');
        const xs = line.filter((_v: number, i: number) => i % 2 === 0), ys = line.filter((_v: number, i: number) => i % 2 === 1);
        if (Math.max(...xs) >= box.left && Math.min(...xs) <= box.right && Math.max(...ys) >= box.bottom && Math.min(...ys) <= box.top)
          throw new Error('Experiment area intersects an existing wire bounding box');
      }
    }
    const context = async () => {
      const d = await bounded(api.dmt_SelectControl.getCurrentDocumentInfo(), 'Document context');
      if (d?.uuid !== request.page_uuid || d.parentProjectUuid !== request.project_uuid || d.documentType !== 1) throw new Error('Write context changed');
    };
    await context();mark('component-create-started');
    report.mutation_state = 'unknown';
    const created = await bounded(api.sch_PrimitiveComponent.create(source.component, request.x, request.y, source.subPartName, 0, false, true, true), 'Component create');
    report.created = copy(created);mark('component-create-returned');
    const id = created?.getState_UniqueId();
    if (typeof id !== 'string' || !id || before.components.some((c: any) => c.uniqueId === id)) throw new Error('New instance identity missing or reused');
    report.created_unique_id = id;
    const pins = copy(await bounded(created.getAllPins(), 'Created pins'));report.created_pins = pins;
    const selected = pins.filter((p: any) => p.pinNumber === request.pin_number);
    if (pins.length !== 2 || selected.length !== 1 || !pins.every((p: any) => p.y === request.y && Math.abs(p.x - request.x) === 20))
      throw new Error('Created instance pin geometry mismatch');
    const pin = selected[0], endX = pin.x + (pin.x > request.x ? 30 : -30);
    await context();mark('wire-create-started');
    report.created_wire = copy(await bounded(api.sch_PrimitiveWire.create([pin.x, pin.y, endX, pin.y], request.net), 'Wire create'));
    report.steps.push('wire-create-returned');
    const check = (reading: any) => {
      if (reading.components.length !== before.components.length + 1) throw new Error('Unexpected component inventory');
      const n = JSON.parse(reading.netlist), c = n.components[id];
      if (!c || c.props.Device !== source.component.uuid || c.pinInfoMap?.[request.pin_number]?.net !== request.net || Object.keys(c.pinInfoMap).length !== 2)
        throw new Error('New instance netlist mismatch');
      for (const [key, old] of Object.entries(baseline.components) as Array<[string, any]>) {
        const current = n.components[key];
        if (!current || current.props.Device !== old.props.Device || current.props.Designator !== old.props.Designator ||
            JSON.stringify(current.pinInfoMap) !== JSON.stringify(old.pinInfoMap)) throw new Error('Existing pin or identity changed');
      }
      const placed = reading.components.find((p: any) => p.uniqueId === id);
      if (placed?.x !== request.x || placed?.y !== request.y) throw new Error('Created placement mismatch');
    };
    report.immediate = await bounded(readPage(api, request), 'Immediate read');check(report.immediate);
    await context();report.steps.push('save-started');
    report.saved = await bounded(api.sch_Document.save(), 'Save');requireTrue(report.saved, 'Save');report.steps.push('save-returned');
    const d = await bounded(api.dmt_SelectControl.getCurrentDocumentInfo(), 'Close context');await context();
    report.closed = await bounded(api.dmt_EditorControl.closeDocument(d.tabId), 'Close');requireTrue(report.closed, 'Close');report.steps.push('close-returned');
    report.reopened = await bounded(readPage(api, request), 'Reopen read');check(report.reopened);report.steps.push('reopen-read-matched');
    report.status = 'save-close-reopen-read-matched';
    report.mutation_state = 'observed-after-reopen';
    // A fresh process from on-disk files remains a separate acceptance step.
  } catch (error) {report.error = error instanceof Error ? error.message : String(error);}
  return report;
}
