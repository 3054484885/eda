/** Internal common view; reports retain their original folder/bundle representation. */
import type { observeProject, observeProjectReadOnly } from './source-project.js';
import type { observeBundle } from './source-bundle.js';

export type BoundProject=ReturnType<typeof observeProject>|ReturnType<typeof observeBundle>;
export type ScopedBoundProject=ReturnType<typeof observeProjectReadOnly>;
export type SourceBinding=ReturnType<typeof observeProject>['bindings'][number];

export function sourceBindings(project:BoundProject|ScopedBoundProject, scope:'strict'|'scoped-readonly'='strict'):SourceBinding[] {
  if('manifest' in project) {
    if(scope==='strict'&&project.kind!=='jlceda-source-project-observation') throw new Error('Strict folder project observation required');
    if(scope==='scoped-readonly'&&project.kind!=='jlceda-source-project-scoped-observation') throw new Error('Scoped read-only folder observation required');
    return project.bindings;
  }
  if(scope!=='strict') throw new Error('Scoped read-only folder observation required');
  return project.bindings.map(b=>({...b,observation:project.observation}));
}
export function sourceBoardIds(project:BoundProject|ScopedBoundProject, scope:'strict'|'scoped-readonly'='strict'):string[] {
  if('manifest' in project) {
    if(scope==='strict'&&project.kind!=='jlceda-source-project-observation') throw new Error('Strict folder project observation required');
    if(scope==='scoped-readonly'&&project.kind!=='jlceda-source-project-scoped-observation') throw new Error('Scoped read-only folder observation required');
    return Object.keys((project.manifest.profile as Record<string,unknown>).boards as object);
  }
  if(scope!=='strict') throw new Error('Scoped read-only folder observation required');
  return [...project.board_ids];
}
