/** Resolve all selected instances afresh before compiling a module execution plan.
 * prepare is the compiled prepareModuleSourcePlan helper, supplied explicitly.
 */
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
