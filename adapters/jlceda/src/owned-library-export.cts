/** Fixed official SDK export, never imports/overwrites a library or edits a design. */
export function validateLibraryExportRequest(value: any, page: {project_uuid: string; page_uuid: string}) {
  const object = (v: any) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const id = (v: any) => typeof v === 'string' && /^(?:[a-f0-9]{16}|[a-f0-9]{32}|[a-f0-9]{64})$/.test(v);
  if (!object(value) || Object.keys(value).sort().join(',') !== 'devices,kind,libraryUuid,maxBytes,page,schema_version' ||
      value.schema_version !== 1 || value.kind !== 'owned-device-library-export-request' ||
      !object(value.page) || Object.keys(value.page).sort().join(',') !== 'page_uuid,project_uuid' ||
      !/^[a-f0-9]{64}$/.test(value.page.project_uuid) || !id(value.page.page_uuid) ||
      value.page.project_uuid !== page.project_uuid || value.page.page_uuid !== page.page_uuid || !(value.libraryUuid === page.project_uuid || value.libraryUuid === 'project') ||
      !Number.isSafeInteger(value.maxBytes) || value.maxBytes < 1 || value.maxBytes > 2 * 1048576 ||
      !Array.isArray(value.devices) || value.devices.length < 1 || value.devices.length > 128 ||
      new Set(value.devices.map((d: any) => d?.uuid)).size !== value.devices.length ||
      value.devices.some((d: any) => !object(d) || Object.keys(d).sort().join(',') !== 'libraryUuid,name,uuid' ||
        !id(d.uuid) || !id(d.libraryUuid) || typeof d.name !== 'string' || !d.name.trim() || d.name.length > 512 || /[\u0000-\u001f]/u.test(d.name)))
    throw Error('Invalid bounded library export request or page identity');
  return JSON.parse(JSON.stringify(value));
}

export async function exportOwnedDeviceLibrary(api: any, request: any) {
  // Request has already passed the fixed validator in the host. No source code input.
  const report: any = {schema_version: 1, kind: 'owned-device-library-export', status: 'incomplete',
    design_write: 'not-run', engineering_verified: false, request, steps: []};
  const clone = (v: any) => JSON.parse(JSON.stringify(v));
  const canonical = (v: any): string => JSON.stringify(v === undefined ? null : v !== null && typeof v === 'object'
    ? Array.isArray(v) ? v.map(x => JSON.parse(canonical(x)))
      : Object.fromEntries(Object.keys(v).sort().map(k => [k, JSON.parse(canonical(v[k]))])) : v);
  const call = async (label: string, action: () => Promise<any>) => {
    report.steps.push(label + '-started'); let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const r = await Promise.race([Promise.resolve().then(action), new Promise<never>((_r, reject) => {
        timer = setTimeout(() => reject(Error(label + ' timed out; no cancellation or replay')), 8000);
      })]); report.steps.push(label + '-returned'); return r;
    } finally {if (timer !== undefined) clearTimeout(timer);}
  };
  const sample = async () => {
    const project = await call('project-read', () => api.dmt_Project.getCurrentProjectInfo());
    if (project?.uuid !== request.page.project_uuid) throw Error('Export project changed');
    const devices = [];
    for (const expected of request.devices) {
      const d = await call('device-read', () => api.lib_Device.get(expected.uuid, request.libraryUuid));
      if (!d || d.uuid !== expected.uuid || d.libraryUuid !== expected.libraryUuid || d.name !== expected.name ||
          d.libraryType !== '3' || !d.association || !d.association.symbol)
        throw Error('Export device identity or symbol association mismatch');
      devices.push(clone(d));
    }
    if (canonical(devices).length > 262144) throw Error('Device inventory exceeds limit');
    return devices;
  };
  try {
    if (api.lib_LibrariesList?.getProjectLibraryUuid)
      report.observed_project_library = await call('project-library-read', () => api.lib_LibrariesList.getProjectLibraryUuid());
    report.before = await sample();
    const file = await call('device-export', () => api.sys_FileManager.getDeviceFileByDeviceUuid(
      request.devices.map((d: any) => d.uuid), request.libraryUuid, 'elibz2'));
    if (!file || typeof file.name !== 'string' || !file.name.endsWith('.elibz2') ||
        !Number.isSafeInteger(file.size) || file.size < 1 || file.size > request.maxBytes || typeof file.arrayBuffer !== 'function')
      throw Error('Missing, unsupported or oversized exported library file');
    const bytes = new Uint8Array(await call('file-bytes', () => file.arrayBuffer()));
    if (bytes.length !== file.size) throw Error('Export file size changed');
    const info = await call('library-info', () => api.sys_FileManager.extractLibInfo(file));
    if (!info || typeof info !== 'object' || Array.isArray(info) || canonical(info).length > 131072)
      throw Error('Library metadata unavailable or oversized');
    report.after = await sample();
    if (canonical(report.before) !== canonical(report.after)) throw Error('Export device inventory changed');
    let binary = '';
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    report.file = {name: file.name, size: bytes.length, base64: btoa(binary)};
    report.library_info = clone(info);
    report.archive_identity_verified = false;report.migration_ready = false;
    report.status = 'device-library-exported-unverified';
  } catch (error) {
    report.error = error instanceof Error ? error.message : String(error);
    if (error && typeof error === 'object') report.error_properties = Object.fromEntries(
      ['name', 'message', 'code', 'stack'].filter(k => typeof (error as any)[k] === 'string').map(k => [k, String((error as any)[k]).slice(0, 4096)]));
    try {
      const detail = JSON.stringify(error);
      report.error_detail = typeof detail === 'string' && detail.length <= 4096 ? JSON.parse(detail) : 'unavailable-or-oversized';
    } catch {report.error_detail = 'unserializable';}
  }
  return report;
}

/** Main-process validation before retaining binary output. Export is not migration acceptance. */
export function validateLibraryExportResult(value: any, request: any) {
  const canonical = (v: any): string => JSON.stringify(v === undefined ? null : v !== null && typeof v === 'object'
    ? Array.isArray(v) ? v.map(x => JSON.parse(canonical(x)))
      : Object.fromEntries(Object.keys(v).sort().map(k => [k, JSON.parse(canonical(v[k]))])) : v);
  if (value?.schema_version !== 1 || value.kind !== 'owned-device-library-export' || value.status !== 'device-library-exported-unverified' || value.archive_identity_verified !== false || value.migration_ready !== false ||
      value.design_write !== 'not-run' || value.engineering_verified !== false || canonical(value.request) !== canonical(request) ||
      !Array.isArray(value.before) || value.before.length !== request.devices.length || canonical(value.before) !== canonical(value.after) ||
      request.devices.some((d: any, i: number) => value.before[i]?.uuid !== d.uuid || value.before[i]?.libraryUuid !== d.libraryUuid || value.before[i]?.name !== d.name) ||
      !value.library_info || typeof value.library_info !== 'object' || Array.isArray(value.library_info) ||
      typeof value.file?.name !== 'string' || !value.file.name.endsWith('.elibz2') ||
      !Number.isSafeInteger(value.file.size) || value.file.size < 1 || value.file.size > request.maxBytes ||
      typeof value.file.base64 !== 'string' || value.file.base64.length !== Math.ceil(value.file.size / 3) * 4)
    throw Error('Library export result identity or bounded file mismatch');
  const bytes = Buffer.from(value.file.base64, 'base64');
  if (bytes.length !== value.file.size || bytes.toString('base64') !== value.file.base64)
    throw Error('Library export bytes are not canonical base64');
  return bytes;
}
