/** Inspect a PCB already focused in the editor. No open, selection, or save operation. */
export async function observeActivePcbPads(api: any, request: {
  project_uuid: string; pcb_uuid: string; designators: string[];
}) {
  const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max && v.trim() === v && !/[\x00-\x1f\x7f]/u.test(v);
  const uuid = (v: unknown) => typeof v === 'string' && /^(?:[a-f0-9]{16}|[a-f0-9]{32}|[a-f0-9]{64})$/u.test(v);
  if (!request || !uuid(request.project_uuid) || !uuid(request.pcb_uuid) || !Array.isArray(request.designators) || request.designators.length < 1 || request.designators.length > 16 || Array.from(request.designators).some(d => !text(d, 64)) || new Set(request.designators).size !== request.designators.length)
    throw Error('Invalid active PCB pad request');
  const {project_uuid, pcb_uuid} = request;
  const designators = [...request.designators];
  const context = async (tab?: string) => {
    const info = await api.dmt_SelectControl.getCurrentDocumentInfo();
    if (info?.documentType !== 3 || info.uuid !== pcb_uuid || info.parentProjectUuid !== project_uuid || !text(info.tabId, 256) || (tab !== undefined && info.tabId !== tab))
      throw Error('Active PCB tab identity mismatch');
    return info.tabId as string;
  };
  const tab_id = await context();
  const reader = api.pcb_PrimitiveComponent;
  const inventory = await reader.getAll();
  await context(tab_id);
  if (!Array.isArray(inventory) || inventory.length < 1 || inventory.length > 4096) throw Error('Invalid PCB component inventory');
  const ids = new Set<string>();
  const matches = new Map<string, string>();
  const wanted = new Set(designators);
  for (const component of inventory) {
    const id = component.getState_PrimitiveId();
    const designator = component.getState_Designator();
    if (!text(id, 512) || ids.has(id)) throw Error('Invalid or duplicate component primitive ID');
    ids.add(id);
    if (!wanted.has(designator)) continue;
    if (matches.has(designator)) throw Error('Ambiguous PCB component designator');
    matches.set(designator, id);
  }
  if (matches.size !== wanted.size) throw Error('Missing requested PCB component');
  const components = [];
  let resultSize = 0;
  for (const designator of designators) {
    const component_primitive_id = matches.get(designator)!;
    await context(tab_id);
    const rows = await reader.getAllPinsByPrimitiveId(component_primitive_id);
    await context(tab_id);
    if (!Array.isArray(rows) || rows.length < 1 || rows.length > 256) throw Error('Invalid PCB pad inventory');
    const pads = Array.from(rows, pad => {
      const primitive_id = pad.getState_PrimitiveId();
      if (!text(primitive_id, 512) || ids.has(primitive_id)) throw Error('Invalid or duplicate pad primitive ID');
      ids.add(primitive_id);
      if (pad.getState_ParentComponentPrimitiveId() !== component_primitive_id) throw Error('PCB pad parent mismatch');
      const pad_number = pad.getState_PadNumber();
      const net = pad.getState_Net();
      const x = pad.getState_X();
      const y = pad.getState_Y();
      const layer = pad.getState_Layer();
      const validLabel = (v: unknown, max: number) => v === undefined || (typeof v === 'string' && v.length <= max && !/[\x00-\x1f\x7f]/u.test(v));
      if (!validLabel(pad_number, 128) || !validLabel(net, 512) || !Number.isFinite(x) || !Number.isFinite(y) || ![1, 2, 12].includes(layer)) throw Error('Invalid PCB pad property');
      const row = {primitive_id, pad_number: pad_number ?? null, net: net ?? null, x, y, layer};
      resultSize += JSON.stringify(row).length;
      if (resultSize > 65536) throw Error('PCB pad response exceeds budget');
      return row;
    });
    components.push({designator, component_primitive_id, pads});
  }
  await context(tab_id);
  return {project_uuid, pcb_uuid, tab_id, components, engineering_verified: false as const};
}

/** Build JavaScript for the documented host script context. Return raw SDK coordinates. */
export function buildActivePcbPadScript(request: Parameters<typeof observeActivePcbPads>[1]) {
  const args = JSON.stringify(request).replace(/[\u2028\u2029]/gu, char => `\\u${char.charCodeAt(0).toString(16)}`);
  return `return await (${observeActivePcbPads.toString()})(eda, ${args});`;
}
