/**
 * Versioned, candidate-only unified module evidence graph.
 * The JSON Schema in knowledge/schemas is the wire authority. This compiler
 * applies the same closed enums and structural rules without trusting claims.
 */
import {createHash} from 'node:crypto';
import {stableJson} from './project-tree.js';
import {resolveModuleEvidenceLocator, type ModuleSnapshotInventory, type ModuleLocatorResolution} from './module-evidence-locator.js';

type Dict = Record<string, unknown>;
const sha = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);
const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.trim() === value;
const obj = (value: unknown): Dict | null => typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Dict : null;
const list = (value: unknown): unknown[] | null => Array.isArray(value) ? value : null;
const jsonObject = (value: unknown): value is Dict => {
  const root=obj(value); if(!root) return false;
  const seen=new Set<object>();
  const safe=(v:unknown):boolean=>{
    if(v===null||typeof v==='string'||typeof v==='boolean')return true;
    if(typeof v==='number')return Number.isFinite(v);
    if(typeof v!=='object')return false;
    if(seen.has(v))return false; seen.add(v);
    const ok=Array.isArray(v)?v.every(safe):Object.getPrototypeOf(v)===Object.prototype&&Object.values(v as Dict).every(safe);
    seen.delete(v);return ok;
  };
  return Object.getPrototypeOf(root)===Object.prototype&&Object.values(root).every(safe);
};
const hash = (value: unknown): string => createHash('sha256').update(stableJson(value), 'utf8').digest('hex');

export const MODULE_EVIDENCE_GRAPH_SCHEMA_VERSION = 1 as const;
export const MODULE_EVIDENCE_GRAPH_KIND = 'jlceda-module-evidence-graph' as const;
export const MODULE_NODE_KINDS = ['component','symbol','footprint','pin','wire','net','boundary_port','pcb_footprint','pad','track','via','evidence_locator'] as const;
export type ModuleNodeKind = typeof MODULE_NODE_KINDS[number];
export const MODULE_EVIDENCE_STATES = ['candidate','reviewed','validated','unknown','conflict','unsupported'] as const;
export type ModuleEvidenceState = typeof MODULE_EVIDENCE_STATES[number];
export const MODULE_RELATIONS = ['contains','has-symbol','has-footprint','has-pin','pin-on-net','wire-connects-pin','wire-on-net','boundary-on-net','maps-to-footprint','realizes-component','pad-of-footprint','pad-for-pin','track-on-net','via-on-net','located-by'] as const;
export type ModuleRelation = typeof MODULE_RELATIONS[number];
export const MODULE_WITNESS_KINDS = ['snapshot-binding','review','engineering-validation'] as const;
export type ModuleWitnessKind = typeof MODULE_WITNESS_KINDS[number];

