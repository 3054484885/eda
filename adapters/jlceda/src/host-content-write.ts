/**
 * Gate and classify host content writes. This module never invokes editor code.
 * A live connector must provide the observations consumed here before a result
 * can advance past unsupported/incomplete.
 */

export type HostWriteState = 'unsupported'|'write-attempted'|'memory-changed'|'save-confirmed'|'reopen-confirmed'|'readback-matched'|'incomplete';
export type Phase = 'not-run'|'attempted'|'failed'|'matched'|'different'|'unknown';

export interface HostWritePreflight {
  connector: 'connected'|'missing'|'unknown';
  windows: number;
  project_identity: 'matched'|'mismatched'|'unknown';
  target_identity: 'matched'|'mismatched'|'unknown';
}

export interface HostWriteObservations {
  preflight: HostWritePreflight;
  write?: 'attempted'|'failed';
  memory?: Exclude<Phase, 'attempted'|'failed'>;
  save?: Exclude<Phase, 'attempted'|'failed'>;
  reopen?: Exclude<Phase, 'attempted'|'failed'>;
  readback?: Exclude<Phase, 'attempted'|'failed'>;
}

export interface HostWriteResult {
  schema_version: 1;
  kind: 'jlceda-host-content-write-result';
  state: HostWriteState;
  plan_id: string;
  preflight: HostWritePreflight;
  phases: {write: Phase; memory: Phase; save: Phase; reopen: Phase; readback: Phase};
  unknowns: string[];
  limits: string[];
}

export function assertHostWritePreflight(preflight: HostWritePreflight): void {
  validatePreflight(preflight);
  if (preflight.connector !== 'connected' || preflight.windows < 1) throw new Error('Connector is not connected to an editor window');
  if (preflight.project_identity !== 'matched') throw new Error('Project identity is not matched');
  if (preflight.target_identity !== 'matched') throw new Error('Target identity is not matched');
}

function validatePreflight(preflight: HostWritePreflight): void {
  if (!preflight || typeof preflight !== 'object' || Array.isArray(preflight)) throw new Error('Invalid host write preflight');
  const keys = ['connector', 'windows', 'project_identity', 'target_identity'];
  if (Object.keys(preflight).some(key => !keys.includes(key))) throw new Error('Unexpected preflight property');
  if (!Number.isInteger(preflight.windows) || preflight.windows < 0) throw new Error('Invalid connector window count');
  if (!['connected', 'missing', 'unknown'].includes(preflight.connector)) throw new Error('Invalid connector state');
  for (const key of ['project_identity', 'target_identity'] as const) {
    if (!['matched', 'mismatched', 'unknown'].includes(preflight[key])) throw new Error(`Invalid ${key}`);
  }
}

function phase(value: unknown, allowed: readonly string[], name: string): Phase {
  if (value === undefined) return 'not-run';
  if (typeof value !== 'string' || !allowed.includes(value)) throw new Error(`Invalid ${name} observation`);
  return value as Phase;
}

export function assessHostContentWrite(planId: string, observations: HostWriteObservations): HostWriteResult {
  if (typeof planId !== 'string' || !planId.trim()) throw new Error('plan_id is required');
  if (!observations || typeof observations !== 'object') throw new Error('Invalid host write observations');
  const p = observations.preflight;
  validatePreflight(p);
  const readPhases = ['not-run', 'matched', 'different', 'unknown'];
  const phases = {
    write: phase(observations.write, ['attempted', 'failed'], 'write'),
    memory: phase(observations.memory, readPhases, 'memory'),
    save: phase(observations.save, readPhases, 'save'),
    reopen: phase(observations.reopen, readPhases, 'reopen'),
    readback: phase(observations.readback, readPhases, 'readback')
  };
  const unknowns: string[] = [];
  const limits = [
    'This result classifies observed host phases; it does not prove ERC, DRC, simulation, manufacturing or physical hardware correctness.',
    'The editor API response, memory model, disk persistence, reopen state and field-level readback are separate facts.'
  ];
  if (p.connector !== 'connected' || p.windows < 1) unknowns.push('connector-window-not-connected');
  if (p.project_identity !== 'matched') unknowns.push('project-identity-not-matched');
  if (p.target_identity !== 'matched') unknowns.push('target-identity-not-matched');
  if (phases.write === 'not-run') unknowns.push('host-write-not-run');
  if (phases.memory === 'not-run') unknowns.push('memory-readback-not-run');
  if (phases.save === 'not-run') unknowns.push('persistence-not-run');
  if (phases.reopen === 'not-run') unknowns.push('reopen-readback-not-run');
  if (phases.readback === 'not-run') unknowns.push('field-readback-not-run');

  const chain = [
    ['memory', 'memory-changed'], ['save', 'save-confirmed'],
    ['reopen', 'reopen-confirmed'], ['readback', 'readback-matched']
  ] as const;
  let state: HostWriteState = phases.write === 'attempted' ? 'write-attempted' : 'unsupported';
  let prefixMatched = phases.write === 'attempted';
  let invalidChain = phases.write === 'failed';
  if (invalidChain) unknowns.push('host-write-failed');
  for (const [name, nextState] of chain) {
    const value = phases[name];
    if (value !== 'not-run' && !prefixMatched) {
      invalidChain = true;
      unknowns.push(`${name}-without-complete-prerequisites`);
    }
    if (value === 'different' || value === 'unknown') {
      invalidChain = true;
      unknowns.push(`${name}-${value}`);
    }
    prefixMatched = prefixMatched && value === 'matched';
    if (prefixMatched) state = nextState;
  }
  if (invalidChain) state = 'incomplete';
  if (p.connector !== 'connected' || p.windows < 1 || p.project_identity !== 'matched' || p.target_identity !== 'matched') {
    if (Object.values(phases).some(value => value !== 'not-run')) state = 'incomplete';
    else state = 'unsupported';
  }
  return {schema_version: 1, kind: 'jlceda-host-content-write-result', state, plan_id: planId, preflight: {...p}, phases, unknowns, limits};
}
