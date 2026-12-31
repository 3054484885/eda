import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {adaptSourceLibraryDependencies} from '../build/source-library-dependency-adapter.js';
import {compileLibraryDependencyObservation} from '../build/library-dependency-observation.js';
import {compileModelAssetBinding} from '../build/model-asset-binding.js';

const sha='ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
const namespace={namespace_id:'models',snapshot_id:'snapshot-1',revision:'revision-1'};
function fixture(reference='uuid:model|opaque:part') {
  const claim=compileLibraryDependencyObservation({
    source_snapshot:{namespace_id:'source',snapshot_id:'s1',revision:'r1',root_sha256:'a'.repeat(64)},
    owner:{id:'dev1',kind:'DEVICE'},dependency_kind:'MODEL3D',relation:'3D Model',raw_reference:reference,
    source_locator:{source_path:'synthetic/device.jsonl',source_sha256:'a'.repeat(64),
      document_id:'dev1',document_type:'DEVICE',field_path:'/attributes/3D Model',line:7},
    coverage:{supported_dependency_kinds:['SYMBOL','FOOTPRINT']},
  });
  return {observations:[claim],target_namespace:namespace,
    mappings:[{source_reference:reference,target_namespace:namespace,asset_id:'asset-1',
      relative_locator:'models/part.step',expected_bytes:3,expected_sha256:sha}],
    frozen_assets:[{target_namespace:namespace,relative_locator:'models/part.step',bytes:Buffer.from('abc')}]};
}

test('binds exact model declaration to caller bytes without upgrading resolution or authority',()=>{
  const input=fixture();
  const result=compileModelAssetBinding(input);
  assert.equal(result.schema_version,1);
  assert.equal(result.kind,'jlceda-model-asset-binding');
  assert.equal(result.entries[0].state,'candidate');
  assert.equal(result.entries[0].reference_match,'matched');
  assert.deepEqual(result.entries[0].claim,input.observations[0]);
  assert.deepEqual(result.entries[0].asset_indexes,[0]);
  assert.deepEqual(result.assets[0].mapping,input.mappings[0]);
  assert.equal(result.assets[0].actual_bytes,3);
  assert.equal(result.assets[0].actual_sha256,sha);
  assert.equal(result.assets[0].bytes_verified,true);
  assert.equal(result.model3d_resolution,'unsupported');
  assert.equal(result.revision_authority,'unknown');
  assert.equal(result.engineering_verified,false);
  assert.equal(input.observations[0].resolution.state,'unsupported');
  assert.deepEqual(JSON.parse(JSON.stringify(result)),result);
});

