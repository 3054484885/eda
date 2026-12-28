import { parseEnetV2Document } from './enet-v2.js';

export interface ScopePage {
  page: string;
  board: string;
  net: string;
  terminals: readonly [{ uid: string; pin: string }, { uid: string; pin: string }];
}
export interface ScopeCapture { activePage: string; enet: string; expectedProject?: string }
const array = (value: unknown): boolean => Array.isArray(value);
const text = (x: unknown): x is string => typeof x === 'string' && x.trim().length > 0;

/** Classifies a controlled marker experiment only. Never supplies revision or A1 authority. */
export function classifyEnetScope(pages: readonly ScopePage[], captures: readonly ScopeCapture[]) {
  const fail = (reason: string) => ({ observation: 'unknown' as const, reason, revision_authority: 'unknown' as const });
  if (!array(pages) || pages.length !== 3 || !pages.every(p => p && text(p.page) && text(p.board) && text(p.net) &&
      array(p.terminals) && p.terminals.length === 2 && p.terminals.every(t => t && text(t.uid) && text(t.pin))))
    return fail('invalid-marker-design');
  const ids = new Set(pages.map(p => p.page));
  if (ids.size !== 3 || new Set(pages.map(p => p.board)).size !== 2 || new Set(pages.map(p => p.net)).size !== 3 ||
      new Set(pages.flatMap(p => p.terminals.map(t => t.uid))).size !== 6) return fail('invalid-marker-design');
  if (!array(captures) || captures.length !== 3 || !captures.every(c => c && ids.has(c.activePage) && text(c.enet)) ||
      new Set(captures.map(c => c.activePage)).size !== 3) return fail('incomplete-capture-matrix');
  const pinned = captures.some(c => c.expectedProject !== undefined);
  if (pinned && !captures.every(c => text(c.expectedProject))) return fail('invalid-project-identity');

  const observations: { capture: ScopeCapture; visible: Set<string>; sha256: string }[] = [];
  const unpinnedProjects = new Set<string | undefined>();
  for (const capture of captures) {
    const {report, document} = parseEnetV2Document(capture.enet);
    if (!report.graph || !document) return fail('invalid-enet');
    const project = Object.hasOwn(document, 'projectId') ? document.projectId : undefined;
    if (project !== undefined && !text(project)) return fail('invalid-project-identity');
    if (capture.expectedProject !== undefined) {
      if (project !== capture.expectedProject) return fail('project-identity-mismatch');
    } else {
      unpinnedProjects.add(project);
      if (unpinnedProjects.size > 1) return fail('project-identity-mismatch');
    }
    const components = new Map(report.graph.components.map(c => [c.id, c]));
    const nets = new Map(report.graph.nets.map(n => [n.name, n.pins]));
    const visible = new Set<string>();
    for (const marker of pages) {
      const found = marker.terminals.map(t => components.get(t.uid));
      const endpoints = nets.get(marker.net);
      if (!found.some(Boolean) && !endpoints) continue;
      // A partial marker or a foreign endpoint is inconsistent, not evidence of absence.
      if (endpoints?.length !== 2 || !marker.terminals.every((t, i) =>
          found[i]?.props['Unique ID'] === t.uid && endpoints.some(p => p.component_id === t.uid && p.pin_id === t.pin)))
        return fail('inconsistent-marker');
      visible.add(marker.page);
    }
    if (!visible.has(capture.activePage)) return fail('missing-active-control');
    observations.push({ capture, visible, sha256: report.source_sha256 });
  }
  const candidates = (['active-page', 'active-board', 'project'] as const).filter(mode => observations.every(({ capture, visible }) => {
    const active = pages.find(p => p.page === capture.activePage)!;
    const expected = pages.filter(p => mode === 'project' || (mode === 'active-board' ? p.board === active.board : p.page === active.page));
    return expected.length === visible.size && expected.every(p => visible.has(p.page));
  }));
  if (candidates.length !== 1) return fail('unclassified-capture-matrix');
  return { observation: candidates[0]!, revision_authority: 'unknown' as const,
    captures: observations.map(({capture,visible,sha256}) => ({active_page: capture.activePage, visible_pages: [...visible], source_sha256: sha256})) };
}
