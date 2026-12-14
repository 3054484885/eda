/** Self-contained module-wide final check. Never roll the baseline forward per wire. */
export function verifyOwnedModuleConnections(before: any, after: any, oldWires: any[], newWires: any[],
  plan: {pinIntents: Array<{uniqueId: string; designator: string; device: string; pin: string; net: string}>;
    boundaryBindings?: Array<{targetNet: string; anchor: {uniqueId: string; pin: string; designator: string; device: string; x: number; y: number}}>;
    connections: Array<{from: {uniqueId: string; pin: string}; to: {uniqueId: string; pin: string}; net: string; points: number[][]}>},
  wireIds: string[], preflightOnly = false) {
  const canonical = (v: any): string => JSON.stringify(v === undefined ? null : v !== null && typeof v === 'object'
    ? Array.isArray(v) ? v.map(x => JSON.parse(canonical(x)))
      : Object.fromEntries(Object.keys(v).filter(k => v[k] !== undefined).sort().map(k => [k, JSON.parse(canonical(v[k]))])) : v);
  const fail = (condition: unknown, message: string) => {if (!condition) throw Error(message);};
  const key = (id: string, pin: string) => JSON.stringify([id, pin]);
  const componentInventory = (items: any) => {
    fail(Array.isArray(items), 'Missing component inventory');
    const ids = new Set<string>();
    for (const c of items) {
      fail(typeof c?.uniqueId === 'string' && c.uniqueId && !ids.has(c.uniqueId), 'Duplicate or missing component identity');
      ids.add(c.uniqueId);
    }
    return [...items].sort((l, r) => l.uniqueId.localeCompare(r.uniqueId));
  };
  const b = JSON.parse(before.netlist), a = JSON.parse(after.netlist);
  fail(b.projectId && b.projectId === a.projectId && b.components && a.components &&
    canonical(Object.keys(b.components).sort()) === canonical(Object.keys(a.components).sort()) &&
    canonical(componentInventory(before.components)) === canonical(componentInventory(after.components)), 'Module component inventory or geometry changed');
  fail(Array.isArray(plan.pinIntents) && plan.pinIntents.length > 0 && Array.isArray(plan.connections), 'Missing module plan');
  const intents = new Map<string, any>();
  for (const p of plan.pinIntents) {
    fail(p && typeof p.uniqueId === 'string' && p.uniqueId && typeof p.pin === 'string' && p.pin &&
      typeof p.net === 'string' && typeof p.device === 'string' && p.device && typeof p.designator === 'string' && p.designator &&
      !intents.has(key(p.uniqueId, p.pin)), 'Invalid or duplicate module intent');
    intents.set(key(p.uniqueId, p.pin), p);
  }
  let matched = 0;
  const selected = new Set(plan.pinIntents.map(p => p.uniqueId));
  const intendedNets = new Set(plan.pinIntents.map(p => p.net).filter(Boolean));
  const mapped = new Set<string>(), anchors = new Map<string, string>();
  for (const binding of plan.boundaryBindings ?? []) {
    const {anchor, targetNet} = binding;
    const k = key(anchor.uniqueId, anchor.pin), part = b.components[anchor.uniqueId];
    fail(intendedNets.has(targetNet) && !mapped.has(targetNet) && !anchors.has(k) && !selected.has(anchor.uniqueId) &&
      part?.props?.Device === anchor.device && part?.props?.Designator === anchor.designator &&
      part?.pinInfoMap?.[anchor.pin]?.net === targetNet &&
      Array.isArray(oldWires) && oldWires.some(w => w?.net === targetNet && Array.isArray(w.line) &&
        w.line.length >= 4 && w.line.length % 4 === 0 && w.line.every(Number.isFinite) &&
        w.line.some((x: number, i: number) => i % 2 === 0 && x === anchor.x && w.line[i + 1] === anchor.y)),
      'Boundary anchor baseline or existing wire mismatch');
    mapped.add(targetNet); anchors.set(k, targetNet);
    fail(plan.connections.filter(c => c.net === targetNet && [c.from, c.to].some(p => key(p.uniqueId, p.pin) === k)).length === 1,
      'Boundary anchor route missing or ambiguous');
  }
  fail(Array.isArray(oldWires) && !oldWires.some(w => intendedNets.has(w?.net) && !mapped.has(w.net)), 'Unmapped external wire');
  for (const [id, old] of Object.entries(b.components) as Array<[string, any]>) {
    const now = a.components[id];
    fail(old.props?.Device && old.props?.Designator && old.pinInfoMap && now?.pinInfoMap &&
      canonical(old.props) === canonical(now.props) &&
      canonical(Object.keys(old.pinInfoMap).sort()) === canonical(Object.keys(now.pinInfoMap).sort()), 'Component identity or pin inventory changed');
    for (const [number, pin] of Object.entries(old.pinInfoMap) as Array<[string, any]>) {
      fail(pin && pin.number === number && typeof pin.net === 'string' && typeof pin.name === 'string', 'Unknown baseline pin');
      const intent = intents.get(key(id, number));
      fail(!selected.has(id) || intent, 'Incomplete module pin coverage');
      fail(intent || !intendedNets.has(pin.net) || mapped.has(pin.net), 'Unmapped external net member');
      if (intent) {
        fail(old.props.Device === intent.device && old.props.Designator === intent.designator, 'Module instance identity mismatch');
        matched++;
      }
      if (!preflightOnly) fail(canonical(intent ? {...pin, net: intent.net} : pin) === canonical(now.pinInfoMap[number]), 'Unexpected module pin network change');
      if (preflightOnly && intent) fail(pin.net === '' || (pin.net === intent.net && !mapped.has(pin.net)), 'Existing pin net requires explicit remapping');
    }
  }
  fail(matched === intents.size, 'Module intent references missing pin');
  if (preflightOnly) return {status: 'module-baseline-pin-coverage-matched', engineering_verified: false, fresh_process_verified: false};
  fail(Array.isArray(oldWires) && Array.isArray(newWires) && Array.isArray(wireIds) &&
    wireIds.length === plan.connections.length && new Set(wireIds).size === wireIds.length &&
    wireIds.every(id => typeof id === 'string' && id), 'Invalid new wire identities');
  const inventory = (wires: any[]) => {
    const map = new Map<string, any>();
    for (const w of wires) {fail(typeof w?.primitiveId === 'string' && w.primitiveId && !map.has(w.primitiveId), 'Duplicate or missing wire');map.set(w.primitiveId, w);}
    return map;
  };
  const old = inventory(oldWires), now = inventory(newWires);
  fail(now.size === old.size + wireIds.length, 'Unexpected total wire count');
  for (const [id, wire] of old) fail(canonical(now.get(id)) === canonical(wire), 'Existing wire changed');
  const segment = (p: number[], q: number[]) => [JSON.stringify(p), JSON.stringify(q)].sort().join('|');
  for (let i = 0; i < plan.connections.length; i++) {
    const c = plan.connections[i]!, id = wireIds[i]!, w = now.get(id);
    fail(!old.has(id) && w && w.net === c.net && Array.isArray(w.line) && w.line.length > 0 &&
      w.line.length % 4 === 0 && w.line.every(Number.isFinite), 'Missing or unsupported module wire');
    for (const p of [c.from, c.to]) {
      const k = key(p.uniqueId, p.pin);
      fail((intents.get(k)?.net ?? anchors.get(k)) === c.net, 'Route disagrees with module intent');
    }
    const actual: string[] = [], expected: string[] = [];
    for (let j = 0; j < w.line.length; j += 4) actual.push(segment(w.line.slice(j, j + 2), w.line.slice(j + 2, j + 4)));
    fail(Array.isArray(c.points) && c.points.length >= 2, 'Missing route geometry');
    for (let j = 1; j < c.points.length; j++) expected.push(segment(c.points[j - 1]!, c.points[j]!));
    fail(canonical(actual.sort()) === canonical(expected.sort()), 'Module wire segments differ');
  }
  return {status: 'module-pin-nets-and-all-wires-matched', engineering_verified: false, fresh_process_verified: false};
}
