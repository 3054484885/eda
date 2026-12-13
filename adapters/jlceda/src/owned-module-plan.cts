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

export async function planOwnedSourceModule(api: any, before: any, request: any, prepare: Function) {
  const {candidate, routes, context} = request ?? {};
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
  return prepare(candidate, bindings, routes, context);
}
