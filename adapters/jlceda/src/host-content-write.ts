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
  if (!Number.isInteger(preflight.windows) || preflight.windows < 0) throw new Error('Invalid connector window count');
  if (preflight.connector !== 'connected' || preflight.windows < 1) throw new Error('Connector is not connected to an editor window');
  if (preflight.project_identity !== 'matched') throw new Error('Project identity is not matched');
  if (preflight.target_identity !== 'matched') throw new Error('Target identity is not matched');
}

function phase(value: Phase|undefined): Phase { return value ?? 'not-run'; }

export function assessHostContentWrite(planId: string, observations: HostWriteObservations): HostWriteResult {
  if (!planId) throw new Error('plan_id is required');
  const p = observations.preflight;
  const phases = {write: phase(observations.write), memory: phase(observations.memory), save: phase(observations.save), reopen: phase(observations.reopen), readback: phase(observations.readback)};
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

  let state: HostWriteState = 'unsupported';
  if (phases.write !== 'not-run') state = phases.write === 'failed' ? 'incomplete' : 'write-attempted';
  if (state !== 'unsupported' && phases.memory === 'matched') state = 'memory-changed';
  if (state !== 'unsupported' && phases.save === 'matched') state = 'save-confirmed';
  if (state !== 'unsupported' && phases.reopen === 'matched') state = 'reopen-confirmed';
  if (state !== 'unsupported' && phases.readback === 'matched') state = 'readback-matched';
  if (Object.values(phases).some(value => value === 'different' || value === 'unknown')) state = 'incomplete';
  if (p.connector !== 'connected' || p.windows < 1 || p.project_identity !== 'matched' || p.target_identity !== 'matched') {
    if (phases.write !== 'not-run') state = 'incomplete';
    else state = 'unsupported';
  }
  return {schema_version: 1, kind: 'jlceda-host-content-write-result', state, plan_id: planId, preflight: p, phases, unknowns, limits};
}
