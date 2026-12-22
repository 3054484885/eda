/** Verify one page sample against independently derived source groups. Keep this function self-contained for renderer embedding. */
export function verifyScopedMultiunitSample(groups: unknown, components: unknown, observedPins: unknown, enetComponents: unknown): void {
  const record = (value: unknown, label: string): Record<string, unknown> => {
    if (!value || typeof value !== 'object' || Array.isArray(value) ||
        (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null))
      throw new Error(`Multiunit ${label} must be an object`);
    return value as Record<string, unknown>;
  };
  const own = (value: Record<string, unknown>, key: string) => Object.hasOwn(value, key) ? value[key] : undefined;
  const identity = (value: unknown, label: string): string => {
    if (typeof value !== 'string' || !value.trim() || /[\x00-\x1f\x7f]/.test(value))
      throw new Error(`Multiunit ${label} requires an explicit identity`);
    return value;
  };
  const list = (value: unknown, label: string, min: number): unknown[] => {
    if (!Array.isArray(value) || value.length < min) throw new Error(`Multiunit ${label} requires an array of at least ${min}`);
    return value as unknown[];
  };
  const observed = new Map<string, Record<string, unknown>[]>();
  const primitiveIds = new Set<string>();
  const sourceGroups = new Set<string>();
  const sourceUnits = new Set<string>();
  const compositePinIds = new Set<string>();
  const pinsByPrimitive = new Map<string, unknown[]>();
  const enet = record(enetComponents, 'ENET component map');

  for (const raw of list(components, 'host component inventory', 1)) {
    const c = record(raw, 'host component');
    const uid = identity(own(c, 'uniqueId'), 'host uniqueId');
    const primitive = identity(own(c, 'primitiveId'), 'host primitive ID');
    if (primitiveIds.has(primitive)) throw new Error('Multiunit duplicate host primitive ID');
    primitiveIds.add(primitive);
    const members = observed.get(uid);
    if (members) members.push(c);
    else observed.set(uid, [c]);
  }
  for (const raw of list(observedPins, 'host pin observations', 1)) {
    const row = record(raw, 'host unit pin observation');
    const primitive = identity(own(row, 'primitive_id'), 'host pin observation primitive ID');
    if (pinsByPrimitive.has(primitive)) throw new Error('Multiunit duplicate host pin observation');
    pinsByPrimitive.set(primitive, list(own(row, 'pins'), 'host unit pins', 1));
  }

  for (const raw of list(groups, 'source groups', 1)) {
    const group = record(raw, 'source group');
    const uid = identity(own(group, 'unique_id'), 'source unique ID');
    const designator = identity(own(group, 'designator'), 'source designator');
    const device = identity(own(group, 'device'), 'source device');
    const symbol = identity(own(group, 'symbol'), 'source symbol');
    if (sourceGroups.has(uid)) throw new Error('Multiunit duplicate source group');
    sourceGroups.add(uid);
    const units = list(own(group, 'units'), 'source group units', 2);
    const members = observed.get(uid);
    if (!members || members.length !== units.length) throw new Error('Multiunit source and host duplicate group sizes differ');
    const memberById = new Map(members.map(member => [own(member, 'primitiveId'), member]));
    const partIds = new Set<string>();
    const physicalNumbers = new Set<string>();
    const sourcePinNames = new Map<string, string>();
    const entry = record(own(enet, uid), 'ENET component for source group');
    const props = record(own(entry, 'props'), 'ENET component properties');
    if (own(props, 'Unique ID') !== uid || own(props, 'Designator') !== designator ||
        own(props, 'Device') !== device || own(props, 'Symbol') !== symbol)
      throw new Error('Multiunit ENET component identity mismatch');

    for (const rawUnit of units) {
      const unit = record(rawUnit, 'source unit');
      const primitive = identity(own(unit, 'primitive_id'), 'source primitive ID');
      const part = identity(own(unit, 'part_id'), 'source part ID');
      if (sourceUnits.has(primitive) || partIds.has(part)) throw new Error('Multiunit duplicate source primitive or part');
      sourceUnits.add(primitive);
      partIds.add(part);
      const member = memberById.get(primitive);
      if (!member || own(member, 'designator') !== designator || own(member, 'subPartName') !== part ||
          own(record(own(member, 'component'), 'host device'), 'uuid') !== device)
        throw new Error('Multiunit host unit identity mismatch');
      const sourcePins = list(own(unit, 'pins'), 'source unit pins', 1);
      const hostPins = pinsByPrimitive.get(primitive);
      if (!hostPins || hostPins.length !== sourcePins.length) throw new Error('Multiunit source and host unit pin counts differ');
      const hostById = new Map<string, Record<string, unknown>>();
      for (const rawPin of hostPins) {
        const pin = record(rawPin, 'host pin');
        const id = identity(own(pin, 'primitiveId'), 'host pin primitive ID');
        if (hostById.has(id)) throw new Error('Multiunit duplicate host pin primitive ID');
        hostById.set(id, pin);
      }
      for (const rawPin of sourcePins) {
        const pin = record(rawPin, 'source pin');
        const id = identity(own(pin, 'source_pin_id'), 'source pin ID');
        const number = identity(own(pin, 'number'), 'source pin number');
        const name = own(pin, 'name');
        if (typeof name !== 'string') throw new Error('Multiunit source pin name must be a string');
        if (physicalNumbers.has(number)) throw new Error('Multiunit physical pin numbers must be disjoint');
        physicalNumbers.add(number);
        sourcePinNames.set(number, name);
        const compositeId = `${primitive}-${id}`;
        if (compositePinIds.has(compositeId)) throw new Error('Multiunit duplicate composed pin primitive ID');
        compositePinIds.add(compositeId);
        const hostPin = hostById.get(compositeId);
        if (!hostPin || own(hostPin, 'pinNumber') !== number || own(hostPin, 'pinName') !== name)
          throw new Error('Multiunit host pin primitive ID, number or name mismatch');
      }
    }
    const pinMap = record(own(entry, 'pinInfoMap'), 'ENET pin map');
    if (Object.keys(pinMap).length !== physicalNumbers.size) throw new Error('Multiunit ENET pin map size differs');
    for (const number of physicalNumbers) {
      const pin = record(own(pinMap, number), 'ENET pin for source number');
      if (own(pin, 'number') !== number || typeof own(pin, 'name') !== 'string' || own(pin, 'name') !== sourcePinNames.get(number) || typeof own(pin, 'net') !== 'string')
        throw new Error('Multiunit ENET pin number, name or net is invalid');
      if (Object.hasOwn(pin, 'props')) {
        const pinProps = record(own(pin, 'props'), 'ENET pin properties');
        if (Object.hasOwn(pinProps, 'Pin Number') && own(pinProps, 'Pin Number') !== number)
          throw new Error('Multiunit ENET Pin Number property mismatch');
      }
    }
  }
  for (const [uid, members] of observed) {
    if ((members.length > 1) !== sourceGroups.has(uid)) throw new Error('Multiunit source groups and host duplicate IDs differ');
  }
  if (pinsByPrimitive.size !== sourceUnits.size) throw new Error('Multiunit unexpected host pin observation');
}
