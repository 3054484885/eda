/** Resolve candidate fields in native EDA rows. This is not the JSON artifact locator. */
import { createHash } from 'node:crypto';
import { resolvePointer } from './module-evidence-locator.js';
import { observeProject } from './source-project.js';
import type { SourceAtom } from './source-snapshot.js';

export interface NativeCandidateSelector {
  path: string;
  sha256: string;
  document_uuid: string;
  document_type: string;
  line: number;
  atom_id: string;
  field: string;
}

/** The caller supplies the inventory digest from an independently frozen receipt.
 * Completeness on disk is a caller obligation: the map must cover the entire folder.
 * A digest match checks supplied bytes, not the external origin of the receipt.
 */
export function resolveNativeCandidateFields(
  manifestPath: string, files: ReadonlyMap<string, Buffer>, expectedInventorySha256: string,
  selectors: readonly NativeCandidateSelector[],
) {
  if (!/^[a-f0-9]{64}$/.test(expectedInventorySha256) || !Array.isArray(selectors) ||
      selectors.length < 1 || selectors.length > 1024) throw new Error('Invalid candidate inventory digest or selector count');
  const project = observeProject(manifestPath, files);
  const inventory_sha256 = createHash('sha256').update(JSON.stringify(project.inventory), 'utf8').digest('hex');
  if (inventory_sha256 !== expectedInventorySha256) throw new Error('Candidate project inventory digest mismatch');
  const bindings = new Map(project.bindings.map(binding => [binding.path, binding]));
  const indexes = new Map<string, Map<number, SourceAtom>>();
  const seen = new Set<string>();
  const fields = selectors.map(selector => {
    if (!selector || typeof selector.path !== 'string' || !/\.(esch2|epcb2)$/.test(selector.path) ||
        typeof selector.document_uuid !== 'string' || typeof selector.document_type !== 'string' ||
        !Number.isSafeInteger(selector.line) || selector.line < 1 || typeof selector.atom_id !== 'string' ||
        !selector.atom_id || typeof selector.field !== 'string') throw new Error('Invalid native candidate selector');
    const { path, sha256, document_uuid, document_type, line, atom_id, field } = selector;
    const binding = bindings.get(path);
    if (!binding || binding.observation.source.sha256 !== sha256) throw new Error('Candidate artifact path or digest mismatch');
    const docKey = JSON.stringify([path, document_uuid, document_type]);
    let atoms = indexes.get(docKey);
    if (!atoms) {
      const doc = binding.observation.documents.find(d => d.uuid === document_uuid && d.doc_type === document_type);
      if (!doc) throw new Error('Candidate native document identity mismatch');
      atoms = new Map(doc.atoms.map(atom => [atom.line, atom]));
      indexes.set(docKey, atoms);
    }
    const atom = atoms.get(line);
    if (!atom || atom.id !== atom_id || atom.deleted || atom.data === null) throw new Error('Candidate active native row identity mismatch');
    const key = JSON.stringify([docKey, line, field]);
    if (seen.has(key)) throw new Error('Duplicate native candidate field selector');
    seen.add(key);
    const result = resolvePointer(atom.data, field);
    if (!result.ok) throw new Error('Candidate native payload field: '+result.reason);
    return {selector:{path,sha256,document_uuid,document_type,line,atom_id,field},value:result.value};
  });
  return {schema_version:1,kind:'jlceda-native-candidate-fields' as const,state:'observed-candidate' as const,
    manifest_path:manifestPath,inventory_sha256,inventory_files:project.inventory.length,fields,
    source_revision_verified:false,engineering_verified:false,migration_authorized:false};
}
