/** In-process handoff for a freshly supervised native pair. No receipt JSON is a trust port. */
import {createHash} from 'node:crypto';
import {verifyOwnedNativeSourceRevision, type OwnedSourceExpected, type OwnedNativeSourceSupervisor} from './owned-native-source-revision.js';
import {replaySourceRevision} from './source-revision-replay.js';
import {observeProjectReadOnly} from './source-project.js';
import {ENET_V2_MAX_BYTES} from './enet-v2.js';
import type {AuthorityVerifier, EnetCaptureReader, EnetSide, IndependentRevisionWitnessInput, RevisionArtifactObservation, RevisionAuthorityObservation, RevisionRunContext} from './independent-revision-witness-verifier.js';

type Capture = NonNullable<ReturnType<EnetCaptureReader['read']>>;
type SnapshotIdentity = Omit<IndependentRevisionWitnessInput['snapshot'], 'inventory'>;
export type NativeSavedRevisionBinding = Readonly<{
  snapshot:Readonly<SnapshotIdentity>;
  exports:readonly Readonly<{side:EnetSide; document_uuid:string; export_id:string; file_identity:string; bytes:number; sha256:string}>[];
}>;

/** A separate observer must attest this transformed snapshot and run, not merely the published archive. */
export interface NativeSavedRevisionAuthority {
  verify(observation:RevisionAuthorityObservation, run:RevisionRunContext, binding:NativeSavedRevisionBinding):ReturnType<AuthorityVerifier['verify']>;
}

export function replayOwnedNativeSourcePair(input:Readonly<{
  expected:OwnedSourceExpected;
  observation:RevisionAuthorityObservation;
  snapshotRootSha256:string;
  supervisor?:OwnedNativeSourceSupervisor;
  authority?:NativeSavedRevisionAuthority;
}>) {
  const blocked=(stage:string,reason:string)=>({state:'blocked' as const,stage,reason,source_revision_verified:false as const,
    engineering_verified:false as const,migration_authorized:false as const,replay:null});
  try {
    const {supervisor,authority,snapshotRootSha256}=input;
    if(!supervisor||!authority)return blocked('ports','Live supervisor and independent saved-revision authority are required');
    const observation={...input.observation}, expected={...input.expected};
    if(!['project-revision','host-readback'].includes(observation.authority)||!(/^[a-f0-9]{64}$/u.test(snapshotRootSha256)))
      return blocked('authority','Expected saved-project revision and snapshot root; an upstream commit does not attest converted bytes');
    const acquisition=supervisor.readAcquisition(expected.acquisition_id);
    if(!acquisition)return blocked('supervisor','Expected live acquisition is unavailable');
    const reader=acquisition.capture_reader;
    const sealed=new Map<EnetSide,Capture>();
    const lineage=verifyOwnedNativeSourceRevision(expected,{readAcquisition:()=>({...acquisition,...(reader?{capture_reader:{read(side,run){
      const f=reader.read(side,{...run});
      if(!f||!(f.bytes instanceof Uint8Array)||f.bytes.byteLength>ENET_V2_MAX_BYTES)return;
      const copy={...f,bytes:Buffer.from(f.bytes)};
      sealed.set(side,copy);
      return copy;
    }}}:{})})});
    if(lineage.state==='blocked')return blocked(lineage.stage,lineage.reason);
    const manifestPath=acquisition.save_event?.manifest_path;
    if(!manifestPath)return blocked('freeze','Saved project manifest unavailable');
    if(!(acquisition.frozen_files instanceof Map)||acquisition.frozen_files.size>512||
      ![...acquisition.frozen_files.values()].every(Buffer.isBuffer))return blocked('freeze','Frozen files no longer supply the verified file buffers');
    const files=new Map([...acquisition.frozen_files].map(([path,bytes])=>[path,Buffer.from(bytes)]));
    const project=observeProjectReadOnly(manifestPath,files);
    const inventorySha=createHash('sha256').update(JSON.stringify(project.inventory)).digest('hex');
    if(inventorySha!==lineage.inventory_sha256)return blocked('freeze','Project inventory changed after lineage verification');
    const {run}=lineage;
    const snapshot={snapshot_id:run.snapshot_id,project_uuid:run.project_uuid,root_sha256:snapshotRootSha256,inventory_sha256:inventorySha};
    const revision=observation.observed_value, authority_evidence_id=observation.evidence_id,coverage='complete' as const;
    const artifact=(kind:RevisionArtifactObservation['kind'],locator:string,bytes:number,sha256:string)=>
      ({kind,locator,bytes,sha256,revision,authority_evidence_id,coverage});
    const fileArtifact=(kind:RevisionArtifactObservation['kind'],path:string)=>{
      const row=project.inventory.find(f=>f.path===path);
      if(!row)throw Error(`Selected ${kind} file unavailable`);
      return artifact(kind,path,row.bytes,row.sha256);
    };
    const documentArtifact=(kind:'schematic-page'|'pcb-page',type:'SCH_PAGE'|'PCB',uuid:string)=>{
      const rows=project.bindings.filter(r=>r.doc_type===type&&r.uuid===uuid&&r.board===expected.board_uuid);
      if(rows.length!==1||!rows[0])throw Error(`Expected one ${kind} binding in saved project`);
      return {...fileArtifact(kind,rows[0].path),document_uuid:uuid};
    };
    const exportBindings=lineage.captured.map(({tab_id:_,...f})=>{
      const capture=sealed.get(f.side);
      if(!capture)throw Error(`Missing verified ${f.side} export`);
      return {...f,file_identity:capture.file_identity};
    });
    const witness:IndependentRevisionWitnessInput={snapshot:{...snapshot,inventory:project.inventory},authority:[observation],
      expected_run_id:run.run_id,expected_revision:revision,runs:[run],artifacts:[fileArtifact('manifest',project.manifest_path),
        documentArtifact('schematic-page','SCH_PAGE',expected.schematic_document_uuid),documentArtifact('pcb-page','PCB',expected.pcb_document_uuid),
        ...lineage.captured.map(f=>{
          const capture=sealed.get(f.side);
          if(!capture)throw Error(`Missing verified ${f.side} export`);
          return {...artifact('enet',capture.locator,f.bytes,f.sha256),enet_side:f.side,document_uuid:f.document_uuid};
        })]};
    const result=replaySourceRevision({manifestPath,files,snapshotRootSha256,snapshotId:run.snapshot_id,witness,
      authority:{verify:(claim,context)=>authority.verify(claim,context,{snapshot:{...snapshot},exports:exportBindings.map(f=>({...f}))})},capture:{read:side=>sealed.get(side)}});
    if(result.state==='blocked')return {...blocked('revision-replay',result.blockers.join('; ')),verification:result.verification};
    return {state:result.state,source_revision_verified:true as const, engineering_verified:false as const,migration_authorized:false as const,
      archive_sha256:lineage.archive_sha256,verification:result.verification,replay:result.replay};
  }catch(error){return blocked('handoff',(error instanceof Error?error.message:String(error)).slice(0,512));}
}
