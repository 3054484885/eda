/** Internal common view; reports retain their original folder/bundle representation. */
import type { observeProject } from './source-project.js';
import type { observeBundle } from './source-bundle.js';

export type BoundProject=ReturnType<typeof observeProject>|ReturnType<typeof observeBundle>;
export type SourceBinding=ReturnType<typeof observeProject>['bindings'][number];

export function sourceBindings(project:BoundProject):SourceBinding[] {
  if('manifest' in project) {
    if(project.kind!=='jlceda-source-project-observation') throw new Error('Strict folder project observation required');
    return project.bindings;
  }
  return project.bindings.map(b=>({...b,observation:project.observation}));
}
export function sourceBoardIds(project:BoundProject):string[] {
  if('manifest' in project) {
    if(project.kind!=='jlceda-source-project-observation') throw new Error('Strict folder project observation required');
    return Object.keys((project.manifest.profile as Record<string,unknown>).boards as object);
  }
  return [...project.board_ids];
}