export interface ModuleGraphSnapshot { snapshot_id: string; project_id: string; root_sha256: string; revision: string }
export interface ModuleGraphLocator {
  snapshot_id: string; project_id: string; root_sha256: string; revision: string;
  artifact_path: string; artifact_sha256: string; json_pointer: string;
}
export interface ModuleGraphWitness { kind: ModuleWitnessKind; locator: ModuleGraphLocator; attestation_sha256: string }
export interface ModuleGraphRootWitness extends Omit<ModuleGraphWitness, 'kind'> { kind: 'snapshot-binding' }
export interface ModuleGraphNodeInput {
  kind: ModuleNodeKind; identity: Record<string, string | number | boolean>; state: ModuleEvidenceState;
  locator: ModuleGraphLocator; properties?: Record<string, unknown>; witness?: ModuleGraphWitness;
}
export interface ModuleGraphEdgeInput {
  relation: ModuleRelation; from: string; to: string; state: ModuleEvidenceState; locator: ModuleGraphLocator;
  properties?: Record<string, unknown>; witness?: ModuleGraphWitness;
}
export interface ModuleEvidenceGraphInput {
  schema_version: 1; kind: typeof MODULE_EVIDENCE_GRAPH_KIND; source_snapshot: ModuleGraphSnapshot;
  nodes: ModuleGraphNodeInput[]; edges: ModuleGraphEdgeInput[]; witnesses?: ModuleGraphRootWitness[]; coverage: Omit<ModuleGraphCoverage, 'observed_node_count'|'observed_edge_count'> & { observed_node_count: number; observed_edge_count: number };
}
export const MODULE_GRAPH_BLOCKER_CODES = ['invalid-input','invalid-snapshot','identity-witness-missing','identity-witness-unverified','conflicting-snapshot-witnesses','coverage-incomplete','locator-snapshot-mismatch','invalid-locator','invalid-identity','normalized-identity-key-collision','duplicate-identity','duplicate-node-id','invalid-edge','orphan-edge','incompatible-edge','duplicate-edge','state-witness-missing','state-witness-unverified','witness-snapshot-mismatch'] as const;
export type ModuleGraphBlockerCode = typeof MODULE_GRAPH_BLOCKER_CODES[number];
export interface ModuleEvidenceGraphBlocker { code: ModuleGraphBlockerCode; path: string; detail: string }
export interface ModuleGraphCoverage { expected_node_count: number; observed_node_count: number; expected_edge_count: number; observed_edge_count: number; truncated: boolean }
export interface ModuleEvidenceGraphResult {
  schema_version: 1; kind: typeof MODULE_EVIDENCE_GRAPH_KIND; state: 'candidate'|'blocked';
  source_snapshot: ModuleGraphSnapshot; identity_assessment: 'unverified'; coverage: ModuleGraphCoverage;
  nodes: Array<ModuleGraphNodeInput & { node_id: string; evidence_state: ModuleEvidenceState; state_authority: 'declared-unverified'; witness_assessment: 'unverified'|'not-required' }>;
  edges: Array<ModuleGraphEdgeInput & { edge_id: string; from_id: string; to_id: string; evidence_state: ModuleEvidenceState; state_authority: 'declared-unverified'; witness_assessment: 'unverified'|'not-required' }>;
  blockers: ModuleEvidenceGraphBlocker[];
  limits: string[];
}

/** Deterministic lookup ID required when authoring edge endpoints. */
export function moduleGraphNodeId(snapshot: ModuleGraphSnapshot, kind: ModuleNodeKind, identity: Record<string,string|number|boolean>): string | null {
  if (!validSnapshot(snapshot) || !MODULE_NODE_KINDS.includes(kind) || !validIdentity(identity) || hasNormalizedIdentityKeyCollision(identity)) return null;
  return `${kind}:${hash({snapshot_id:snapshot.snapshot_id,project_id:snapshot.project_id,root_sha256:snapshot.root_sha256.toLowerCase(),revision:snapshot.revision,kind,identity:normalizeIdentity(identity)})}`;
}

const cleanKeys = (row: Dict, required: string[], allowed: string[]): boolean =>
  required.every(key => Object.hasOwn(row, key)) && Object.keys(row).every(key => allowed.includes(key));
const nonNegativeSafeInteger = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const safeCount = (value: unknown): number => nonNegativeSafeInteger(value) ? value : 0;
const validSnapshot = (value: unknown): value is ModuleGraphSnapshot => {
  const row = obj(value);
  return !!row && cleanKeys(row, ['snapshot_id','project_id','root_sha256','revision'], ['snapshot_id','project_id','root_sha256','revision']) &&
    text(row.snapshot_id) && text(row.project_id) && sha(row.root_sha256) && text(row.revision);
};
const validLocator = (value: unknown): value is ModuleGraphLocator => {
  const row = obj(value);
  return !!row && cleanKeys(row, ['snapshot_id','project_id','root_sha256','revision','artifact_path','artifact_sha256','json_pointer'], ['snapshot_id','project_id','root_sha256','revision','artifact_path','artifact_sha256','json_pointer']) &&
    text(row.snapshot_id) && text(row.project_id) && sha(row.root_sha256) && text(row.revision) && text(row.artifact_path) &&
    !row.artifact_path.startsWith('/') && !row.artifact_path.includes('\\') && !/^[A-Za-z]:/.test(row.artifact_path) && !row.artifact_path.split('/').some(part => part === '.' || part === '..') &&
    sha(row.artifact_sha256) && typeof row.json_pointer === 'string' && validJsonPointer(row.json_pointer);
};
const validJsonPointer = (value:string):boolean => value==='' || (value.startsWith('/') && !/(?:~(?![01]))/.test(value));
const validWitness = (value: unknown): value is ModuleGraphWitness => {
  const row = obj(value);
  return !!row && cleanKeys(row, ['kind','locator','attestation_sha256'], ['kind','locator','attestation_sha256']) &&
    MODULE_WITNESS_KINDS.includes(row.kind as ModuleWitnessKind) && validLocator(row.locator) && sha(row.attestation_sha256);
};
const validRootWitness = (value: unknown): value is ModuleGraphRootWitness => validWitness(value) && value.kind === 'snapshot-binding';
const validIdentity = (value: unknown): value is Record<string, string|number|boolean> => {
  const row = obj(value);
  return !!row && Object.keys(row).length > 0 && Object.keys(row).every(k => text(k)) && Object.values(row).every(v =>
    (typeof v === 'string' && text(v)) || (typeof v === 'number' && Number.isFinite(v)) || typeof v === 'boolean');
};
const hasNormalizedIdentityKeyCollision = (identity:Record<string,string|number|boolean>):boolean =>
  new Set(Object.keys(identity).map(key=>key.normalize('NFC'))).size!==Object.keys(identity).length;
