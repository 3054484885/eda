/** Resolve all selected instances afresh before compiling a module execution plan.
 * prepare is the compiled prepareModuleSourcePlan helper, supplied explicitly.
 */
export async function resolveOwnedExistingComponents(api: any, before: any, context: any, candidate: any, placements: any[]) {
  const c = candidate?.connectivity;
  if (!Array.isArray(c?.components) || !Array.isArray(placements) ||
      context?.projectId !== before.after?.parentProjectUuid || context?.pageId !== before.after?.uuid)
    throw Error('Existing component context mismatch');
  const placed = new Set(placements.map((p: any) => p.componentId));
  const net = JSON.parse(before.netlist), bindings = [];
  for (const component of c.components) {
    if (placed.has(component.id)) continue;
    const matches = before.components.filter((p: any) => p.designator === component.ref &&
      p.component?.uuid === component.device?.deviceUuid && p.component?.libraryUuid === component.device?.libraryUuid);
    if (matches.length !== 1) throw Error('Existing module component missing or ambiguous');
    const canvas = matches[0], n = net.components?.[canvas.uniqueId];
    const r = await api.sch_SourcePrimitiveComponent.get({projectId: context.projectId,
      schematicName: context.schematicName, pageName: context.pageName, designator: component.ref});
    const s = r?.value;
    if (r?.ok !== true || s?.primitiveId !== canvas.primitiveId || s.designator !== component.ref ||
        s.properties?.['Unique ID'] !== canvas.uniqueId || s.properties?.Device !== component.device.deviceUuid ||
        s.x !== canvas.x || s.y !== canvas.y || s.rotation !== canvas.rotation || s.mirror !== canvas.mirror ||
        s.subPartName !== canvas.subPartName || !Array.isArray(s.pins) || !Array.isArray(component.pins) ||
        !n?.pinInfoMap || n.props?.Device !== component.device.deviceUuid || n.props?.Designator !== component.ref ||
        s.pins.length !== component.pins.length || Object.keys(n.pinInfoMap).length !== component.pins.length ||
        new Set(s.pins.map((p: any) => p.pinNumber)).size !== s.pins.length ||
        component.pins.some((p: any) => {
          const sp = s.pins.find((v: any) => v.pinNumber === p.number), np = n.pinInfoMap[p.number];
          return !sp || !np || np.number !== p.number || np.net !== '' || np.name !== sp.pinName || p.name !== sp.pinName;
        })) throw Error('Existing component identity, pins or unconnected baseline mismatch');
    bindings.push({componentId: component.id, source: s});
  }
  return bindings;
}

export async function planOwnedSourceModule(api: any, before: any, request: any, prepare: Function, resolveBoundary?: typeof resolveOwnedBoundaryBindings, checkRoutes?: typeof verifyOwnedBoundaryRoutePins) {
  const {candidate, routes, context, boundaryBindings} = request ?? {};
  if (!candidate?.connectivity || context?.projectId !== before.after?.parentProjectUuid ||
      context?.pageId !== before.after?.uuid || !Array.isArray(candidate.connectivity.components))
    throw Error('Module context does not identify baseline page');
  const bindings = [];
  for (const component of candidate.connectivity.components) {
    const matches = before.components.filter((c: any) => c.designator === component.ref && c.component?.uuid === component.device?.deviceUuid &&
      c.component?.libraryUuid === component.device?.libraryUuid);
    if (matches.length !== 1) throw Error('Module target library or instance ambiguous');
    const r = await api.sch_SourcePrimitiveComponent.get({projectId: context.projectId,
      schematicName: context.schematicName, pageName: context.pageName, designator: component.ref});
    if (r?.ok !== true || r.value?.properties?.['Unique ID'] !== matches[0].uniqueId)
      throw Error('Source instance differs from baseline');
    bindings.push({componentId: component.id, source: r.value});
  }
  if (boundaryBindings?.length && !resolveBoundary) throw Error('Boundary bindings require fresh resolver');
  const verified = boundaryBindings?.length ? await resolveBoundary!(api, before, context, boundaryBindings) : [];
  const plan = prepare(candidate, bindings, routes, context, verified);
  if (verified.length) {
    if (!checkRoutes) throw Error('Boundary route pins require fresh clearance check');
    await checkRoutes(api, before, context, plan);
  }
  return plan;
}

