import {requireFolderPersistSnapshot} from './folder-persist-snapshot.cjs';

/** Clone exact observed project-library parts through typed Source.add.
 * Translation only: preserves the template rotation/mirror/subpart. Source.add
 * properties overwrite the complete business table; omit structural reserved keys.
 * Explicit caller owns project copy, serial session, deadlines and teardown.
 */
export async function placeOwnedSourceComponents(api: any, before: any, request: any, checkPersistSnapshot = requireFolderPersistSnapshot) {
  const report: any = {schema_version: 1, kind: 'owned-source-component-placement', status: 'incomplete',
    mutation_state: 'not-started', engineering_verified: false, persistence_verified: false, placements: [], steps: []};
  const call = async (label: string, action: () => Promise<any>) => {
    report.steps.push(label + '-started');let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const r = await Promise.race([Promise.resolve().then(action), new Promise<never>((_r, reject) => {
        timer = setTimeout(() => reject(Error(label + ' timed out; no cancellation or replay')), 8000);
      })]);report.steps.push(label + '-returned');return r;
    } finally {if (timer !== undefined) clearTimeout(timer);}
  };
  const text = (s: any) => typeof s === 'string' && s.trim() === s && s.length > 0 && !/[\u0000-\u001f]/u.test(s);
  const grid = (n: any) => Number.isSafeInteger(n) && n % 5 === 0;
  const business = (properties: any) => Object.fromEntries(Object.entries(properties).filter(([k]) =>
    !['Designator', 'Unique ID', 'Group ID', 'Channel ID', 'Reuse Block'].includes(k)).sort(([a], [b]) => a.localeCompare(b)));
  const reserved = ['Symbol', 'SymbolName', 'Device', 'DeviceName', 'Devices', 'Footprint', 'FootprintName', 'Footprints', 'Unique ID'];
  const value = (r: any) => {if (r?.ok !== true || !r.value || typeof r.value !== 'object') throw Error('Source response rejected');return r.value;};
  try {
    const {context, placements, preflightOnly} = request ?? {};
    const doc = before?.after;
    if (!context || !/^[a-f0-9]{64}$/.test(context.projectId) || !text(context.schematicName) || !text(context.pageName) ||
        context.pageId !== doc?.uuid || context.projectId !== doc?.parentProjectUuid || doc?.documentType !== 1 || !text(doc?.tabId) ||
        !Array.isArray(before.components) || !Array.isArray(placements) || placements.length < 1 || placements.length > 128 ||
        (preflightOnly !== undefined && typeof preflightOnly !== 'boolean')) throw Error('Invalid placement request');
    const pages = before.project?.data?.flatMap((b: any) => b.itemType === 'Board' && b.schematic?.name === context.schematicName &&
      Array.isArray(b.schematic.page) ? b.schematic.page : []) ?? [];
    if (pages.filter((p: any) => p.uuid === context.pageId && p.name === context.pageName).length !== 1) throw Error('Placement source page mismatch');
    const identity = {projectId: context.projectId, schematicName: context.schematicName, pageName: context.pageName};
    const refs = new Set(before.components.map((c: any) => c.designator));
    const ids = new Set(before.components.map((c: any) => c.uniqueId));
    const primitiveIds = new Set(before.components.map((c: any) => c.primitiveId));
    const componentIds = new Set();
    const contextCheck = async () => {
      const d = await call('context', () => api.dmt_SelectControl.getCurrentDocumentInfo());
      if (d?.uuid !== doc.uuid || d.tabId !== doc.tabId || d.parentProjectUuid !== doc.parentProjectUuid || d.documentType !== 1)
        throw Error('Active placement document changed');
    };
    // Validate all declarations before any Source lookup, then resolve all before first mutation.
    for (const p of placements) {
      if (!p || Object.keys(p).some(k => !['componentId', 'designator', 'template', 'x', 'y'].includes(k)) ||
          !text(p.componentId) || componentIds.has(p.componentId) || !text(p.designator) || !/^[A-Z][A-Z0-9_]*[0-9]$/.test(p.designator) ||
          refs.has(p.designator) || !grid(p.x) || !grid(p.y) || !p.template ||
          Object.keys(p.template).some(k => !['designator', 'uniqueId', 'deviceUuid', 'libraryUuid', 'name', 'subPartName'].includes(k)) ||
          !Object.values(p.template).every(text) || !['designator', 'uniqueId', 'deviceUuid', 'libraryUuid', 'name', 'subPartName'].every(k => text(p.template[k])))
        throw Error('Placement identity, geometry or reference collision');
      refs.add(p.designator);componentIds.add(p.componentId);
    }
    report.plan = [];
    for (const p of placements) {
      await contextCheck();
      const t = p.template;
      const matches = before.components.filter((c: any) => c.designator === t.designator && c.uniqueId === t.uniqueId &&
        c.component?.uuid === t.deviceUuid && c.component?.libraryUuid === t.libraryUuid && c.component?.name === t.name && c.subPartName === t.subPartName);
      if (matches.length !== 1) throw Error('Template library identity missing or ambiguous');
      const canvas = matches[0];
      const source = value(await call('template-read', () => api.sch_SourcePrimitiveComponent.get({...identity, designator: t.designator})));
      if (source.primitiveId !== canvas.primitiveId || source.designator !== t.designator || source.properties?.Device !== t.deviceUuid ||
          source.properties?.['Unique ID'] !== t.uniqueId || source.subPartName !== t.subPartName ||
          source.x !== canvas.x || source.y !== canvas.y || source.rotation !== canvas.rotation || source.mirror !== canvas.mirror ||
          !grid(source.x) || !grid(source.y) || ![0, 90, 180, 270].includes(source.rotation) || typeof source.mirror !== 'boolean' ||
          !Array.isArray(source.pins) || source.pins.length < 1 || !Object.values(source.properties).every(v => typeof v === 'string'))
        throw Error('Template Source identity or geometry mismatch');
      if ((source.properties.Symbol !== undefined && source.properties.Symbol !== canvas.symbol?.uuid) ||
          (source.properties.Footprint !== undefined && source.properties.Footprint !== canvas.footprint?.uuid))
        throw Error('Template symbol or footprint differs between Source and canvas');
      const pinNumbers = new Set();
      const pins = source.pins.map((pin: any) => {
        if (!text(pin.pinNumber) || typeof pin.pinName !== 'string' || pinNumbers.has(pin.pinNumber) || !grid(pin.x) || !grid(pin.y))
          throw Error('Template pin geometry missing or ambiguous');
        pinNumbers.add(pin.pinNumber);
        const x = pin.x + p.x - source.x, y = pin.y + p.y - source.y;
        if (!grid(x) || !grid(y)) throw Error('Translated pin out of range');
        return {pinNumber: pin.pinNumber, pinName: pin.pinName, x, y};
      });
      report.plan.push({componentId: p.componentId, designator: p.designator, device: t.deviceUuid,
        libraryUuid: t.libraryUuid, name: t.name, subPartName: t.subPartName, x: p.x, y: p.y,
        rotation: source.rotation, mirror: source.mirror, pins, expectedProperties: business(source.properties),
        symbol: canvas.symbol ? {...canvas.symbol} : undefined, footprint: canvas.footprint ? {...canvas.footprint} : undefined,
        // The tested Source project-library resolver takes the project id.
        add: {...identity, libraryUuid: context.projectId, name: t.name, subPartName: t.subPartName,
          designator: p.designator, x: p.x, y: p.y, rotation: source.rotation, mirror: source.mirror,
          properties: {...Object.fromEntries(Object.entries(source.properties).filter(([k]) => !reserved.includes(k) &&
            !['Designator', 'Group ID', 'Channel ID', 'Reuse Block'].includes(k))), Designator: p.designator}}});
    }
    if (preflightOnly === true) {report.status = 'source-placement-preflight-matched';return report;}
    if (typeof api.sch_SourceDocument?.getPersistState !== 'function' || typeof api.sch_SourceDocument?.waitForPersistReady !== 'function') throw Error('Folder persistence API unavailable');
    for (const p of report.plan) {
      await contextCheck();report.mutation_state = 'unknown';
      const entry: any = {componentId: p.componentId};report.placements.push(entry);
      entry.add = await call('component-add', () => api.sch_SourcePrimitiveComponent.add(p.add));
      const added = value(entry.add);
      if (!text(added.primitiveId) || primitiveIds.has(added.primitiveId) || added.designator !== p.designator) throw Error('Added component identity mismatch');
      primitiveIds.add(added.primitiveId);
      entry.persist = await call('persist-wait', () => api.sch_SourceDocument.waitForPersistReady({projectId: context.projectId, timeoutMs: 5000}));
      const persisted = value(entry.persist);
      if (!Array.isArray(persisted.pendingDocs) || persisted.pendingDocs.length || persisted.notApplicable === true) throw Error('Placement persistence not established');
      entry.persist_snapshot = await call('persist-state', () => api.sch_SourceDocument.getPersistState({projectId: context.projectId}));
      checkPersistSnapshot(value(entry.persist_snapshot));
      entry.source = value(await call('placed-read', () => api.sch_SourcePrimitiveComponent.get({...identity, designator: p.designator})));
      const s = entry.source;
      if (JSON.stringify(business(s.properties ?? {})) !== JSON.stringify(p.expectedProperties)) throw Error('Placed business properties differ from template');
      if (s.primitiveId !== added.primitiveId || s.designator !== p.designator || s.properties?.Device !== p.device ||
          !text(s.properties?.['Unique ID']) || ids.has(s.properties['Unique ID']) || s.subPartName !== p.subPartName ||
          s.x !== p.x || s.y !== p.y || s.rotation !== p.rotation || s.mirror !== p.mirror ||
          !Array.isArray(s.pins) || s.pins.length !== p.pins.length || new Set(s.pins.map((pin: any) => pin.pinNumber)).size !== p.pins.length ||
          p.pins.some((pin: any) => !s.pins.some((sp: any) => sp.pinNumber === pin.pinNumber && sp.pinName === pin.pinName && sp.x === pin.x && sp.y === pin.y)))
        throw Error('Placed component identity or complete pin geometry mismatch');
      ids.add(s.properties['Unique ID']);
    }
    report.mutation_state = 'source-accepted-persist-queue-drained';
    report.status = 'source-placement-pending-fresh-verification';
  } catch (error) {report.error = error instanceof Error ? error.message : String(error);}
  return report;
}