const compatible = (relation: ModuleRelation, from: ModuleNodeKind, to: ModuleNodeKind): boolean => {
  const pairs: Record<ModuleRelation, Array<[ModuleNodeKind,ModuleNodeKind]>> = {
    contains:[['component','symbol'],['component','footprint'],['pcb_footprint','pad']],
    'has-symbol':[['component','symbol']], 'has-footprint':[['component','footprint']], 'has-pin':[['component','pin']],
    'pin-on-net':[['pin','net']], 'wire-connects-pin':[['wire','pin']], 'wire-on-net':[['wire','net']],
    'boundary-on-net':[['boundary_port','net']], 'maps-to-footprint':[['pcb_footprint','footprint']],
    'realizes-component':[['pcb_footprint','component']], 'pad-of-footprint':[['pad','pcb_footprint']],
    'pad-for-pin':[['pad','pin']], 'track-on-net':[['track','net']], 'via-on-net':[['via','net']],
    'located-by': MODULE_NODE_KINDS.filter(k=>k!=='evidence_locator').map(k=>[k,'evidence_locator']) as Array<[ModuleNodeKind,ModuleNodeKind]>,
  };
  return pairs[relation].some(pair=>pair[0]===from&&pair[1]===to);
};

/**
 * Compiles untrusted declarations. Node IDs use NFC-normalized, case-preserving
 * identity values plus immutable source snapshot identity. Locators are exact;
 * missing data is an error/unknown, never inferred as absence or NC.
 */
