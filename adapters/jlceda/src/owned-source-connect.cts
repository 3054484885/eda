import {requireFolderPersistSnapshot} from './folder-persist-snapshot.cjs';

/** Fixed typed Source operation. Caller owns the complete project copy and serial session.
 * One explicit orthogonal connection between two already resolved component pins.
 */
export async function connectOwnedSourcePins(api: any, request: {
  projectId: string; schematicName: string; pageName: string;
  from: {designator: string; device: string; uniqueId: string; pin: string};
  to: {designator: string; device: string; uniqueId: string; pin: string};
  net: string; points: number[][]; preflightOnly?: boolean;
}, checkPersistSnapshot = requireFolderPersistSnapshot) {
  const report: any = {schema_version: 1, kind: 'owned-source-pin-connection', status: 'incomplete',
    mutation_state: 'not-started', persistence_verified: false, engineering_verified: false, steps: []};
  const call = async (label: string, action: () => Promise<any>) => {
    report.steps.push(label + '-started');
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([Promise.resolve().then(action), new Promise<never>((_r, reject) => {
        timer = setTimeout(() => reject(new Error(label + ' timed out; pending call not cancelled; no replay')), 8000);
      })]);
      report.steps.push(label + '-returned');return result;
    } finally {if (timer !== undefined) clearTimeout(timer);}
  };
  const value = (r: any, label: string) => {
    if (r?.ok !== true || !r.value || typeof r.value !== 'object') throw new Error(label + ' rejected: ' + JSON.stringify(r));
    return r.value;
  };
  const present = (v: unknown) => typeof v === 'string' && v.trim().length > 0;
  try {
    if (!request || typeof request.projectId !== 'string' || !/^[a-f0-9]{64}$/.test(request.projectId) ||
        request.projectId.length !== 64 || !present(request.schematicName) || !present(request.pageName) ||
        (request.preflightOnly !== undefined && typeof request.preflightOnly !== 'boolean') ||
        typeof request.net !== 'string' || request.net.trim() !== request.net || !/^[A-Z][A-Z0-9_]{0,47}$/.test(request.net) ||
        !Array.isArray(request.points) || request.points.length < 2 || request.points.length > 100 ||
        request.points.some(p => !Array.isArray(p) || p.length !== 2 || !p.every(n => Number.isFinite(n) && n % 5 === 0)))
      throw new Error('Invalid connection request');
    for (const endpoint of [request.from, request.to]) {
      if (!endpoint || ![endpoint.designator, endpoint.device, endpoint.uniqueId, endpoint.pin].every(present))
        throw new Error('Explicit endpoint identities required');
    }
    if (request.from.uniqueId === request.to.uniqueId && request.from.pin === request.to.pin) throw new Error('Identical endpoints');
    for (let i = 1; i < request.points.length; i++) {
      const a = request.points[i - 1]!, b = request.points[i]!;
      if ((a[0] === b[0]) === (a[1] === b[1])) throw new Error('Segments must be nonzero and orthogonal');
    }
    const identity = {projectId: request.projectId, schematicName: request.schematicName, pageName: request.pageName};
    const resolve = async (endpoint: typeof request.from) => {
      const c = value(await call('component-read', () => api.sch_SourcePrimitiveComponent.get({...identity, designator: endpoint.designator})), 'Component');
      if (c.designator !== endpoint.designator || !present(c.primitiveId) || c.properties?.Device !== endpoint.device ||
          c.properties?.['Unique ID'] !== endpoint.uniqueId || !Array.isArray(c.pins)) throw new Error('Endpoint identity mismatch');
      const pins = c.pins.filter((p: any) => p.pinNumber === endpoint.pin);
      if (pins.length !== 1 || !Number.isFinite(pins[0].x) || !Number.isFinite(pins[0].y)) throw new Error('Endpoint pin missing or ambiguous');
      return {component: c, pin: pins[0]};
    };
    report.from = await resolve(request.from);report.to = await resolve(request.to);
    for (const [point, endpoint] of [[request.points[0], report.from], [request.points.at(-1), report.to]] as any[]) {
      if (point[0] !== endpoint.pin.x || point[1] !== endpoint.pin.y) throw new Error('Route endpoint does not equal pin coordinate');
    }
    // Exact endpoint matching is not an obstacle, junction, or electrical verification.
    if (request.preflightOnly === true) {report.status = 'source-connection-preflight-matched';return report;}
    if (typeof api.sch_SourceDocument?.getPersistState !== 'function' || typeof api.sch_SourceDocument?.waitForPersistReady !== 'function') throw Error('Folder persistence API unavailable');
    report.mutation_state = 'unknown';
    report.add = await call('wire-add', () => api.sch_SourcePrimitiveWire.add({...identity, line: request.points, net: request.net}));
    const wire = value(report.add, 'Wire add');
    if (!present(wire.primitiveId) || wire.net !== request.net) throw new Error('Wire identity or net mismatch');
    report.persist = await call('persist-wait', () => api.sch_SourceDocument.waitForPersistReady({projectId: request.projectId, timeoutMs: 5000}));
    const persisted = value(report.persist, 'Persist');
    if (!Array.isArray(persisted.pendingDocs) || persisted.pendingDocs.length !== 0 || persisted.notApplicable === true)
      throw new Error('Folder persistence not established');
    report.persist_snapshot = await call('persist-state', () => api.sch_SourceDocument.getPersistState({projectId: request.projectId}));
    checkPersistSnapshot(value(report.persist_snapshot, 'Persist snapshot'));
    report.mutation_state = 'source-accepted-persist-queue-drained';
    report.status = 'source-connection-pending-fresh-verification';
  } catch (error) {report.error = error instanceof Error ? error.message : String(error);}
  return report;
}

