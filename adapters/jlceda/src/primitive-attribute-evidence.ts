import type {SourceAtom, SourceDocument} from './source-snapshot.js';

const keys = ['Unique ID', 'Designator', 'Device', 'Symbol', 'Footprint'] as const;
type FileIdentity = {path:string;sha256:string};

/** Observe declarations on one exact source primitive; do not resolve library or ENET identities. */
export function observePrimitiveAttributeEvidence(document: SourceDocument, owner: SourceAtom, file: FileIdentity) {
  if (owner.type !== 'COMPONENT' || owner.deleted || !owner.data ||
      !document.atoms.includes(owner) || document.atoms.filter(a => !a.deleted && a.id === owner.id).length !== 1)
    throw Error('Expected one active COMPONENT owned by the selected document');
  const locate = (atom: SourceAtom, field?: string) => ({path:file.path,sha256:file.sha256,document_uuid:document.uuid,
    document_type:document.doc_type,atom_id:atom.id,line:atom.line,...(field ? {field} : {})});
  type Claim = {value:unknown;source:ReturnType<typeof locate>;parent_link:{value:string;source:ReturnType<typeof locate>}|null};
  const rows = document.atoms.filter(a => !a.deleted && a.type === 'ATTR' && a.data?.parentId === owner.id);
  const inline = owner.data.attrs;
  return {source:locate(owner),part_id:owner.data.partId ?? null,fields:Object.fromEntries(keys.map(key => {
    const claims: Claim[] = rows.filter(a => a.data?.key === key).map(a => ({value:a.data?.value ?? null,
      source:locate(a,'/value'),parent_link:{value:owner.id,source:locate(a,'/parentId')}}));
    if (inline && typeof inline === 'object' && !Array.isArray(inline) && Object.hasOwn(inline,key))
      claims.push({value:(inline as Record<string,unknown>)[key] ?? null,source:locate(owner,`/attrs/${key}`),parent_link:null});
    const value = claims[0]?.value;
    const state = !claims.length ? 'missing' : claims.length > 1 ? 'ambiguous' :
      typeof value === 'string' && value.trim() && !/[\x00-\x1f\x7f]/.test(value) ? 'explicit' : 'invalid';
    return [key,{state,claims}] as const;
  }))};
}
