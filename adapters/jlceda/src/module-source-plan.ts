/** Bridge canonical module connectivity to explicit, already placed Source instances.
 * Pure planning only. No host call, library resolution, placement or write permission.
 */
import type {compileModuleConnectivity} from './module-connectivity.js';

type Candidate = ReturnType<typeof compileModuleConnectivity>;
export type SourceBinding = {componentId: string; source: {
  primitiveId: string; designator: string; properties: {Device: string; 'Unique ID': string};
  pins: Array<{pinNumber: string; x: number; y: number}>;
}};
export type ModuleRouteEndpoint = {componentId: string; pin: string} | {boundaryNetId: string};
export type ModuleRoute = {netId: string; from: ModuleRouteEndpoint;
  to: ModuleRouteEndpoint; points: number[][]};
export type ModuleBoundaryBinding = {mode: 'existing-pin'; netId: string; targetNet: string;
  anchor: {primitiveId: string; uniqueId: string; designator: string; device: string; libraryUuid: string;
    pin: string; x: number; y: number}};
export function prepareModuleSourcePlan(candidate: Candidate, bindings: SourceBinding[], routes: ModuleRoute[],
  context: {projectId: string; pageId: string; schematicName: string; pageName: string}, boundaryBindings: ModuleBoundaryBinding[] = []) {
  const text = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && !/[\u0000-\u001f]/u.test(v);
  const key = (id: string, pin: string) => JSON.stringify([id, pin]);
  function requireValue(condition: unknown, message: string): asserts condition {if (!condition) throw Error(message);}
  const unique = (values: string[], label: string) => requireValue(new Set(values).size === values.length, 'Duplicate ' + label);
  const c = candidate?.connectivity;
  requireValue(c?.schemaVersion === '1.4' && /^[a-f0-9]{64}$/.test(context.projectId) && text(context.pageId) &&
    text(context.schematicName) && text(context.pageName) && c.projectId === context.projectId && c.documentId === context.pageId,
    'Module and target context mismatch');
  requireValue(Array.isArray(c.components) && c.components.length > 0 && Array.isArray(c.nets) &&
    Array.isArray(c.connections) && Array.isArray(bindings) && Array.isArray(routes), 'Incomplete module inventory');
  const ports = candidate.provenance?.boundary_ports;
  requireValue(Array.isArray(ports) && Array.isArray(boundaryBindings) && ports.length === boundaryBindings.length,
    'Every external boundary port requires one explicit binding');
  unique(c.components.map(v => v.id), 'component'); unique(c.components.map(v => v.ref), 'reference');
  unique(c.nets.map(v => v.id), 'net'); unique(c.nets.map(v => v.name), 'net name');
  unique(bindings.map(v => v.componentId), 'binding');
  unique(bindings.map(v => v.source?.primitiveId), 'Source primitive');
  unique(bindings.map(v => v.source?.properties?.['Unique ID']), 'Source instance');
  requireValue(bindings.length === c.components.length, 'Complete module bindings required');
  const pins = new Map<string, {uniqueId: string; designator: string; device: string; pin: string; x: number; y: number}>();
  const states = new Map<string, {netId?: string; disposition?: string}>();
  for (const component of c.components) {
    requireValue(text(component.id) && text(component.ref) && Array.isArray(component.pins) && component.pins.length > 0,
      'Invalid module component');
    const binding = bindings.find(v => v.componentId === component.id), s = binding?.source;
    requireValue(s && text(s.primitiveId) && text(s.properties?.['Unique ID']) && s.designator === component.ref &&
      text(component.device?.deviceUuid) && s.properties.Device === component.device.deviceUuid && Array.isArray(s.pins),
      'Source component identity mismatch');
    unique(s.pins.map(p => p.pinNumber), 'Source pin'); unique(component.pins.map(p => p.number), 'module pin');
    requireValue(s.pins.length === component.pins.length, 'Complete Source pin inventory required');
    for (const p of component.pins) {
      const sp = s.pins.find(v => v.pinNumber === p.number);
      requireValue(text(p.number) && sp && Number.isFinite(sp.x) && Number.isFinite(sp.y) && sp.x % 5 === 0 && sp.y % 5 === 0,
        'Source pin geometry missing or off grid');
      requireValue(!('noConnected' in p) || p.noConnected === false, 'NC marker execution is unsupported');
      const disposition = 'connectionState' in p ? p.connectionState : undefined;
      requireValue(disposition === undefined || disposition === 'unconnected', 'Unknown pin disposition');
      const k = key(component.id, p.number);
      pins.set(k, {uniqueId: s.properties['Unique ID'], designator: s.designator, device: s.properties.Device,
        pin: p.number, x: sp.x, y: sp.y});
      states.set(k, disposition === 'unconnected' ? {disposition: 'unconnected'} : {});
    }
  }
  const members = new Map(c.nets.map(n => {
    requireValue(text(n.id) && typeof n.name === 'string' && /^[A-Z][A-Z0-9_]{0,47}$/.test(n.name), 'Unsupported Source net name');
    return [n.id, new Set<string>()] as const;
  }));
  for (const connection of c.connections) {
    const k = key(connection.componentId, connection.pinNumber), state = states.get(k), net = members.get(connection.netId);
    requireValue(connection.kind === 'pin_net' && state && net && !state.netId && !state.disposition, 'Invalid or duplicate pin membership');
    state.netId = connection.netId; net.add(k);
  }
  for (const state of states.values()) requireValue(state.netId || state.disposition, 'Unknown pin intent');
  const boundaryKey = (id: string) => JSON.stringify([id]);
  const anchors = new Map<string, ModuleBoundaryBinding>();
  unique(ports.map(p => p.netId), 'boundary port');
  unique(boundaryBindings.map(b => b.netId), 'boundary binding');
  for (const b of boundaryBindings) {
    const a = b.anchor, port = ports.find(p => p.netId === b.netId);
    const net = c.nets.find(n => n.id === b.netId), set = members.get(b.netId);
    requireValue(b.mode === 'existing-pin' && port && net && port.name === net.name && set?.size &&
      Array.isArray(port.external_pins) && port.external_pins.length > 0, 'Invalid external boundary port or mode');
    requireValue(a && [a.primitiveId, a.uniqueId, a.designator, a.device, a.libraryUuid, a.pin].every(text) &&
      !bindings.some(({source: s}) => s.primitiveId === a.primitiveId || s.properties['Unique ID'] === a.uniqueId || s.designator === a.designator) &&
      [a.x, a.y].every(v => Number.isFinite(v) && v % 5 === 0) &&
      typeof b.targetNet === 'string' && /^[A-Z][A-Z0-9_]{0,47}$/.test(b.targetNet), 'Invalid or module-owned target anchor');
    anchors.set(b.netId, b);
    set.add(boundaryKey(b.netId));
  }
  unique(boundaryBindings.map(b => key(b.anchor.uniqueId, b.anchor.pin)), 'target anchor pin');
  const netName = (id: string) => anchors.get(id)?.targetNet ?? c.nets.find(n => n.id === id)!.name;
  unique(c.nets.map(n => netName(n.id)), 'effective target net name');
  const resolveEndpoint = (p: ModuleRouteEndpoint, netId: string) => {
    if (p && 'boundaryNetId' in p) {
      requireValue(Object.keys(p).length === 1 && p.boundaryNetId === netId && anchors.has(netId), 'Invalid explicit route boundary');
      return [boundaryKey(netId), anchors.get(netId)!.anchor] as const;
    }
    requireValue(p && text(p.componentId) && text(p.pin), 'Invalid module route endpoint');
    const k = key(p.componentId, p.pin);
    return [k, pins.get(k)] as const;
  };
  // A route set must form one graph for every entire net, including its explicit anchor.
  const edges = new Map(c.nets.map(n => [n.id, [] as Array<[string, string]>]));
  const connections = routes.map(r => {
    const [fk, from] = resolveEndpoint(r.from, r.netId), [tk, to] = resolveEndpoint(r.to, r.netId);
    const net = c.nets.find(n => n.id === r.netId);
    requireValue(net && from && to && fk !== tk && members.get(r.netId)?.has(fk) && members.get(r.netId)?.has(tk),
      'Route endpoint outside net');
    requireValue(Array.isArray(r.points) && r.points.length >= 2 && r.points.length <= 100 && r.points.every(p =>
      Array.isArray(p) && p.length === 2 && p.every(v => Number.isFinite(v) && v % 5 === 0)), 'Invalid route points');
    requireValue(r.points[0]![0] === from.x && r.points[0]![1] === from.y &&
      r.points.at(-1)![0] === to.x && r.points.at(-1)![1] === to.y, 'Route endpoint geometry mismatch');
    for (let i = 1; i < r.points.length; i++) {
      const a = r.points[i - 1]!, b = r.points[i]!;
      requireValue((a[0] === b[0]) !== (a[1] === b[1]), 'Route must be orthogonal and nonzero');
    }
    edges.get(r.netId)!.push([fk, tk]);
    const endpoint = ({uniqueId, designator, device, pin}: NonNullable<typeof from>) => ({uniqueId, designator, device, pin});
    return {projectId: context.projectId, schematicName: context.schematicName, pageName: context.pageName,
      from: endpoint(from), to: endpoint(to), net: netName(net.id), points: r.points.map(p => [...p])};
  });
  for (const [netId, set] of members) {
    requireValue(set.size >= 2, 'Singleton net requires boundary or label support');
    const pairs = edges.get(netId)!, visited = new Set<string>([set.values().next().value!]);
    unique(pairs.map(p => [...p].sort().join('|')), 'route edge');
    if (anchors.has(netId)) requireValue(pairs.filter(p => p.includes(boundaryKey(netId))).length === 1,
      'Boundary anchor must have exactly one explicit route');
    let changed = true;
    while (changed) {changed = false; for (const [a, b] of pairs) {
      if (visited.has(a) && !visited.has(b)) {visited.add(b); changed = true;}
      if (visited.has(b) && !visited.has(a)) {visited.add(a); changed = true;}
    }}
    requireValue(visited.size === set.size, 'Disconnected module net');
  }
  const pinIntents = [...pins].map(([k, p]) => {
    const state = states.get(k)!;
    return {...p, net: state.netId ? netName(state.netId) : '',
      disposition: state.netId ? 'connected' : 'unconnected'};
  });
  return {schema_version: 1, kind: 'module-source-execution-candidate', context: {...context},
    connections, pinIntents,
    boundaryBindings: boundaryBindings.map(b => ({mode: b.mode, netId: b.netId, targetNet: b.targetNet,
      anchor: {...b.anchor}, sourcePort: JSON.parse(JSON.stringify(ports.find(p => p.netId === b.netId)))})),
    write_authorized: false, engineering_verified: false,
    limits: ['Already placed instances only; library/package equivalence is not established.',
      'Boundary bindings specify intent only; no host membership, physical join, obstacle, junction, ERC or NC-marker acceptance.',
      'Bindings are supplied observations; executor must reread every instance before any mutation.']};
}
