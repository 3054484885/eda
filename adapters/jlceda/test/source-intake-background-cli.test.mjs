import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {
  SOURCE_INTAKE_SLOT, loadSlotParsers, parseBackgroundCli, prepareSourceIntake,
  publishWithoutReplacement, readBounded, submitSourceIntake,
} from '../build/source-intake-background-cli.js';

const root=fileURLToPath(new URL('../../../',import.meta.url));
const temporaryRoot=path.resolve(root,'.runtime/tmp');
const parsers=loadSlotParsers(); // The reviewed bundle is built by eext-intake.test.mjs first.
const jobId='00000000-0000-4000-8000-000000000001';
const workerId='00000000-0000-4000-8000-000000000002';
const otherWorker='00000000-0000-4000-8000-000000000003';
const now=Date.parse('2026-12-26T00:00:00.000Z');
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');

function temporary(t){
  assert.match(process.env.TEMP??'',/^D:\\/iu,'load scripts/project-env.ps1 before running tests');
  assert.match(temporaryRoot,/^D:\\/iu);
  const folder=fs.mkdtempSync(path.join(temporaryRoot,'source-intake-cli-test-'));
  t.after(()=>{
    const checked=path.resolve(folder);
    assert.equal(path.dirname(checked),temporaryRoot);
    assert.ok(path.basename(checked).startsWith('source-intake-cli-test-'));
    fs.rmSync(checked,{recursive:true,force:true});
  });
  return folder;
}

/** Real small files through the CLI's fs seam; the actual shared D: slot is never accessed. */
function fixture(t){
  const folder=temporary(t),slot=path.join(folder,'slot'),original=path.join(folder,'original');
  fs.mkdirSync(original);for(const name of ['input','receipts','import-output'])fs.mkdirSync(path.join(original,name));
  const source=Buffer.from('PK'+'.'.repeat(78));
  const request={schema_version:1,kind:'eda-source-intake-request',operation:'offline-source-intake',run_id:jobId,
    run_root:original,archive_sha256:hash(source),archive_bytes:source.length};
  const originalRequest=path.join(original,'intake-request.json');
  fs.writeFileSync(originalRequest,JSON.stringify(request)+'\n');fs.writeFileSync(path.join(original,'input/source.epro2'),source);
  const logicalRoot=path.resolve(SOURCE_INTAKE_SLOT),calls=[];
  const isWithin=(base,file)=>{const relative=path.relative(base,file);return relative===''||(!relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative));};
  const mapped=file=>{
    if(typeof file!=='string')return file;
    const absolute=path.resolve(file);
    if(isWithin(logicalRoot,absolute))return path.join(slot,path.relative(logicalRoot,absolute));
    assert.ok(isWithin(folder,absolute),'test IO must stay inside its own generated fixture: '+file);
    return file;
  };
  const io={...fs};
  for(const name of ['openSync','existsSync','mkdirSync','lstatSync','statSync','readdirSync','unlinkSync'])
    io[name]=(...args)=>{calls.push({name,args:[...args]});return fs[name](mapped(args[0]),...args.slice(1));};
  io.linkSync=(from,to)=>{calls.push({name:'linkSync',args:[from,to]});return fs.linkSync(mapped(from),mapped(to));};
  io.realpathSync=file=>{
    const result=fs.realpathSync(mapped(file));
    return isWithin(slot,result)?path.join(logicalRoot,path.relative(slot,result)):result;
  };
  const actual=relative=>path.join(slot,relative);
  const preparedPath=path.join(logicalRoot,'jobs',jobId,'prepared-job.json');
  const prepare=()=>prepareSourceIntake(originalRequest,parsers,io);
  const ready=(patch={})=>fs.writeFileSync(actual('worker-status.json'),JSON.stringify({schema_version:1,
    kind:'eda-source-intake-worker-status',extension_version:'0.2.1',state:'ready',worker_session_id:workerId,
    observed_at:new Date(now).toISOString(),...patch}));
  const submit=(session=workerId,attested=true)=>submitSourceIntake(preparedPath,session,attested,parsers,io,now);
  return {folder,slot,original,source,request,originalRequest,actual,preparedPath,prepare,ready,submit,io,calls};
}