/** Check creation against the ORIGINAL pre-placement page, before connecting.
 * Old parts and nets must be exact; every new part/pin must be accounted for.
 */
export function verifyOwnedSourcePlacement(before: any, after: any, oldWires: any[], wires: any[], placement: any) {
  const canonical = (v: any): string => Array.isArray(v) ? '[' + v.map(canonical).join(',') + ']' :
    v !== null && typeof v === 'object' ? '{' + Object.keys(v).filter(k => v[k] !== undefined).sort().map(k => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}' : JSON.stringify(v);
  const fail = (ok: any, message: string) => {if (!ok) throw Error(message);};
  const inventory = (rows: any, key: string) => {
    fail(Array.isArray(rows), 'Missing placement inventory');const map = new Map<string, any>();
    for (const row of rows) {fail(typeof row?.[key] === 'string' && row[key] && !map.has(row[key]), 'Missing or duplicate placement identity');map.set(row[key], row);}
    return map;
  };
  fail(placement?.status === 'source-placement-pending-fresh-verification' && placement.plan?.length === placement.placements?.length &&
    placement.plan.length > 0, 'Incomplete placement result');
  fail(before.after?.uuid === after.after?.uuid && before.after?.parentProjectUuid === after.after?.parentProjectUuid, 'Placement page changed');
  const old = inventory(before.components, 'uniqueId'), now = inventory(after.components, 'uniqueId');
  const oldNet = JSON.parse(before.netlist), net = JSON.parse(after.netlist);
  fail(oldNet.components && net.components && now.size === old.size + placement.plan.length, 'Unexpected placement component count');
  fail(Object.keys(oldNet.components).length === old.size && Object.keys(net.components).length === now.size, 'Netlist placement coverage mismatch');
  for (const [id, part] of old) fail(canonical(now.get(id)) === canonical(part) &&
    canonical(oldNet.components[id]) === canonical(net.components[id]), 'Existing component or network changed during placement');
  const {components: _old, ...oldMeta} = oldNet, {components: _now, ...meta} = net;
  fail(canonical(oldMeta) === canonical(meta), 'Netlist metadata changed during placement');
  const newIds = new Set();
  for (let i = 0; i < placement.plan.length; i++) {
    const p = placement.plan[i], s = placement.placements[i]?.source, id = s?.properties?.['Unique ID'];
    const part = now.get(id), n = net.components[id];
    fail(!old.has(id) && !newIds.has(id) && part && part.primitiveId === s.primitiveId && part.designator === p.designator &&
      part.component?.uuid === p.device && part.component?.libraryUuid === p.libraryUuid && part.component?.name === p.name &&
      part.subPartName === p.subPartName && part.x === p.x && part.y === p.y && part.rotation === p.rotation && part.mirror === p.mirror &&
      n?.props?.Device === p.device && n.props.Designator === p.designator && n.props['Unique ID'] === id && n.pinInfoMap &&
      Object.entries(p.expectedProperties).every(([k, v]) => n.props[k] === v) &&
      (!p.symbol || canonical(part.symbol) === canonical(p.symbol)) && (!p.footprint || canonical(part.footprint) === canonical(p.footprint)) &&
      Object.keys(n.pinInfoMap).length === p.pins.length && p.pins.every((pin: any) =>
        n.pinInfoMap[pin.pinNumber]?.number === pin.pinNumber && n.pinInfoMap[pin.pinNumber]?.name === pin.pinName && n.pinInfoMap[pin.pinNumber]?.net === ''),
      'New component library, geometry or unconnected pin inventory mismatch');
    for (const [key, canvasKey] of [['Name', 'name'], ['Manufacturer', 'manufacturer'], ['Manufacturer Part', 'manufacturerId'],
      ['Supplier', 'supplier'], ['Supplier Part', 'supplierId']]) {
      if (key! in p.expectedProperties) fail(part[canvasKey!] === p.expectedProperties[key!], 'New component canvas business attribute mismatch');
    }
    for (const [key, canvasKey] of [['Add into BOM', 'addIntoBom'], ['Convert to PCB', 'addIntoPcb']]) {
      if (key! in p.expectedProperties) fail(['yes', 'no'].includes(p.expectedProperties[key!]) &&
        part[canvasKey!] === (p.expectedProperties[key!] === 'yes'), 'New component BOM/PCB attribute mismatch');
    }
    if ('Value' in p.expectedProperties) fail(part.otherProperty?.Value === p.expectedProperties.Value, 'New component canvas value mismatch');
    newIds.add(id);
  }
  fail(canonical([...inventory(oldWires, 'primitiveId')].sort()) === canonical([...inventory(wires, 'primitiveId')].sort()), 'Wire changed during placement');
  return {status: 'placement-whole-baseline-matched', engineering_verified: false};
}