/** Reconcile each declared anchor across the live canvas, Source and baseline ENET. */
export async function resolveOwnedBoundaryBindings(api: any, before: any, context: any, bindings: any[], wires?: any[]) {
  if (context?.projectId !== before.after?.parentProjectUuid || context?.pageId !== before.after?.uuid ||
      !Array.isArray(bindings) || !Array.isArray(before.components)) throw Error('Boundary context mismatch');
  const net = JSON.parse(before.netlist);
  if (net.projectId !== context.projectId) throw Error('Boundary ENET project mismatch');
  const verified = [];
  for (const b of bindings) {
    const a = b?.anchor;
    if (b?.mode !== 'existing-pin' || !a || ![a.primitiveId, a.uniqueId, a.designator, a.device, a.libraryUuid, a.pin,
        b.netId, b.targetNet].every(v => typeof v === 'string' && v.trim() && !/[\u0000-\u001f]/u.test(v)) ||
        ![a.x,a.y].every(v => Number.isFinite(v) && v % 5 === 0)) throw Error('Invalid boundary binding');
    const matches = before.components.filter((c: any) => c.designator === a.designator || c.uniqueId === a.uniqueId || c.primitiveId === a.primitiveId);
    const canvas = matches[0], enet = net.components?.[a.uniqueId];
    const pin = enet?.pinInfoMap?.[a.pin];
    if (matches.length !== 1 || canvas.designator !== a.designator || canvas.uniqueId !== a.uniqueId || canvas.primitiveId !== a.primitiveId ||
        canvas.component?.uuid !== a.device || canvas.component?.libraryUuid !== a.libraryUuid ||
        enet?.props?.Designator !== a.designator || enet?.props?.Device !== a.device ||
        !pin || pin.number !== a.pin || pin.net !== b.targetNet || typeof pin.name !== 'string') throw Error('Boundary canvas or ENET anchor mismatch');
    const r = await api.sch_SourcePrimitiveComponent.get({projectId: context.projectId, schematicName: context.schematicName,
      pageName: context.pageName, designator: a.designator});
    const s = r?.value, pins = Array.isArray(s?.pins) ? s.pins.filter((p: any) => p?.pinNumber === a.pin) : [];
    if (r?.ok !== true || !s || s.primitiveId !== a.primitiveId || s.designator !== a.designator || s.properties?.Device !== a.device ||
        s.properties?.['Unique ID'] !== a.uniqueId || s.x !== canvas.x || s.y !== canvas.y || s.rotation !== canvas.rotation ||
        s.mirror !== canvas.mirror || s.subPartName !== canvas.subPartName || pins.length !== 1 || pins[0].pinName !== pin.name ||
        pins[0].x !== a.x || pins[0].y !== a.y) throw Error('Boundary Source anchor changed or ambiguous');
    if (wires !== undefined && (!Array.isArray(wires) || !wires.some(w => w?.net === b.targetNet &&
      Array.isArray(w.line) && w.line.length >= 4 && w.line.length % 4 === 0 && w.line.every(Number.isFinite) &&
      w.line.some((x: number, i: number) => i % 2 === 0 && x === a.x && w.line[i + 1] === a.y))))
      throw Error('Boundary anchor has no existing target wire endpoint');
    verified.push(b);
  }
  return verified;
}

/** Fail before mutation if a planned segment would meet another actual page pin. */
export async function verifyOwnedBoundaryRoutePins(api: any, before: any, context: any, plan: any) {
  if (context?.projectId !== before.after?.parentProjectUuid || context?.pageId !== before.after?.uuid ||
      !Array.isArray(before.components) || !Array.isArray(plan?.connections) || !plan.connections.length)
    throw Error('Boundary route pin check context mismatch');
  const enet = JSON.parse(before.netlist);
  if (enet.projectId !== context.projectId || Object.keys(enet.components ?? {}).length !== before.components.length)
    throw Error('Boundary route check requires complete ENET and canvas inventory');
  const seen = new Set<string>();
  for (const c of before.components) {
    const part = enet.components?.[c.uniqueId];
    if (!c.uniqueId || seen.has(c.uniqueId) || !part?.pinInfoMap || !c.designator || !c.component?.uuid ||
        part.props?.Device !== c.component.uuid || part.props?.Designator !== c.designator)
      throw Error('Boundary route pin inventory has missing or duplicate component');
    seen.add(c.uniqueId);
    const r = await api.sch_SourcePrimitiveComponent.get({projectId: context.projectId,
      schematicName: context.schematicName, pageName: context.pageName, designator: c.designator});
    const s = r?.value;
    if (r?.ok !== true || !s || s.designator !== c.designator || s.primitiveId !== c.primitiveId ||
        s.properties?.['Unique ID'] !== c.uniqueId || s.properties?.Device !== c.component.uuid ||
        s.x !== c.x || s.y !== c.y || s.rotation !== c.rotation || s.mirror !== c.mirror || s.subPartName !== c.subPartName ||
        !Array.isArray(s.pins) || s.pins.length !== Object.keys(part.pinInfoMap).length ||
        new Set(s.pins.map((p: any) => p?.pinNumber)).size !== s.pins.length)
      throw Error('Boundary route check requires complete Source pins: ' + c.designator);
    for (const p of s.pins) {
      const info = part.pinInfoMap[p?.pinNumber];
      if (!p || !info || info.number !== p.pinNumber || info.name !== p.pinName || !Number.isFinite(p.x) || !Number.isFinite(p.y))
        throw Error('Unknown boundary route pin geometry: ' + c.designator);
      for (const route of plan.connections) {
        for (let i = 1; i < route.points.length; i++) {
          const a = route.points[i - 1], b = route.points[i];
          if (p.x < Math.min(a[0], b[0]) || p.x > Math.max(a[0], b[0]) ||
              p.y < Math.min(a[1], b[1]) || p.y > Math.max(a[1], b[1])) continue;
          const starts = i === 1 && p.x === a[0] && p.y === a[1] && route.from.uniqueId === c.uniqueId && route.from.pin === p.pinNumber;
          const ends = i === route.points.length - 1 && p.x === b[0] && p.y === b[1] && route.to.uniqueId === c.uniqueId && route.to.pin === p.pinNumber;
          if (!starts && !ends) throw Error('Planned route touches an unrelated pin: ' + c.designator + '.' + p.pinNumber);
        }
      }
    }
  }
  return {status: 'boundary-route-no-unintended-page-pin-contact', components: seen.size};
}
