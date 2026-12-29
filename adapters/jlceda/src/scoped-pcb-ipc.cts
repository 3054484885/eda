import type {PadRead} from './pcb-pad-nets.cjs';

/** Fixed renderer function, serialized into the owned editor. */
export async function captureScopedPcbIpc(eda: any, pads: PadRead) {
  const {project_uuid, board_uuid: pcb_uuid, tab_id} = pads;
  const check = async () => {
    const doc = await eda.dmt_SelectControl.getCurrentDocumentInfo();
    const pcb = await eda.dmt_Pcb.getCurrentPcbInfo();
    if (doc?.documentType !== 3 || doc.uuid !== pcb_uuid || doc.parentProjectUuid !== project_uuid ||
        doc.tabId !== tab_id || pcb?.itemType !== 'PCB' || pcb.uuid !== pcb_uuid ||
        pcb.parentProjectUuid !== project_uuid) throw Error('Scoped IPC PCB context changed');
  };
  const manufacture = eda.pcb_ManufactureData;
  if (typeof manufacture?.getIpcD356AFile !== 'function') throw Error('Scoped IPC getter unavailable');
  const readIpc = async () => {
    await check();
    const file = await manufacture.getIpcD356AFile();
    if (!file || !Number.isSafeInteger(file.size) || file.size < 1 || file.size > 524288 ||
        typeof file.arrayBuffer !== 'function') throw Error('Scoped IPC file unavailable or exceeds byte budget');
    const buffer = await file.arrayBuffer();
    if (!(buffer instanceof ArrayBuffer) || buffer.byteLength !== file.size) throw Error('Scoped IPC file byte size mismatch');
    const bytes = new Uint8Array(buffer);
    const parts: string[] = [];
    for (let i = 0; i < bytes.length; i += 8192) parts.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
    await check();
    return {size: bytes.length, base64: btoa(parts.join(''))};
  };
  const total = pads.components.reduce((sum, component) => sum + component.pads.length, 0);
  if (total < 1 || total > 4096 || pads.components.length > 256) throw Error('Scoped IPC pad inventory exceeds budget');
  const coordinates = async () => {
    const rows = [];
    for (const component of pads.components) {
      await check();
      const pins = await eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId(component.id);
      if (!Array.isArray(pins) || pins.length !== component.pads.length) throw Error('Scoped IPC pad inventory changed');
      const expected = new Map(component.pads.map(pad => [pad.id, pad]));
      for (const pin of pins) {
        const primitive_id = pin.getState_PrimitiveId(), prior = expected.get(primitive_id);
        const number = pin.getState_PadNumber(), net = pin.getState_Net();
        const x = pin.getState_X(), y = pin.getState_Y();
        if (!prior || pin.getState_ParentComponentPrimitiveId() !== component.id ||
            number !== prior.number || net !== prior.net || ![x, y].every(v => Number.isFinite(v) && Math.abs(v) <= 1e9))
          throw Error('Scoped IPC pad identity, net or coordinates changed');
        expected.delete(primitive_id);
        rows.push({component_id: component.id, primitive_id, designator: component.designator, number, net, x, y});
      }
    }
    await check();
    return rows.sort((a, b) => a.component_id < b.component_id ? -1 : a.component_id > b.component_id ? 1
      : a.primitive_id < b.primitive_id ? -1 : a.primitive_id > b.primitive_id ? 1 : 0);
  };
  const ipc_before = await readIpc();
  const first = await coordinates();
  const second = await coordinates();
  if (JSON.stringify(first) !== JSON.stringify(second)) throw Error('Scoped IPC pad coordinates changed between samples');
  const ipc_after = await readIpc();
  return {project_uuid, pcb_uuid, tab_id, ipc_before, ipc_after, pads: first};
}