/** Pure acceptance check for a fresh typed read. No inference from ack or net name alone. */
export function verifyOwnedSourceConnection(before: any, after: any, wires: any[], expected: {
  wireId: string; points: number[][]; net: string; fromId: string; fromPin: string; toId: string; toPin: string;
}) {
  const canonical = (v: any): string => Array.isArray(v) ? '[' + v.map(canonical).join(',') + ']' :
    v !== null && typeof v === 'object' ? '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}' : JSON.stringify(v);
  const b = JSON.parse(before.netlist), a = JSON.parse(after.netlist);
  if (!b.components || !a.components || canonical(Object.keys(b.components).sort()) !== canonical(Object.keys(a.components).sort()) ||
      canonical(before.components) !== canonical(after.components)) throw new Error('Existing component inventory or geometry changed');
  for (const [id, old] of Object.entries(b.components) as Array<[string, any]>) {
    const now = a.components[id];
    if (typeof old.props?.Device !== 'string' || !old.props.Device.trim() || typeof old.props?.Designator !== 'string' || !old.props.Designator.trim() ||
        old.props.Device !== now?.props?.Device || old.props.Designator !== now?.props?.Designator ||
        !old.pinInfoMap || !now.pinInfoMap || canonical(Object.keys(old.pinInfoMap).sort()) !== canonical(Object.keys(now.pinInfoMap).sort()))
      throw new Error('Component identity or pin set changed');
    for (const [number, pin] of Object.entries(old.pinInfoMap) as Array<[string, any]>) {
      const target = (id === expected.fromId && number === expected.fromPin) || (id === expected.toId && number === expected.toPin);
      const wanted = target ? {...pin, net: expected.net} : pin;
      if (canonical(wanted) !== canonical(now.pinInfoMap[number])) throw new Error('Unexpected pin network change');
    }
  }
  for (const [id, pin] of [[expected.fromId, expected.fromPin], [expected.toId, expected.toPin]])
    if (a.components[id!]?.pinInfoMap?.[pin!]?.net !== expected.net) throw new Error('Requested endpoint missing');
  const found = wires.filter(w => w.primitiveId === expected.wireId);
  if (found.length !== 1 || found[0].net !== expected.net) throw new Error('Wire missing or ambiguous');
  // The observed vendor getter emits a flat sequence of independent four-number
  // segments, ordered independently of the Source polyline. Never parse it as a polyline.
  const flat = found[0].line;
  if (!Array.isArray(flat) || flat.length % 4 || !flat.length || !flat.every(Number.isFinite)) throw new Error('Unsupported wire segment encoding');
  const segment = (p: number[], q: number[]) => [JSON.stringify(p), JSON.stringify(q)].sort().join('|');
  const actual: string[] = [], wanted: string[] = [];
  for (let i = 0; i < flat.length; i += 4) actual.push(segment(flat.slice(i, i + 2), flat.slice(i + 2, i + 4)));
  for (let i = 1; i < expected.points.length; i++) wanted.push(segment(expected.points[i - 1]!, expected.points[i]!));
  if (canonical(actual.sort()) !== canonical(wanted.sort())) throw new Error('Wire segments differ');
  return {status: 'fresh-pin-net-and-segments-matched', engineering_verified: false};
}
