/** In-process A1 handoff. A serialized verification result is never a trust input. */
import {createHash} from 'node:crypto';
import {observeProjectReadOnly} from './source-project.js';
import {observeScopedNetlistBinding} from './source-netlist.js';
import {observePcbEnetProjection} from './pcb-enet-projection.js';
import {verifyIndependentRevisionWitness, type AuthorityVerifier, type EnetCaptureReader,
  type EnetSide, type IndependentRevisionWitnessInput} from './independent-revision-witness-verifier.js';

const sha = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const sides = ['schematic', 'pcb'] as const;
type Capture = NonNullable<ReturnType<EnetCaptureReader['read']>>;

export interface SourceRevisionReplayInput {
  manifestPath: string;
  /** Complete project bytes read from the supervisor's selected snapshot. */
  files: ReadonlyMap<string, Buffer>;
  /** Immutable snapshot root from the supervisor; distinct from the inventory digest. */
  snapshotRootSha256: string;
  snapshotId: string;
  witness: IndependentRevisionWitnessInput;
  /** Injected by the supervisor only, never built from user JSON claims. */
  authority?: AuthorityVerifier;
  capture?: EnetCaptureReader;
}

export function replaySourceRevision(input: SourceRevisionReplayInput) {
  const blocked = (reason: string, verification: ReturnType<typeof verifyIndependentRevisionWitness> | null = null) =>
    ({state:'blocked' as const, blockers:[reason], verification, replay:null});
  try {
    const witness = structuredClone(input.witness);
    const snapshot = witness.snapshot;
    const project = observeProjectReadOnly(input.manifestPath, input.files);
    if (typeof input.snapshotId !== 'string' || !input.snapshotId.trim() || snapshot.snapshot_id !== input.snapshotId ||
        !/^[0-9a-f]{64}$/.test(input.snapshotRootSha256) || snapshot.root_sha256 !== input.snapshotRootSha256 ||
        project.inventory.filter(row => /\.eprj3$/i.test(row.path)).length !== 1 ||
        snapshot.inventory_sha256 !== sha(JSON.stringify(project.inventory))) {
      return blocked('Selected snapshot root or actual project inventory differs from the witness');
    }
    const runs = witness.runs.filter(row => row.run_id === witness.expected_run_id);
    const run = runs.length === 1 ? runs[0] : undefined;
    const manifests = witness.artifacts.filter(row => row.kind === 'manifest');
    const sch = project.bindings.filter(row => row.doc_type === 'SCH_PAGE' && row.uuid === run?.schematic_document_uuid);
    const pcb = project.bindings.filter(row => row.doc_type === 'PCB' && row.uuid === run?.pcb_document_uuid);
    const page = sch[0];
    const board = page?.board;
    if (!run || manifests.length !== 1 || manifests[0]?.locator !== project.manifest_path || sch.length !== 1 || pcb.length !== 1 ||
        !page || !board || pcb[0]?.board !== board ||
        !witness.artifacts.some(row => row.kind === 'schematic-page' && row.locator === page.path) ||
        !witness.artifacts.some(row => row.kind === 'pcb-page' && row.locator === pcb[0]?.path)) {
      return blocked('Witness documents do not match the actual paired source-page roles and board');
    }
    const captured = new Map<EnetSide, Capture>();
    const reader = input.capture;
    const captureReader: EnetCaptureReader | undefined = reader && {read(side, context) {
      const value = reader.read(side, {...context});
      if (!value) return;
      const copy = {...value, bytes:Buffer.from(value.bytes)};
      captured.set(side, copy);
      return copy;
    }};
    const authority = input.authority;
    const verification = verifyIndependentRevisionWitness(witness, authority && {verify(observation, context) {
      return authority.verify({...observation}, {...context});
    }}, captureReader);
    if (verification.state !== 'verified') return blocked('Independent same-revision verification unavailable or failed', verification);
    const observations = sides.map(side => {
      const entry = captured.get(side);
      if (!entry) throw Error('Verified ENET bytes unavailable for replay');
      const source = Buffer.from(entry.bytes);
      const {projectId} = JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(source));
      if (projectId !== snapshot.project_uuid) throw Error('ENET payload project does not match the selected project');
      const {bytes, ...identity} = entry;
      const sealed = {...identity, sha256:sha(bytes), byte_length:bytes.length};
      return side === 'schematic'
        ? {side, identity:sealed, observation:observeScopedNetlistBinding(project, source, board, page.uuid, 'observed-v2')}
        : {side, identity:sealed, observation:observePcbEnetProjection(project, source, {
          board_uuid:board, pcb_document_uuid:pcb[0]!.uuid, project_uuid:snapshot.project_uuid
        })};
    });
    const {inventory: _inventory, ...snapshotIdentity} = snapshot;
    return {state:'candidate-unreviewed' as const, blockers:[], verification,
      replay:{snapshot:{...snapshotIdentity, revision:verification.revision, authority_evidence_id:verification.authority_evidence_id},
        board, page_uuid:page.uuid, pcb_uuid:pcb[0]!.uuid, observations}};
  } catch (error) {
    return blocked(error instanceof Error ? error.message : String(error));
  }
}
