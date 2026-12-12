import { createHash } from 'node:crypto';
import { probe, parseEnvelope, runProcess, hashFile, type Runner, type RawResult } from './probe.js';

declare const eda: {
  dmt_Project: {
    getCurrentProjectInfo(): Promise<unknown>;
    getReadyState(uuid: string): Promise<unknown>;
  };
};

export interface TreeRequest { session: string; project_uuid: string; cli_version: string; }
export function checkRequest(request: TreeRequest): void {
  if (!request || typeof request.session !== 'string' || typeof request.project_uuid !== 'string' || typeof request.cli_version !== 'string' ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(request.session) || !/^[A-Za-z0-9_-]{1,128}$/.test(request.project_uuid) ||
      !/^[0-9]+\.[0-9]+\.[0-9]+(?:\.[A-Za-z0-9_-]+)?$/.test(request.cli_version)) {
    throw new Error('Explicit session, exact project UUID and CLI version are required');
  }
}

/** Compiles to standalone JS for the editor. No Node/imports, no external source. */
export async function readProjectTreeHost(request: { project_uuid: string }) {
  if (!request || typeof request.project_uuid !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(request.project_uuid)) {
    throw new Error('Invalid project identity');
  }
  if (typeof eda.dmt_Project?.getCurrentProjectInfo !== 'function' || typeof eda.dmt_Project?.getReadyState !== 'function') {
    throw new Error('Required read-only project API unavailable');
  }
  // Capture independent JSON values; API may return mutable objects backed by the editor tree.
  const capture = (value: unknown): unknown => {
    if (value === undefined) throw new Error('Project API returned undefined');
    return JSON.parse(JSON.stringify(value)) as unknown;
  };
  const before = capture(await eda.dmt_Project.getCurrentProjectInfo());
  if (!before || typeof before !== 'object' || (before as {uuid?: unknown}).uuid !== request.project_uuid) {
    throw new Error('Project identity mismatch before observation');
  }
  const ready_before = capture(await eda.dmt_Project.getReadyState(request.project_uuid));
  if (ready_before !== 'ready') throw new Error('Project not ready before observation');
  const after = capture(await eda.dmt_Project.getCurrentProjectInfo());
  if (!after || typeof after !== 'object' || (after as {uuid?: unknown}).uuid !== request.project_uuid) {
    throw new Error('Project identity mismatch after observation');
  }
  const ready_after = capture(await eda.dmt_Project.getReadyState(request.project_uuid));
  if (ready_after !== 'ready') throw new Error('Project not ready after observation');
  return { schema_version: 1, project_uuid: request.project_uuid, ready_before, ready_after, before, after };
}

// User input appears only in --args JSON, never interpolated into host source.
export const PROJECT_TREE_SOURCE = `return await (${readProjectTreeHost.toString()})(__CLI__.args);`;
const sha = (value: string): string => createHash('sha256').update(value).digest('hex');
const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']';
  if (object(value)) return '{' + Object.keys(value).sort().map((k) => JSON.stringify(k) + ':' + stableJson(value[k])).join(',') + '}';
  return JSON.stringify(value);
}

