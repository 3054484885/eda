import type { EnetSide } from './independent-revision-witness-verifier.js';

export type ActiveEnetRequest = {side: EnetSide; project_uuid: string; document_uuid: string; expected_tab_id?: string};

/** Capture the SDK File without invoking the host's file picker or writing a design. */
export async function exportActiveEnet(eda: any, request: ActiveEnetRequest) {
  const id = (v: unknown) => typeof v === 'string' && /^(?:[a-f0-9]{16}|[a-f0-9]{32}|[a-f0-9]{64})$/u.test(v);
  if (!request || (request.side !== 'schematic' && request.side !== 'pcb') || !id(request.project_uuid) || !id(request.document_uuid))
    throw Error('Invalid active ENET request');
  const {side, project_uuid, document_uuid} = request;
  const type = side === 'schematic' ? 1 : 3;
  const call = async <T>(label: string, run: () => Promise<T>): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([Promise.resolve().then(run), new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error(`${label} timed out; do not replay while outcome is unknown`)), 8000);
      })]);
    } finally { if (timer !== undefined) clearTimeout(timer); }
  };
  const context = async (tab?: string) => {
    const doc = await call<any>('Document identity', () => eda.dmt_SelectControl.getCurrentDocumentInfo());
    if (doc?.uuid !== document_uuid || doc.parentProjectUuid !== project_uuid || doc.documentType !== type ||
        typeof doc.tabId !== 'string' || !doc.tabId || doc.tabId.length > 256 || doc.tabId.trim() !== doc.tabId ||
        /[\x00-\x1f\x7f]/u.test(doc.tabId) || (tab !== undefined && doc.tabId !== tab))
      throw Error('Active ENET document identity changed');
    return doc.tabId as string;
  };
  const tab_id = await context(request.expected_tab_id);
  const exporter = side === 'schematic' ? eda.sch_ManufactureData : eda.pcb_ManufactureData;
  if (typeof exporter?.getNetlistFile !== 'function') throw Error('Active ENET file export unavailable');
  const file = await call<any>('ENET export', () => exporter.getNetlistFile(`m41-${side}`, 'JLCEDA'));
  const size = file?.size;
  if (!Number.isSafeInteger(size) || size < 1 || size > 4 * 1024 * 1024 || typeof file.arrayBuffer !== 'function')
    throw Error('Missing, empty or oversized ENET file');
  const buffer = await call<unknown>('ENET file bytes', () => file.arrayBuffer());
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength !== size) throw Error('ENET file length changed');
  await context(tab_id);
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 8192) binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  return {schema_version: 1 as const, kind: 'active-enet-file' as const, side, project_uuid, document_uuid, tab_id,
    byte_length: bytes.length, base64: btoa(binary)};
}

/** Build the fixed read-only script for the documented EDA extension context. */
export function buildActiveEnetScript(request: ActiveEnetRequest) {
  const args = JSON.stringify(request).replace(/[\u2028\u2029]/gu, c => `\\u${c.charCodeAt(0).toString(16)}`);
  return `return await (${exportActiveEnet.toString()})(eda, ${args});`;
}