export function compileModuleEvidenceGraph(input: unknown): ModuleEvidenceGraphResult {
  const blockers: ModuleEvidenceGraphBlocker[]=[];
  const add=(code:ModuleGraphBlockerCode,path:string,detail:string)=>blockers.push({code,path,detail});
  const row=obj(input);
  const snapshot=row?.source_snapshot;
  if (!row || !cleanKeys(row,['schema_version','kind','source_snapshot','nodes','edges','coverage'],['schema_version','kind','source_snapshot','nodes','edges','witnesses','coverage']) ||
      row.schema_version!==1 || row.kind!==MODULE_EVIDENCE_GRAPH_KIND || !Array.isArray(row.nodes) || !Array.isArray(row.edges) ||
      (row.witnesses!==undefined&&!Array.isArray(row.witnesses))) {
    add('invalid-input','/','Input must match the closed v1 graph source contract.');
  }
  if(!validSnapshot(snapshot)) add('invalid-snapshot','/source_snapshot','Snapshot needs exact non-empty project and revision identity plus a SHA-256 root.');
  const cov=obj(row?.coverage);
  const coverage:ModuleGraphCoverage={expected_node_count:safeCount(cov?.expected_node_count),observed_node_count:safeCount(cov?.observed_node_count),expected_edge_count:safeCount(cov?.expected_edge_count),observed_edge_count:safeCount(cov?.observed_edge_count),truncated:cov?.truncated===true};
  const covKeys=['expected_node_count','observed_node_count','expected_edge_count','observed_edge_count','truncated'];
  if(!cov||!cleanKeys(cov,covKeys,covKeys)||!nonNegativeSafeInteger(cov.expected_node_count)||!nonNegativeSafeInteger(cov.observed_node_count)||!nonNegativeSafeInteger(cov.expected_edge_count)||!nonNegativeSafeInteger(cov.observed_edge_count)||coverage.observed_node_count!==list(row?.nodes)?.length||coverage.observed_edge_count!==list(row?.edges)?.length||coverage.expected_node_count!==coverage.observed_node_count||coverage.expected_edge_count!==coverage.observed_edge_count||cov.truncated!==false) add('coverage-incomplete','/coverage','Declared counts must be non-negative safe integers matching retained arrays and truncated must be false.');
  const safeSnapshot:ModuleGraphSnapshot=validSnapshot(snapshot)?structuredClone(snapshot):{snapshot_id:'invalid',project_id:'invalid',root_sha256:'0'.repeat(64),revision:'invalid'};
  const witnesses=list(row?.witnesses)??[];
  const verify=(w:unknown,path:string,requiredKind?:ModuleWitnessKind):'unverified'|'not-required'=>{
    if(w===undefined&&requiredKind===undefined)return 'not-required';
    if(!validWitness(w)){add(requiredKind==='snapshot-binding'?'identity-witness-missing':'state-witness-missing',path,'A typed witness with exact locator and digest is required.');return 'unverified';}
    if(requiredKind&&w.kind!==requiredKind){add(requiredKind==='snapshot-binding'?'identity-witness-missing':'state-witness-missing',path,`Witness kind must be ${requiredKind}.`);return 'unverified';}
    if(!validLocator(w.locator)||!validSnapshot(snapshot)||!sameSnapshot(w.locator,safeSnapshot)){add('witness-snapshot-mismatch',path,'Witness locator is not bound to the declared snapshot tuple.');return 'unverified';}
    add(requiredKind==='snapshot-binding'?'identity-witness-unverified':'state-witness-unverified',path,'Witness format is structurally valid, but this low-level contract has no trusted cryptographic verifier.');return 'unverified';
  };
  const snapshotWitnesses:ModuleGraphRootWitness[]=[];
  witnesses.forEach((raw,index)=>{
    if(!validRootWitness(raw)) {
      add('invalid-input',`/witnesses/${index}`,'Root witnesses must be structurally valid snapshot-binding witnesses.');
      return;
    }
    snapshotWitnesses.push(raw);
  });
  if(snapshotWitnesses.length>1) add('conflicting-snapshot-witnesses','/witnesses','At most one snapshot-binding witness is allowed; no witness is selected when duplicates exist.');
  if(witnesses.length===0) verify(undefined,'/witnesses/snapshot-binding','snapshot-binding');
  else if(witnesses.length===1&&snapshotWitnesses.length===1) verify(snapshotWitnesses[0],'/witnesses/snapshot-binding','snapshot-binding');
  else if(!blockers.some(b=>b.path.startsWith('/witnesses/'))) add('identity-witness-missing','/witnesses','Exactly one valid snapshot-binding witness is required.');
  const nodeRows=list(row?.nodes)??[], edgeRows=list(row?.edges)??[];
  const nodes:ModuleEvidenceGraphResult['nodes']=[];
  const byDeclaredId=new Map<string,ModuleNodeKind>();
  const seenIdentity=new Set<string>(), seenNodeIds=new Set<string>();
  nodeRows.forEach((raw,index)=>{
    const path=`/nodes/${index}`, n=obj(raw);
    if(!n||!cleanKeys(n,['kind','identity','state','locator'],['kind','identity','state','locator','properties','witness'])||
      !MODULE_NODE_KINDS.includes(n.kind as ModuleNodeKind)||!MODULE_EVIDENCE_STATES.includes(n.state as ModuleEvidenceState)||
      !validLocator(n.locator)|| (n.properties!==undefined&&!jsonObject(n.properties)) || (n.witness!==undefined&&!validWitness(n.witness))){add('invalid-input',path,'Node has missing, unknown, nullable or invalid contract fields.');return;}
    const kind=n.kind as ModuleNodeKind, loc=n.locator as ModuleGraphLocator, identity=n.identity;
    if(!validIdentity(identity)){add('invalid-identity',`${path}/identity`,'Identity must contain at least one finite scalar key/value; strings are NFC-normalized and case-preserving.');return;}
    if(hasNormalizedIdentityKeyCollision(identity)){add('normalized-identity-key-collision',`${path}/identity`,'Identity keys collide after NFC normalization.');return;}
    if(!sameSnapshot(loc,safeSnapshot)){add('locator-snapshot-mismatch',`${path}/locator`,'Locator snapshot tuple must exactly match the graph snapshot.');return;}
    const canonicalIdentity=normalizeIdentity(identity);
    const identityKey=stableJson({kind,identity:canonicalIdentity});
    if(seenIdentity.has(identityKey)){add('duplicate-identity',`${path}/identity`,'Duplicate normalized kind+identity fails closed.');return;}
    seenIdentity.add(identityKey);
    const nodeId=`${kind}:${hash({snapshot_id:safeSnapshot.snapshot_id,project_id:safeSnapshot.project_id,root_sha256:safeSnapshot.root_sha256.toLowerCase(),revision:safeSnapshot.revision,kind,identity:canonicalIdentity})}`;
    if(seenNodeIds.has(nodeId)){add('duplicate-node-id',path,'Stable node ID collision fails closed.');return;}
    seenNodeIds.add(nodeId);byDeclaredId.set(stableJson({kind,identity:canonicalIdentity}),kind);
    const declared=n.state as ModuleEvidenceState;
    const needed:ModuleWitnessKind|undefined=declared==='reviewed'?'review':declared==='validated'?'engineering-validation':undefined;
    const witnessState=verify(n.witness,`${path}/witness`,needed);
    const effective=needed?'candidate':declared;
    nodes.push({...structuredClone(n) as unknown as ModuleGraphNodeInput,node_id:nodeId,evidence_state:effective,state_authority:'declared-unverified',witness_assessment:witnessState});
  });
  const nodeById=new Map(nodes.map(n=>[n.node_id,n]));
  const edges:ModuleEvidenceGraphResult['edges']=[];const seenEdgeIds=new Set<string>();
  edgeRows.forEach((raw,index)=>{
    const path=`/edges/${index}`,e=obj(raw);
    if(!e||!cleanKeys(e,['relation','from','to','state','locator'],['relation','from','to','state','locator','properties','witness'])||
      !MODULE_RELATIONS.includes(e.relation as ModuleRelation)||!text(e.from)||!text(e.to)||!MODULE_EVIDENCE_STATES.includes(e.state as ModuleEvidenceState)||
      !validLocator(e.locator)||(e.properties!==undefined&&!jsonObject(e.properties))||(e.witness!==undefined&&!validWitness(e.witness))){add('invalid-edge',path,'Edge has missing, unknown, nullable or invalid contract fields.');return;}
    const from=nodeById.get(e.from),to=nodeById.get(e.to);
    if(!from||!to){add('orphan-edge',path,'Both endpoints must resolve to compiled stable node IDs.');return;}
    if(!sameSnapshot(e.locator,safeSnapshot)){add('locator-snapshot-mismatch',`${path}/locator`,'Locator snapshot tuple must exactly match the graph snapshot.');return;}
    const relation=e.relation as ModuleRelation;
    if(!compatible(relation,from.kind,to.kind)){add('incompatible-edge',path,`Relation ${relation} cannot connect ${from.kind} to ${to.kind}.`);return;}
    const state=e.state as ModuleEvidenceState, needed:ModuleWitnessKind|undefined=state==='reviewed'?'review':state==='validated'?'engineering-validation':undefined;
    const witnessState=verify(e.witness,`${path}/witness`,needed);
    const effective=needed?'candidate':state;
    const edgeId=`${relation}:${hash({from:e.from,to:e.to,state:effective,locator:e.locator})}`;
    if(seenEdgeIds.has(edgeId)){add('duplicate-edge',path,'Duplicate edge identity fails closed.');return;}seenEdgeIds.add(edgeId);
    edges.push({...structuredClone(e) as unknown as ModuleGraphEdgeInput,edge_id:edgeId,from_id:e.from,to_id:e.to,evidence_state:effective,state_authority:'declared-unverified',witness_assessment:witnessState});
  });
  const fatal=blockers.some(b=>!b.code.startsWith('state-witness-')&&b.code!=='identity-witness-unverified'&&b.code!=='identity-witness-missing');
  return {schema_version:1,kind:MODULE_EVIDENCE_GRAPH_KIND,state:fatal?'blocked':'candidate',source_snapshot:safeSnapshot,identity_assessment:'unverified',coverage,nodes,edges,blockers,limits:[
    'Graph compilation validates declarations and referential integrity; it does not prove electrical, functional, physical, manufacturing, simulation or DRC correctness.',
    'This is a low-level evidence graph contract, not the M4.1-A content admission gate; it cannot admit A1 evidence.',
    'Snapshot identity and witnesses remain unverified. No callback or matching root_sha256 string is accepted as production authentication.',
    'Reviewed/validated declarations remain candidates until an external trusted review and validation gate supplies independently authenticated evidence.',
    'Missing, unobserved, empty or unsupported data is never inferred as absent or NC.',
  ]};
}
function sameSnapshot(locator:ModuleGraphLocator,snapshot:ModuleGraphSnapshot):boolean {
  return locator.snapshot_id===snapshot.snapshot_id&&locator.project_id===snapshot.project_id&&locator.root_sha256.toLowerCase()===snapshot.root_sha256.toLowerCase()&&locator.revision===snapshot.revision;
}
function normalizeIdentity(identity:Record<string,string|number|boolean>):Record<string,string|number|boolean> {
  return Object.fromEntries(Object.entries(identity).map(([key,value])=>[key.normalize('NFC'),typeof value==='string'?value.normalize('NFC'):value]).sort(([a],[b])=>String(a)<String(b)?-1:String(a)>String(b)?1:0));
}