test('CLI parses only explicit prepare and fully attested submit commands',()=>{
  assert.deepEqual(parseBackgroundCli(['prepare','--request','D:\\request.json']),{command:'prepare',request:'D:\\request.json'});
  assert.deepEqual(parseBackgroundCli(['submit','--prepared','D:\\prepared.json','--worker-session',workerId,'--confirm-single-consumer-and-no-pending-legacy']),
    {command:'submit',prepared:'D:\\prepared.json',session:workerId,attested:true});
});
for(const args of [[],['open'],['prepare'],['prepare','--request','a','--request','b'],
  ['prepare','--request','a','--confirm-single-consumer-and-no-pending-legacy'],
  ['prepare','--request','--prepared'],['prepare','--request','a','--code','anything'],
  ['submit','--prepared','a','--worker-session',workerId],
  ['submit','--prepared','a','--worker-session',workerId,'--confirm-single-consumer-and-no-pending-legacy','--confirm-single-consumer-and-no-pending-legacy']])
  test('CLI rejects incomplete, duplicated or unsupported arguments '+JSON.stringify(args),()=>assert.throws(()=>parseBackgroundCli(args)));

test('prepare creates only isolated prepared inputs; original bytes stay unchanged and no job is published',t=>{
  const f=fixture(t),before=fs.readFileSync(f.originalRequest),result=f.prepare();
  assert.equal(result.state,'prepared-not-submitted');assert.equal(result.engineering_verified,false);
  assert.equal(result.producer_authentication,false);assert.equal(result.prepared_file,f.preparedPath);
  assert.deepEqual(fs.readFileSync(f.originalRequest),before);
  assert.deepEqual(fs.readFileSync(f.actual(path.join('jobs',jobId,'input/source.epro2'))),f.source);
  assert.equal(fs.existsSync(f.actual('job.json')),false);assert.equal(fs.existsSync(f.actual('result.json')),false);
  const prepared=parsers.parseBackgroundJob(fs.readFileSync(f.actual(path.join('jobs',jobId,'prepared-job.json')),'utf8'));
  const rewritten=fs.readFileSync(f.actual(path.join('jobs',jobId,'intake-request.json')));
  assert.equal(prepared.exact_request_sha256,hash(rewritten));assert.equal(result.original_request_sha256,hash(before));
  assert.equal(parsers.parseIntakeRequest(rewritten.toString('utf8')).run_root,path.join(SOURCE_INTAKE_SLOT,'jobs',jobId));
});
test('prepare refuses a prior partial preparation instead of reusing or overwriting it',t=>{
  const f=fixture(t);f.prepare();const bytes=fs.readFileSync(f.actual(path.join('jobs',jobId,'prepared-job.json')));
  assert.throws(()=>f.prepare());assert.deepEqual(fs.readFileSync(f.actual(path.join('jobs',jobId,'prepared-job.json'))),bytes);
  assert.equal(fs.existsSync(f.actual('job.json')),false);
});
for(const occupied of ['job.json','result.json'])test('prepare refuses occupied '+occupied,t=>{
  const f=fixture(t);fs.mkdirSync(f.slot);fs.mkdirSync(f.actual('jobs'));fs.writeFileSync(f.actual(occupied),'old');
  assert.throws(()=>f.prepare(),/occupied/);assert.equal(fs.readFileSync(f.actual(occupied),'utf8'),'old');
  assert.equal(fs.existsSync(f.actual(path.join('jobs',jobId))),false);
});
test('prepare rejects changed original source before creating any slot',t=>{
  const f=fixture(t);fs.writeFileSync(path.join(f.original,'input/source.epro2'),'changed');
  assert.throws(()=>f.prepare(),/source differs/);assert.equal(fs.existsSync(f.slot),false);
});
test('prepare rejects original request outside its declared root before creating any slot',t=>{
  const f=fixture(t),other=path.join(f.folder,'other.json');fs.copyFileSync(f.originalRequest,other);
  assert.throws(()=>prepareSourceIntake(other,parsers,f.io),/outside its declared root/);assert.equal(fs.existsSync(f.slot),false);
});
test('submit requires explicit prerequisites and valid worker identity before reading or publishing',t=>{
  const f=fixture(t);f.prepare();f.ready();f.calls.length=0;
  assert.throws(()=>f.submit(workerId,false),/Explicit/);assert.throws(()=>f.submit('not-a-session',true),/Explicit/);
  assert.equal(f.calls.length,0);assert.equal(fs.existsSync(f.actual('job.json')),false);
});
test('submit without worker readiness refuses publication',t=>{
  const f=fixture(t);f.prepare();assert.throws(()=>f.submit());assert.equal(fs.existsSync(f.actual('job.json')),false);
});
for(const [label,patch] of [['different worker',{worker_session_id:otherWorker}],['stale worker',{observed_at:new Date(now-120001).toISOString()}],
  ['future worker',{observed_at:new Date(now+1).toISOString()}],['unready worker',{state:'blocked'}],
  ['wrong extension',{extension_version:'0.1.0'}],['invalid time',{observed_at:'invalid'}]])
  test('submit rejects '+label,t=>{
    const f=fixture(t);f.prepare();f.ready(patch);assert.throws(()=>f.submit(),/matching recent/);assert.equal(fs.existsSync(f.actual('job.json')),false);
  });
