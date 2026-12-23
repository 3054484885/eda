import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import path from 'node:path';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
const {sealCompleteE5Snapshot,verifyE5Snapshot,copyVerifiedE5Snapshot}=createRequire(import.meta.url)('../build/e5-project-snapshot.js');

async function fixture(t){
 const parent=await mkdtemp(path.join(process.env.TEMP??tmpdir(),'e5-snapshot-test-'));
 t.after(()=>rm(parent,{recursive:true,force:true}));
 const source=path.join(parent,'source');await mkdir(source);
 await writeFile(path.join(source,'design.eprj3'),'manifest-bytes');
 await mkdir(path.join(source,'sch'));await writeFile(path.join(source,'sch','main.ecfg'),'schematic-bytes');
 await writeFile(path.join(source,'unknown.bin'),Buffer.from([1,2,3,4]));
 return {parent,source};
}

test('E5-T2 seals complete EPRJ3 sibling bytes and reader copy byte-matches',async t=>{
 const f=await fixture(t),saved=await sealCompleteE5Snapshot({sourceProjectRoot:f.source,outputRoot:path.join(f.parent,'saved'),sourceRunId:'writer-run'});
 assert.equal(saved.state,'byte-snapshot-sealed-candidate');assert.equal(saved.inventory.length,3);
 assert.equal((await verifyE5Snapshot(saved)).verified,true);
 const copy=await copyVerifiedE5Snapshot({seal:saved,outputRoot:path.join(f.parent,'reader-input')});
 assert.equal(copy.state,'byte-copy-verified-candidate');assert.equal(copy.copy_root_sha256,saved.root_sha256);
 assert.equal(copy.source_snapshot_id,saved.snapshot_id);assert.equal(copy.source_snapshot_verified,true);
});

test('E5-T2 rejects changed, missing, extra and forged snapshot content',async t=>{
 for(const alter of [async source=>writeFile(path.join(source,'sch','main.ecfg'),'changed'),
  async source=>rm(path.join(source,'unknown.bin')),
  async source=>writeFile(path.join(source,'extra.txt'),'extra')]){
  const f=await fixture(t),saved=await sealCompleteE5Snapshot({sourceProjectRoot:f.source,outputRoot:path.join(f.parent,'saved'),sourceRunId:'writer-run'});
  await alter(path.join(f.parent,'saved','project'));
  await assert.rejects(verifyE5Snapshot(saved));
 }
 const f=await fixture(t),saved=await sealCompleteE5Snapshot({sourceProjectRoot:f.source,outputRoot:path.join(f.parent,'saved'),sourceRunId:'writer-run'});
 const forged={...saved,root_sha256:'0'.repeat(64)};
 await assert.rejects(verifyE5Snapshot(forged));
});

test('E5-T2 rejects traversal, rooted, duplicate and unsorted inventory paths before file access',async t=>{
 const f=await fixture(t),saved=await sealCompleteE5Snapshot({sourceProjectRoot:f.source,outputRoot:path.join(f.parent,'saved'),sourceRunId:'writer-run'});
 for(const pathValue of ['../outside.bin','/outside.bin','C:/outside.bin','sch/../../outside.bin','sch\\..\\outside.bin']){
  const inventory=saved.inventory.map(row=>({...row}));inventory[0].path=pathValue;
  const forged={...saved,inventory,inventory_sha256:'0'.repeat(64),root_sha256:'0'.repeat(64)};
  await assert.rejects(verifyE5Snapshot(forged));
  await assert.rejects(copyVerifiedE5Snapshot({seal:forged,outputRoot:path.join(f.parent,'reader-'+Buffer.from(pathValue).toString('hex'))}));
 }
 const duplicate={...saved,inventory:[...saved.inventory,{...saved.inventory[0]}]};
 await assert.rejects(verifyE5Snapshot(duplicate));
 const unsorted={...saved,inventory:[...saved.inventory].reverse()};
 await assert.rejects(verifyE5Snapshot(unsorted));
});

test('E5-T2 rejects non-D, source-nested, reused and manifest-ambiguous locations',async t=>{
 const f=await fixture(t);
 await assert.rejects(sealCompleteE5Snapshot({sourceProjectRoot:f.source,outputRoot:path.join(f.source,'nested'),sourceRunId:'writer-run'}));
 const first=await sealCompleteE5Snapshot({sourceProjectRoot:f.source,outputRoot:path.join(f.parent,'saved'),sourceRunId:'writer-run'});
 await assert.rejects(sealCompleteE5Snapshot({sourceProjectRoot:f.source,outputRoot:path.join(f.parent,'saved'),sourceRunId:'writer-run'}));
 await assert.rejects(copyVerifiedE5Snapshot({seal:first,outputRoot:path.join(f.parent,'saved','project','reader-input')}));
 const ambiguous=path.join(f.parent,'ambiguous');await mkdir(ambiguous);
 await writeFile(path.join(ambiguous,'a.eprj3'),'a');await writeFile(path.join(ambiguous,'b.eprj3'),'b');
 await assert.rejects(sealCompleteE5Snapshot({sourceProjectRoot:ambiguous,outputRoot:path.join(f.parent,'saved','ambiguous-saved'),sourceRunId:'writer-run'}));
});