test('retains actual digests of every duplicate frozen asset without choosing a winner',()=>{
  const input=fixture();
  input.frozen_assets.push({...input.frozen_assets[0],bytes:Buffer.from('')});
  const result=compileModelAssetBinding(input);
  assert.equal(result.entries[0].state,'ambiguous');
  assert.equal(result.assets[0].bytes_verified,false);
  assert.equal(result.assets[0].actual_bytes,null);
  assert.deepEqual(result.frozen_assets.map(asset=>[asset.actual_bytes,asset.actual_sha256]),[
    [3,sha],[0,'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
  ]);
  assert.deepEqual(result.assets[0].frozen_asset_indexes,[0,1]);
});

test('cannot promote a claim without source provenance even when bytes match',()=>{
  const input=fixture();
  input.observations[0].source_locator={};
  const result=compileModelAssetBinding(input);
  assert.equal(result.entries[0].state,'unknown');
  assert.ok(result.entries[0].blockers.includes('source-provenance-incomplete'));
  assert.equal(result.assets[0].bytes_verified,true);
});

test('composite references are opaque exact strings and never split or normalized',()=>{
  for (const reference of ['uuid:model','opaque:part','UUID:model|opaque:part',' uuid:model|opaque:part','uuid:model|opaque:part ']) {
    const input=fixture();
    input.mappings[0].source_reference=reference;
    const result=compileModelAssetBinding(input);
    assert.equal(result.entries[0].state,'unknown',reference);
    assert.equal(result.entries[0].reference_match,'unmatched');
    assert.deepEqual(result.entries[0].asset_indexes,[]);
    assert.equal(result.assets[0].bytes_verified,true);
    assert.equal(result.entries[0].claim.raw_reference,'uuid:model|opaque:part');
  }
});

test('null, empty and malformed source references remain unknown and retain exact claims',()=>{
  for (const reference of [null,'',' ',42,['uuid:model'],{id:'model'}]) {
    const input=fixture(reference);
    const result=compileModelAssetBinding(input);
    assert.equal(result.entries[0].state,'unknown');
    assert.equal(result.entries[0].reference_match,'unknown');
    assert.deepEqual(result.entries[0].claim.raw_reference,reference);
  }
});

test('missing mappings or frozen bytes do not establish asset absence',()=>{
  const input=fixture();
  input.mappings=[];
  assert.equal(compileModelAssetBinding(input).entries[0].state,'unknown');
  const missing=fixture();
  missing.frozen_assets=[];
  const result=compileModelAssetBinding(missing);
  assert.equal(result.entries[0].reference_match,'matched');
  assert.equal(result.entries[0].state,'unknown');
  assert.equal(result.assets[0].actual_bytes,null);
  assert.equal(result.assets[0].actual_sha256,null);
  assert.equal(result.assets[0].bytes_verified,false);
  assert.ok(result.entries[0].blockers.includes('frozen-bytes-missing'));
});

test('byte size and digest conflicts preserve independently computed actual values',()=>{
  for (const patch of [{expected_bytes:4},{expected_sha256:'0'.repeat(64)}]) {
    const input=fixture();
    Object.assign(input.mappings[0],patch);
    const result=compileModelAssetBinding(input);
    assert.equal(result.entries[0].state,'conflict');
    assert.equal(result.assets[0].bytes_verified,false);
    assert.equal(result.assets[0].actual_bytes,3);
    assert.equal(result.assets[0].actual_sha256,sha);
    assert.deepEqual(result.assets[0].mapping,input.mappings[0]);
  }
});

test('namespace, snapshot and revision conflicts are independent of byte verification',()=>{
  for (const key of ['namespace_id','snapshot_id','revision']) {
    const input=fixture();
    input.target_namespace={...namespace,[key]:'different'};
    const result=compileModelAssetBinding(input);
    assert.equal(result.entries[0].state,'conflict',key);
    assert.equal(result.entries[0].reference_match,'matched');
    assert.equal(result.assets[0].bytes_verified,true);
    assert.ok(result.entries[0].blockers.includes('target-identity-conflict'));
    const stale=fixture();
    stale.frozen_assets[0].target_namespace={...namespace,[key]:'different'};
    const staleResult=compileModelAssetBinding(stale);
    assert.equal(staleResult.entries[0].state,'unknown');
    assert.equal(staleResult.assets[0].bytes_verified,false);
    assert.deepEqual(staleResult.assets[0].frozen_asset_indexes,[]);
    assert.equal(staleResult.frozen_assets.length,1);
  }
});

test('incomplete declarations remain unknown instead of inheriting target identity or expectations',()=>{
  for (const key of ['namespace_id','snapshot_id','revision']) {
    const input=fixture();
    input.mappings[0].target_namespace={...namespace,[key]:null};
    const result=compileModelAssetBinding(input);
    assert.equal(result.entries[0].state,'unknown');
    assert.ok(result.entries[0].blockers.includes('target-identity-incomplete'));
  }
  for (const patch of [{asset_id:''},{expected_bytes:null},{expected_bytes:-1},{expected_bytes:3.1},
    {expected_bytes:Number.MAX_SAFE_INTEGER+1},{expected_sha256:null},{expected_sha256:'no-digest'}]) {
    const input=fixture();
    Object.assign(input.mappings[0],patch);
    assert.equal(compileModelAssetBinding(input).entries[0].state,'unknown');
  }
});

test('unsafe locators are retained as data without normalization or byte association',()=>{
  for (const locator of ['/abs.step','C:/model.step','//server/model.step','../model.step','a/../model.step',
    'a/./model.step','a//model.step','a\\model.step','a/%2e%2e/model.step','a/model.step?x','a/model.step#x','a/\0.step','']) {
    const input=fixture();
    input.mappings[0].relative_locator=locator;
    input.frozen_assets[0].relative_locator=locator;
    const result=compileModelAssetBinding(input);
    assert.equal(result.entries[0].state,'unknown',JSON.stringify(locator));
    assert.equal(result.assets[0].mapping.relative_locator,locator);
    assert.equal(result.assets[0].bytes_verified,false);
    assert.ok(result.assets[0].blockers.includes('asset-locator-unsupported'));
    assert.equal(result.frozen_assets[0].actual_sha256,sha);
  }
});

test('duplicate mappings remain ambiguous even with identical bytes and repeated asset IDs',()=>{
  const input=fixture();
  input.mappings.push(structuredClone(input.mappings[0]));
  const result=compileModelAssetBinding(input);
  assert.equal(result.entries[0].state,'ambiguous');
  assert.deepEqual(result.entries[0].asset_indexes,[0,1]);
  assert.ok(result.entries[0].blockers.includes('source-reference-ambiguous'));
  assert.ok(result.assets.every(asset=>asset.bytes_verified));
});

test('empty bytes are verified as zero bytes only when explicitly provided',()=>{
  const input=fixture();
  input.mappings[0].expected_bytes=0;
  input.mappings[0].expected_sha256='e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
  input.frozen_assets[0].bytes=new Uint8Array();
  const result=compileModelAssetBinding(input);
  assert.equal(result.entries[0].state,'candidate');
  assert.equal(result.assets[0].bytes_verified,true);
  assert.equal(result.assets[0].actual_bytes,0);
});

test('unsupported dependency kind cannot be upgraded by matching model bytes',()=>{
  const input=fixture();
  input.observations[0].dependency_kind='FOOTPRINT';
  const result=compileModelAssetBinding(input);
  assert.equal(result.entries[0].state,'unsupported');
  assert.equal(result.entries[0].reference_match,'matched');
  assert.equal(result.assets[0].bytes_verified,true);
});

test('sidecar is deterministic, detached and ignores caller verification claims',()=>{
  const input=fixture();
  input.observations.push(structuredClone(input.observations[0]));
  input.observations[0].verification.caller_claim={engineering_verified:true,revision_authority:'verified'};
  const before=structuredClone(input);
  const result=compileModelAssetBinding(input);
  assert.deepEqual(structuredClone(input),before);
  assert.equal(result.entries.length,2);
  assert.equal(JSON.stringify(result),JSON.stringify(compileModelAssetBinding(input)));
  assert.equal(result.engineering_verified,false);
  assert.equal(result.revision_authority,'unknown');
  assert.equal(Object.hasOwn(result,'migration_authorized'),false);
  input.frozen_assets[0].bytes.fill(0);
  input.observations[0].source_locator.line=99;
  input.mappings[0].relative_locator='other.step';
  assert.equal(result.assets[0].actual_sha256,sha);
  assert.equal(result.entries[0].claim.source_locator.line,7);
  assert.equal(result.assets[0].mapping.relative_locator,'models/part.step');
});

test('invalid envelopes and non-JSON declarations fail explicitly',()=>{
  for (const input of [null,{}, {...fixture(),frozen_assets:[{target_namespace:namespace,relative_locator:'m.step',bytes:'abc'}]},
    {...fixture(),observations:[{}]}]) assert.throws(()=>compileModelAssetBinding(input),/requires/);
  const input=fixture();
  input.mappings[0].expected_bytes=Infinity;
  assert.throws(()=>compileModelAssetBinding(input),/JSON-serializable/);
});

test('empty batches produce a versioned conservative sidecar',()=>{
  const result=compileModelAssetBinding({observations:[],target_namespace:namespace,mappings:[],frozen_assets:[]});
  assert.deepEqual(result.entries,[]);
  assert.deepEqual(result.assets,[]);
  assert.deepEqual(result.frozen_assets,[]);
  assert.equal(result.model3d_resolution,'unsupported');
  assert.equal(result.revision_authority,'unknown');
  assert.equal(result.engineering_verified,false);
});

test('rejects excessive counts and byte sizes before hashing or cloning payloads',()=>{
  for (const key of ['observations','mappings','frozen_assets']) {
    const input=fixture();
    input[key]=Array(8193).fill(input[key][0]);
    assert.throws(()=>compileModelAssetBinding(input),/count limit/);
  }
  const large=fixture();
  large.frozen_assets[0].bytes=new Uint8Array(16*1024*1024+1);
  assert.throws(()=>compileModelAssetBinding(large),/asset byte limit/);
  const total=fixture();
  const bytes=new Uint8Array(16*1024*1024);
  total.frozen_assets=Array(5).fill({...total.frozen_assets[0],bytes});
  assert.throws(()=>compileModelAssetBinding(total),/total byte limit/);
});

test('accepts exact count and cumulative byte limits without truncating evidence',()=>{
  for (const key of ['observations','mappings','frozen_assets']) {
    const input=fixture();
    input[key]=Array(8192).fill(input[key][0]);
    const result=compileModelAssetBinding(input);
    const outputKey=key==='observations'?'entries':key==='mappings'?'assets':'frozen_assets';
    assert.equal(result[outputKey].length,8192);
  }
  const input=fixture();
  input.frozen_assets=Array(4).fill({...input.frozen_assets[0],bytes:new Uint8Array(16*1024*1024)});
  const result=compileModelAssetBinding(input);
  assert.equal(result.frozen_assets.length,4);
  assert.ok(result.frozen_assets.every(asset=>asset.actual_bytes===16*1024*1024));
  assert.equal(result.entries[0].state,'ambiguous');
});

test('unknown model formats and tampered bytes never imply geometry validation',()=>{
  const input=fixture();
  input.mappings[0].relative_locator='models/opaque.unrecognized';
  input.frozen_assets[0].relative_locator='models/opaque.unrecognized';
  const exact=compileModelAssetBinding(input);
  assert.equal(exact.assets[0].bytes_verified,true);
  assert.equal(exact.model3d_resolution,'unsupported');
  input.frozen_assets[0].bytes[0]=0;
  const tampered=compileModelAssetBinding(input);
  assert.equal(tampered.entries[0].state,'conflict');
  assert.equal(tampered.assets[0].bytes_verified,false);
  assert.equal(tampered.assets[0].actual_bytes,3);
  assert.notEqual(tampered.assets[0].actual_sha256,sha);
});

test('missing expected values are unknown and uppercase SHA-256 is a byte declaration',()=>{
  for (const key of ['expected_bytes','expected_sha256']) {
    const input=fixture();
    delete input.mappings[0][key];
    const result=compileModelAssetBinding(input);
    assert.equal(result.entries[0].state,'unknown');
    assert.equal(result.assets[0].bytes_verified,false);
    assert.equal(Object.hasOwn(result.assets[0].mapping,key),false);
  }
  const input=fixture();
  input.mappings[0].expected_sha256=sha.toUpperCase();
  const result=compileModelAssetBinding(input);
  assert.equal(result.assets[0].bytes_verified,true);
  assert.equal(result.assets[0].mapping.expected_sha256,sha.toUpperCase());
});

test('default source adapter serialization remains byte-for-byte equal to pre-sidecar baseline',()=>{
  const meta={line:7,type:'META',id:'meta-1',ticket:1,shell:{},deleted:false,
    data:{attributes:{'3D Model':'uuid:model|opaque:part'}}};
  const device={doc_type:'DEVICE',uuid:'dev-1',header:{},shell:{},start_line:1,atoms:[meta]};
  const binding={path:'synthetic/device.jsonl',uuid:'dev-1',doc_type:'DEVICE',board:'board-1',parent:null,
    observation:{source:{sha256:'a'.repeat(64),bytes:100},documents:[device]}};
  // Recorded from the unchanged adapter before this new module was integrated.
  const baseline='ace4b94ce423c71250d90d7d62d5b2f8ba771e910f05f41b138243a55e2908db';
  const before=JSON.stringify(adaptSourceLibraryDependencies(binding,['dev-1']));
  assert.equal(createHash('sha256').update(before).digest('hex'),baseline);
  const adaptation=adaptSourceLibraryDependencies(binding,['dev-1']);
  compileModelAssetBinding({...fixture(),observations:adaptation.observations});
  assert.equal(JSON.stringify(adaptSourceLibraryDependencies(binding,['dev-1'])),before);
});