for(const occupied of ['job.json','result.json'])test('submit preserves existing '+occupied,t=>{
  const f=fixture(t);f.prepare();f.ready();fs.writeFileSync(f.actual(occupied),'existing evidence');
  assert.throws(()=>f.submit(),/occupied/);assert.equal(fs.readFileSync(f.actual(occupied),'utf8'),'existing evidence');
});
test('submit rejects changed prepared request bytes even if the changed JSON is still valid',t=>{
  const f=fixture(t);f.prepare();f.ready();fs.appendFileSync(f.actual(path.join('jobs',jobId,'intake-request.json')),' ');
  assert.throws(()=>f.submit(),/request bytes changed/);assert.equal(fs.existsSync(f.actual('job.json')),false);
});
test('submit rejects changed copied archive and nonempty import output',t=>{
  const f=fixture(t);f.prepare();f.ready();const archive=f.actual(path.join('jobs',jobId,'input/source.epro2'));
  fs.writeFileSync(archive,Buffer.alloc(f.source.length,66));assert.throws(()=>f.submit(),/source differs/);
  fs.writeFileSync(archive,f.source);fs.writeFileSync(f.actual(path.join('jobs',jobId,'import-output/old.eprj3')),'old');
  assert.throws(()=>f.submit(),/empty directory/);assert.equal(fs.existsSync(f.actual('job.json')),false);
});
test('submit publishes exact prepared bytes once; submission is not execution success',t=>{
  const f=fixture(t);f.prepare();f.ready();const preparedBytes=fs.readFileSync(f.actual(path.join('jobs',jobId,'prepared-job.json')));
  const result=f.submit();assert.equal(result.state,'submitted-execution-unverified');assert.equal(result.published,true);
  assert.equal(result.engineering_verified,false);assert.equal(result.exclusive_consumer_claim,'unsupported');
  assert.equal(result.job_sha256,hash(preparedBytes));assert.deepEqual(fs.readFileSync(f.actual('job.json')),preparedBytes);
  assert.equal(fs.existsSync(f.actual('result.json')),false);
  assert.equal(fs.readdirSync(f.slot).some(name=>name.startsWith('.source-intake-')),false);
  assert.throws(()=>f.submit(),/occupied/);assert.deepEqual(fs.readFileSync(f.actual('job.json')),preparedBytes);
});
test('submit rechecks copied source after readiness and refuses a late mutation',t=>{
  const f=fixture(t);f.prepare();f.ready();const baseRead=f.io.readSync;let changed=false;
  f.io.readSync=(fd,...args)=>{
    const count=baseRead(fd,...args);
    if(!changed&&count&&f.calls.at(-1)?.args?.[0]===path.join(SOURCE_INTAKE_SLOT,'worker-status.json')){
      changed=true;fs.writeFileSync(f.actual(path.join('jobs',jobId,'input/source.epro2')),Buffer.alloc(f.source.length,67));
    }
    return count;
  };
  assert.throws(()=>f.submit(),/source differs/);assert.equal(changed,true);assert.equal(fs.existsSync(f.actual('job.json')),false);
});
test('submit refuses late prepared-job byte changes before publication',t=>{
  const f=fixture(t);f.prepare();f.ready();const baseRead=f.io.readSync;let changed=false;
  f.io.readSync=(fd,...args)=>{
    const count=baseRead(fd,...args);
    if(!changed&&count&&f.calls.at(-1)?.args?.[0]===path.join(SOURCE_INTAKE_SLOT,'worker-status.json')){
      changed=true;fs.appendFileSync(f.actual(path.join('jobs',jobId,'prepared-job.json')),' ');
    }
    return count;
  };
  assert.throws(()=>f.submit(),/Prepared job changed/);assert.equal(changed,true);assert.equal(fs.existsSync(f.actual('job.json')),false);
});
test('readBounded preserves exact bytes and rejects empty, oversized and nonregular inputs',t=>{
  const folder=temporary(t),file=path.join(folder,'input.json');fs.writeFileSync(file,Buffer.from([0,1,2,255]));
  assert.deepEqual(readBounded(file,4),Buffer.from([0,1,2,255]));assert.throws(()=>readBounded(file,3));
  fs.writeFileSync(file,'');assert.throws(()=>readBounded(file,4));assert.throws(()=>readBounded(folder,4));
});
test('readBounded detects growth through a fixed maximum-plus-one allocation and closes its handle',t=>{
  const folder=temporary(t),file=path.join(folder,'growing.json');fs.writeFileSync(file,'1234');let grew=false,closed=0,allocation=0;
  const io={...fs,readSync:(fd,buffer,...args)=>{allocation=buffer.length;if(!grew){grew=true;fs.appendFileSync(file,'56');}return fs.readSync(fd,buffer,...args);},
    closeSync:fd=>{closed++;return fs.closeSync(fd);}};
  assert.throws(()=>readBounded(file,8,io),/changed/);assert.equal(allocation,9);assert.equal(closed,1);
});
test('real atomic publication cannot replace a prior artifact and always removes its own staging file',t=>{
  const folder=temporary(t),file=path.join(folder,'published.json');
  assert.deepEqual(publishWithoutReplacement(file,Buffer.from('first')),{published:true});
  assert.throws(()=>publishWithoutReplacement(file,Buffer.from('second')));
  assert.equal(fs.readFileSync(file,'utf8'),'first');assert.deepEqual(fs.readdirSync(folder),['published.json']);
});
test('failed hard-link publication cleans its staging bytes without claiming success',t=>{
  const folder=temporary(t),file=path.join(folder,'published.json');
  const io={...fs,linkSync:()=>{throw Error('injected hard-link failure');}};
  assert.throws(()=>publishWithoutReplacement(file,Buffer.from('private request'),io),/hard-link failure/);
  assert.deepEqual(fs.readdirSync(folder),[]);
});
test('publication reports a post-link staging cleanup failure while preserving the published artifact',t=>{
  const folder=temporary(t),file=path.join(folder,'published.json');
  const io={...fs,unlinkSync:()=>{throw Error('injected staging cleanup failure');}};
  const result=publishWithoutReplacement(file,Buffer.from('published bytes'),io);
  assert.equal(result.published,true);assert.match(result.staging_cleanup_error,/staging cleanup failure/);
  assert.equal(fs.readFileSync(file,'utf8'),'published bytes');
  assert.equal(fs.readdirSync(folder).filter(name=>name.startsWith('.source-intake-')).length,1);
  // Only this test's newly generated directory, including the injected residue, is removed by its finalizer.
});
