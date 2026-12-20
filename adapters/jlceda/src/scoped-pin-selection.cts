/** Read selected primitive IDs from one already-open PCB in an isolated host.
 * Keep all helpers inside the function: the host embeds its compiled source.
 */
export async function captureScopedPinSelection(api: any, input: unknown) {
  const object = (v: unknown): v is Record<string, unknown> =>
    v !== null && typeof v === 'object' && !Array.isArray(v) &&
    (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
  const text = (v: unknown, max: number): v is string =>
    typeof v === 'string' && v.length >= 1 && v.length <= max && v === v.trim() && !/[\x00-\x1f\x7f]/u.test(v);
  const uuid = (v: unknown): v is string => typeof v === 'string' && /^(?:[a-f0-9]{16}|[a-f0-9]{32}|[a-f0-9]{64})$/u.test(v);
  // board_uuid is the PCB document UUID, not the enclosing project-tree board ID.
  if (!object(input) || !['board_uuid,cases,project_uuid', 'board_uuid,cases,inventory_only,project_uuid'].includes(Object.keys(input).sort().join(',')) || ('inventory_only' in input && input.inventory_only !== true) ||
      !uuid(input.board_uuid) || !uuid(input.project_uuid) || !Array.isArray(input.cases) ||
      input.cases.length < 1 || input.cases.length > 96) throw Error('Invalid bounded PCB pin selection request');
  const { board_uuid, project_uuid } = input;
  const caseIds = new Set<string>();
  const cases = Array.from(input.cases, c => {
    if (!object(c) || Object.keys(c).sort().join(',') !== 'case_id,designator,pin_number' ||
        !text(c.case_id, 64) || !text(c.designator, 64) || !text(c.pin_number, 64) ||
        /_/u.test(c.designator) || /_/u.test(c.pin_number) || caseIds.has(c.case_id))
      throw Error('Invalid or duplicate PCB pin selection case');
    caseIds.add(c.case_id);
    return { case_id: c.case_id, designator: c.designator, pin_number: c.pin_number };
  });

  const context = async (expectedTab?: string) => {
    const d = await api.dmt_SelectControl.getCurrentDocumentInfo();
    if (d?.documentType !== 3 || d.uuid !== board_uuid || d.parentProjectUuid !== project_uuid ||
        !text(d.tabId, 256) || (expectedTab !== undefined && d.tabId !== expectedTab))
      throw Error('PCB pin selection document context mismatch');
    return d.tabId as string;
  };
  const select = api.pcb_SelectControl;
  const tab_id = await context();
  let serializedRows = 0;
  const account = (row: unknown) => {
    serializedRows += JSON.stringify(row).length;
    if (serializedRows > 65536) throw Error('PCB pin selection aggregate response exceeds budget');
  };

  // Capture the SDK's independently enumerated component pads before changing the selection.
  const requestedDesignators = new Set(cases.map(c => c.designator));
  const components = api.pcb_PrimitiveComponent;
  await context(tab_id);
  const allComponents: unknown = await components.getAll();
  await context(tab_id);
  if (!Array.isArray(allComponents) || allComponents.length < 1 || allComponents.length > 4096)
    throw Error('Invalid or oversized PCB component inventory');
  const componentIds = new Set<string>();
  const requestedComponents = new Map<string, string>();
  for (const component of allComponents) {
    const id: unknown = component.getState_PrimitiveId();
    if (!text(id, 512) || componentIds.has(id)) throw Error('Invalid or duplicate PCB component primitive ID');
    componentIds.add(id);
    const designator: unknown = component.getState_Designator();
    if (typeof designator !== 'string' || !requestedDesignators.has(designator)) continue;
    if (requestedComponents.has(designator)) throw Error('Ambiguous PCB component designator');
    requestedComponents.set(designator, id);
  }
  if (requestedComponents.size !== requestedDesignators.size) throw Error('Missing requested PCB component designator');
  const padIds = new Set<string>();
  const component_pads = [];
  for (const designator of requestedDesignators) {
    const component_primitive_id = requestedComponents.get(designator)!;
    await context(tab_id);
    const found: unknown = await components.getAllPinsByPrimitiveId(component_primitive_id);
    await context(tab_id);
    if (!Array.isArray(found) || found.length < 1 || found.length > 256)
      throw Error('Invalid or oversized PCB component pad inventory');
    const pads = Array.from(found, pad => {
      const primitive_id: unknown = pad.getState_PrimitiveId();
      const parent_component_primitive_id: unknown = pad.getState_ParentComponentPrimitiveId();
      const pad_number: unknown = pad.getState_PadNumber();
      if (!text(primitive_id, 512) || componentIds.has(primitive_id) || padIds.has(primitive_id))
        throw Error('Invalid or duplicate PCB component pad primitive ID');
      if (parent_component_primitive_id !== component_primitive_id) throw Error('PCB pad parent component mismatch');
      if (pad_number !== undefined && (typeof pad_number !== 'string' || pad_number.length > 128 || /[\x00-\x1f\x7f]/u.test(pad_number)))
        throw Error('Invalid PCB pad number');
      padIds.add(primitive_id);
      return { primitive_id, parent_component_primitive_id, pad_number: pad_number === undefined ? null : pad_number };
    });
    const row = { designator, component_primitive_id, pads };
    account(row);
    component_pads.push(row);
  }
  const readIds = async () => {
    await context(tab_id);
    const ids: unknown = await select.getAllSelectedPrimitives_PrimitiveId();
    await context(tab_id);
    if (!Array.isArray(ids) || ids.length > 256 || Array.from(ids).some(id => !text(id, 512)) ||
        new Set(ids).size !== ids.length) throw Error('Invalid or oversized PCB selection readback');
    return Array.from(ids) as string[];
  };
  const reset = async () => {
    await context(tab_id);
    // The postcondition is independent of the method's diagnostic return value.
    await select.clearSelected();
    if ((await readIds()).length !== 0) throw Error('PCB selection did not clear');
  };
  const observations = [];
  for (const c of input.inventory_only === true ? [] : cases) {
    let failed = false;
    let failure: unknown;
    try {
      await reset();
      await context(tab_id);
      const triggered: unknown = await select.doCrossProbeSelect(undefined,
        [`${c.designator}_${c.pin_number}`], undefined, false, true);
      if (typeof triggered !== 'boolean') throw Error('Invalid PCB cross-probe diagnostic');
      const observation = { ...c, triggered, selected_primitive_ids: await readIds() };
      account(observation);
      observations.push(observation);
    } catch (error) {
      failed = true;
      failure = error;
      throw error;
    } finally {
      try {
        // Do not clear whichever unrelated tab gained focus during the probe.
        await reset();
      } catch (cleanup) {
        if (failed) throw new AggregateError([failure, cleanup], 'PCB pin selection and cleanup failed');
        throw cleanup;
      }
    }
  }
  return { schema_version: 2, kind: input.inventory_only === true ? 'scoped-pcb-pad-inventory-observation' : 'scoped-pcb-pin-selection-observation',
    project_uuid, board_uuid, tab_id, observations, component_pads, engineering_verified: false };
}