export interface ResolvedModuleEvidenceGraphResult {
  state: 'candidate'|'blocked';
  graph: ModuleEvidenceGraphResult;
  locator_resolutions: Array<{path:string; resolution:ModuleLocatorResolution}>;
  blockers: Array<{code:string;path:string;detail:string}>;
  limits: string[];
}

/**
 * Compiles the declared graph and resolves every node, edge and root-witness
 * locator against actual bytes from one complete, digest-bound snapshot inventory.
 * A candidate result proves only path/byte/pointer correspondence within that
 * supplied observation. Snapshot authority, electrical truth and A1 admission
 * remain external and unverified.
 */
export function compileResolvedModuleEvidenceGraph(
  input: ModuleEvidenceGraphInput,
  inventory: ModuleSnapshotInventory,
  artifactBytes: ReadonlyMap<string, Uint8Array>,
): ResolvedModuleEvidenceGraphResult {
  const graph=compileModuleEvidenceGraph(input);
  const blockers:Array<{code:string;path:string;detail:string}>=[...graph.blockers];
  const locator_resolutions:Array<{path:string;resolution:ModuleLocatorResolution}>=[];
  if(graph.state==='candidate') {
    const locators:Array<{path:string;locator:ModuleGraphLocator}>=[
      ...graph.nodes.map((node,index)=>({path:`/nodes/${index}/locator`,locator:node.locator})),
      ...graph.edges.map((edge,index)=>({path:`/edges/${index}/locator`,locator:edge.locator})),
      ...(input.witnesses??[]).map((witness,index)=>({path:`/witnesses/${index}/locator`,locator:witness.locator})),
      ...graph.nodes.flatMap((node,index)=>node.witness?[{path:`/nodes/${index}/witness/locator`,locator:node.witness.locator}]:[]),
      ...graph.edges.flatMap((edge,index)=>edge.witness?[{path:`/edges/${index}/witness/locator`,locator:edge.witness.locator}]:[]),
    ];
    for(const row of locators) {
      const resolution=resolveModuleEvidenceLocator(row.locator,inventory,artifactBytes);
      locator_resolutions.push({path:row.path,resolution});
      for(const blocker of resolution.blockers) blockers.push({code:`locator-${blocker.code}`,path:row.path,detail:blocker.detail});
    }
  }
  const locatorBlocked=locator_resolutions.some(row=>row.resolution.state==='blocked');
  const state=graph.state==='blocked'||locatorBlocked?'blocked':'candidate';
  return {state,graph,locator_resolutions,blockers,limits:[
    'Resolved status covers exact locator path, artifact bytes and JSON Pointer against the supplied complete inventory only.',
    'The inventory and snapshot tuple are caller-supplied observations; this wrapper does not authenticate an external source revision or a fresh EDA host export.',
    'This graph remains candidate-only and cannot admit M4.1-A1, prove electrical or physical correctness, or replace independent save/reopen, pin/net, pin/pad and DRC verification.',
  ]};
}