export function validateTree(value: unknown, expected: string) {
  if (!object(value) || value.schema_version !== 1 || value.project_uuid !== expected ||
      value.ready_before !== 'ready' || value.ready_after !== 'ready') throw new Error('Invalid project observation envelope');
  if (stableJson(value.before) !== stableJson(value.after)) throw new Error('Project tree changed during observation');
  const project = value.before;
  if (!object(project) || project.uuid !== expected || typeof project.itemType !== 'string' || !['Project', 'CBB Project'].includes(project.itemType) ||
      typeof project.name !== 'string' || typeof project.friendlyName !== 'string' || !Array.isArray(project.data)) {
    throw new Error('Missing or invalid project identity/tree');
  }
  const ids = new Set<string>();
  const boards = new Set<string>();
  const counts = { boards: 0, schematics: 0, pages: 0, pcbs: 0, panels: 0, pcb_absent_boards: 0 };
  function nonempty(value: unknown): value is string { return typeof value === 'string' && value.length > 0; }
  function visit(node: unknown, parentSchematic: string | null = null): void {
    if (!object(node) || typeof node.itemType !== 'string' || typeof node.name !== 'string') throw new Error('Unknown tree node');
    if (node.itemType === 'Board') {
      if (parentSchematic !== null || node.parentProjectUuid !== expected || boards.has(node.name) ||
          !object(node.schematic) || !['Schematic', 'CBB Schematic'].includes(String(node.schematic.itemType))) {
        throw new Error('Invalid board or dependencies');
      }
      boards.add(node.name); counts.boards++;
      visit(node.schematic);
      if (node.pcb === null || node.pcb === undefined) {
        // A board can exist before its PCB is created; preserve that state explicitly.
        counts.pcb_absent_boards++;
      } else {
        if (!object(node.pcb) || !['PCB', 'CBB PCB'].includes(String(node.pcb.itemType))) {
          throw new Error('Invalid board PCB dependency');
        }
        visit(node.pcb);
      }
      return;
    }
    if (!nonempty(node.uuid) || ids.has(node.uuid)) throw new Error('Missing/duplicate document UUID');
    ids.add(node.uuid);
    if (node.itemType === 'Schematic Page') {
      if (parentSchematic === null || node.parentSchematicUuid !== parentSchematic) throw new Error('Wrong page parent identity');
      counts.pages++; return;
    }
    if (parentSchematic !== null || node.parentProjectUuid !== expected) throw new Error('Wrong project parent identity');
    if (node.itemType === 'Schematic' || node.itemType === 'CBB Schematic') {
      if (!Array.isArray(node.page)) throw new Error('Unknown schematic page inventory');
      counts.schematics++;
      for (const page of node.page) visit(page, node.uuid);
    } else if (node.itemType === 'PCB' || node.itemType === 'CBB PCB') { counts.pcbs++; }
    else if (node.itemType === 'Panel') { counts.panels++; }
    else throw new Error('Unsupported tree node type');
  }
  for (const node of project.data) visit(node);
  return { project_uuid: expected, counts,
    sampled_tree_consistency: 'equal' as const, coverage: 'project-tree-only' as const,
    electrical_content: 'unknown' as const, persistence_verification: 'not-run' as const };
}

export async function observeProjectTree(binary: string, request: TreeRequest, timeoutMs = 15000, runner: Runner = runProcess) {
  checkRequest(request);
  const preflight = await probe(binary, timeoutMs, runner);
  const report = {
    schema_version: 1, kind: 'jlceda-project-tree-observation', adapter_version: '0.1.0',
    request: { ...request }, host_template_sha256: sha(PROJECT_TREE_SOURCE),
    preflight, invocation: null as null | { arguments: string[]; result: RawResult; value: unknown },
    summary: null as null | ReturnType<typeof validateTree>,
    binary_sha256_after_invoke: null as string | null,
    state: 'incomplete', error: null as string | null,
    limits: ['Repeated tree equality is sampled, not an atomic editor snapshot.',
      'Tree inventory does not establish components, pins, nets, footprints, layers, geometry or DRC.',
      'No write, save, reload, export, simulation, or retry is performed.',
      'Original private response remains diagnostic data; archive through the existing evidence CLI.'],
  };
  try {
    if (preflight.summary.state !== 'completed' || preflight.summary.connection !== 'ready') throw new Error('Native host is not available/compatible');
    const version = preflight.observations.find((x) => x.operation === 'version')?.value;
    if (!object(version) || version.version !== request.cli_version) throw new Error('Installed CLI version mismatch');
    const api = preflight.observations.find((x) => x.operation === 'project')?.value;
    const methods = object(api) && Array.isArray(api.methods) ? api.methods : [];
    if (!['getCurrentProjectInfo', 'getReadyState'].every(
      (name) => methods.some((m: unknown) => object(m) && m.name === name))) throw new Error('Required API not listed in installed documentation');
    const sessions = preflight.observations.find((x) => x.operation === 'sessions')?.value;
    if (!Array.isArray(sessions) || !sessions.every((s) => object(s) && typeof s.sessionId === 'string') ||
        sessions.filter((s) => s.sessionId === request.session).length !== 1) {
      throw new Error('Explicit session is missing, ambiguous or inventory format unknown');
    }
    const args = ['invoke', '--session', request.session, '--code', PROJECT_TREE_SOURCE,
      '--args', JSON.stringify({ project_uuid: request.project_uuid }), '--timeout', String(timeoutMs)];
    const raw = await runner(binary, args, timeoutMs);
    report.invocation = { arguments: args, result: raw, value: null };
    report.binary_sha256_after_invoke = await hashFile(binary);
    if (report.binary_sha256_after_invoke !== preflight.binary.sha256_after) throw new Error('Native CLI binary changed during invocation');
    if (raw.transport !== 'completed' || raw.exit_code !== 0) throw new Error('Project read failed or execution termination unknown; no retry');
    const value = parseEnvelope(raw.stdout);
    report.invocation.value = value;
    report.summary = validateTree(value, request.project_uuid);
    report.state = 'observed';
  } catch (e) { report.error = e instanceof Error ? e.message : String(e); }
  return report;
}
