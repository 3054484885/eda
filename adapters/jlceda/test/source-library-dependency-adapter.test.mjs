import assert from 'node:assert/strict';
import test from 'node:test';
import {adaptSourceLibraryDependencies} from '../build/source-library-dependency-adapter.js';

const digest='a'.repeat(64);
function binding(attributes={Symbol:'sym-1',Footprint:'fp-1'}) {
  const meta={line:7,type:'META',id:'meta-1',ticket:1,shell:{},deleted:false,data:{attributes}};
  const device={doc_type:'DEVICE',uuid:'dev-1',header:{},shell:{},start_line:1,atoms:[meta]};
  const symbol={doc_type:'SYMBOL',uuid:'sym-1',header:{},shell:{},start_line:8,atoms:[]};
  const footprint={doc_type:'FOOTPRINT',uuid:'fp-1',header:{},shell:{},start_line:9,atoms:[]};
  return {path:'library/device.jsonl',uuid:'dev-1',doc_type:'DEVICE',board:'board-1',parent:null,
    observation:{source:{sha256:digest,bytes:100},documents:[device,symbol,footprint]}};
}

test('adapts supported source edges with exact provenance and conservative target state',()=>{
  const result=adaptSourceLibraryDependencies(binding(),['dev-1']);
  assert.equal(result.inputs.length,2);
  assert.equal(result.observations.length,2);
  assert.deepEqual(result.inputs.map(x=>x.dependency_kind),['SYMBOL','FOOTPRINT']);
  assert.deepEqual(result.inputs.map(x=>x.source_locator.field_path),['/attributes/Symbol','/attributes/Footprint']);
  assert.equal(result.source_identity.identity_kind,'source-document-content');
  assert.equal(result.source_identity.identity_scope,'single-source-document');
  assert.equal(result.source_identity.source_path,'library/device.jsonl');
  assert.equal(result.source_identity.source_sha256,digest);
  assert.equal(result.source_identity.document_id,'dev-1');
  assert.equal(result.source_identity.document_type,'DEVICE');
  assert.equal(result.inputs[0].source_snapshot.identity_kind,'source-document-content');
  assert.equal(result.inputs[0].source_snapshot.identity_scope,'single-source-document');
  assert.equal(result.inputs[0].source_snapshot.snapshot_id,`source-document-content-sha256:${digest}`);
  assert.equal(result.inputs[0].source_snapshot.root_sha256,digest);
  assert.equal(result.inputs[0].source_locator.source_sha256,digest);
  assert.equal(result.inputs[0].source_locator.line,7);
  for(const observation of result.observations) {
    assert.equal(observation.resolution.state,'unknown');
    assert.equal(observation.resolution.target,null);
    assert.equal(observation.coverage.absent_authorized,false);
    assert.equal(observation.verification.engineering_verified,false);
  }
});

test('source document identity cannot be presented as an EPRJ3 project snapshot',()=>{
  const result=adaptSourceLibraryDependencies(binding(),['dev-1']);
  const observed=result.inputs[0].source_snapshot;
  const eprj3ProjectSnapshot={identity_kind:'eprj3-project-snapshot',identity_scope:'complete-project',
    project_id:'project-1',snapshot_id:'snapshot-1',revision:'revision-1',root_sha256:'b'.repeat(64)};
  assert.equal(observed.identity_kind,'source-document-content');
  assert.equal(observed.identity_scope,'single-source-document');
  assert.notDeepEqual(observed,eprj3ProjectSnapshot);
  assert.ok(observed.snapshot_id.startsWith('source-document-content-sha256:'));
  assert.equal(Object.hasOwn(observed,'project_id'),false);
});
test('preserves null and empty references as distinct unresolved observations',()=>{
  const nullResult=adaptSourceLibraryDependencies(binding({Symbol:null,Footprint:''}),['dev-1']);
  assert.equal(nullResult.observations[0].observation_state,'invalid-reference');
  assert.equal(nullResult.observations[0].resolution.state,'unknown');
  assert.equal(nullResult.observations[1].observation_state,'empty-reference');
  assert.equal(nullResult.observations[1].resolution.state,'unknown');
});

test('keeps missing dependency keys in source issues without inventing reference rows',()=>{
  const result=adaptSourceLibraryDependencies(binding({}),['dev-1']);
  assert.equal(result.inputs.length,0);
  assert.equal(result.source_observation.issues.length,2);
  assert.equal(result.observations.length,0);
});

test('rejects missing or malformed source digest rather than fabricating source identity',()=>{
  const source=binding();
  source.observation.source.sha256='not-a-digest';
  assert.throws(()=>adaptSourceLibraryDependencies(source,['dev-1']),/SHA-256/);
});

test('preserves source target defects without converting them into absence',()=>{
  const source=binding();
  source.observation.documents=source.observation.documents.filter(d=>d.uuid!=='sym-1');
  const result=adaptSourceLibraryDependencies(source,['dev-1']);
  const symbol=result.observations.find(x=>x.dependency_kind==='SYMBOL');
  assert.equal(result.source_observation.edges.find(x=>x.key==='Symbol')?.state,'missing-document');
  assert.equal(symbol?.resolution.state,'unknown');
  assert.equal(symbol?.coverage.absent_authorized,false);
});
