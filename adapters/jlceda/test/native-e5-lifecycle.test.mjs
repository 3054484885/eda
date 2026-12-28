import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import {EventEmitter} from 'node:events';
import {syncBuiltinESMExports} from 'node:module';
import {PassThrough} from 'node:stream';
import {verifyNativeE5Lifecycle} from '../build/native-e5-lifecycle.js';

const receipt={schema_version:2,kind:'m41-e5-candidate-lifecycle-receipt',state:'candidate',
  engineering_verified:false,producer_authenticated:false,revision_authority:'unknown',
  process_exit_authority:'unverified',blockers:[],snapshot_id:'snapshot-1'};
const frame=(phase,body=receipt)=>phase+' '+JSON.stringify(body)+'\n';
const turn=()=>new Promise(setImmediate);

function start(t,observe=async()=>null){
  const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),
    stderr:new PassThrough(),killed:false,exitCode:null,signalCode:null});
  const requests=[];
  child.stdin.on('data',chunk=>requests.push(chunk.toString()));
  function close(code=0,signal=null){
    child.exitCode=code;
    child.signalCode=signal;
    child.stdout.end();
    child.stderr.end();
    child.emit('exit',code,signal);
    setImmediate(()=>child.emit('close',code,signal));
  }
  child.kill=()=>{
    if(child.killed||child.exitCode!==null)return false;
    child.killed=true;
    close(null,'SIGTERM');
    return true;
  };
  const spawn=t.mock.method(childProcess,'spawn',()=>child);
  syncBuiltinESMExports();
  t.after(()=>{spawn.mock.restore();syncBuiltinESMExports();});
  const result=verifyNativeE5Lifecycle('D:\\synthetic-e5',observe);
  return {child,requests,spawn,close,result};
}

test('one verifier brackets the asynchronous observation and waits for close',async t=>{
  const gate=Promise.withResolvers();
  let observed=0,delivered=false;
  const {child,requests,spawn,close,result}=start(t,()=>{observed++;return gate.promise;});
  const done=result.then(value=>{delivered=true;return value;});
  await turn();
  assert.deepEqual(requests,['before\n']);
  const before=frame('before');
  child.stdout.write(before.slice(0,-1));
  await turn();
  assert.equal(observed,0);
  child.stdout.write('\n');
  await turn();
  assert.equal(observed,1);
  assert.deepEqual(requests,['before\n']);
  gate.resolve('observed');
  await turn();
  assert.deepEqual(requests,['before\n','after\n']);
  child.stdout.write(frame('after',Object.fromEntries(Object.entries(receipt).reverse())));
  await turn();
  assert.equal(delivered,false);
  close();
  await Promise.resolve();
  assert.equal(delivered,false);
  assert.deepEqual(await done,{observation:'observed',lifecycle:receipt});
  assert.equal(spawn.mock.callCount(),1);
  assert.equal(observed,1);
});

test('an observation error stops the waiting verifier without requesting a second read',async t=>{
  const {child,requests,result}=start(t,async()=>{throw Error('observation failed');});
  const failed=assert.rejects(result,/observation failed/);
  await turn();
  child.stdout.write(frame('before'));
  await failed;
  assert.equal(child.killed,true);
  assert.deepEqual(requests,['before\n']);
});

test('failed termination without a close event reports unconfirmed shutdown and releases pipes',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {child,result}=start(t);
  child.kill=()=>false;
  child.unref=t.mock.fn();
  const failed=assert.rejects(result,/shutdown unconfirmed/);
  await turn();
  child.stderr.write('failure');
  await turn();
  t.mock.timers.tick(5000);
  await failed;
  assert.equal(child.unref.mock.callCount(),1);
  assert.ok(child.stdin.destroyed&&child.stdout.destroyed&&child.stderr.destroyed);
});

for(const [reason,reply] of [
  ['unsolicited second frame',frame('before')+frame('after')],
  ['unsolicited second chunk',[frame('before'),frame('after')]],
  ['wrong phase',frame('after')],
  ['blocked candidate',frame('before',{...receipt,blockers:['missing']})],
  ['duplicate JSON member',frame('before').replace('{','{"state":"candidate",')],
  ['oversized incomplete frame','before '+' '.repeat(1024*1024)]
])test('rejects '+reason+' before observing',async t=>{
  let observed=false;
  const {child,result}=start(t,async()=>{observed=true;});
  const failed=assert.rejects(result);
  await turn();
  for(const chunk of [reply].flat())child.stdout.write(chunk);
  await turn();
  assert.equal(child.killed,true);
  await failed;
  assert.equal(observed,false);
});

for(const reason of ['changed candidate','extra frame','stderr','nonzero close','missing second frame'])
  test('two-round verifier rejects '+reason,async t=>{
    const {child,requests,close,result}=start(t);
    const failed=assert.rejects(result);
    await turn();
    child.stdout.write(frame('before'));
    await turn();
    assert.deepEqual(requests,['before\n','after\n']);
    if(reason!=='missing second frame')
      child.stdout.write(frame('after',reason==='changed candidate'?{...receipt,snapshot_id:'snapshot-2'}:receipt));
    if(reason==='extra frame')child.stdout.write(frame('after'));
    if(reason==='stderr')child.stderr.write('unexpected warning');
    if(!child.killed)close(reason==='nonzero close'?1:0);
    await failed;
  });

for(const phase of ['before','after','close'])test('bounds the wait for '+phase+' and reaps the child',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {child,requests,result}=start(t);
  const failed=assert.rejects(result);
  await turn();
  if(phase!=='before'){
    t.mock.timers.tick(1000);
    child.stdout.write(frame('before'));
    await turn();
  }
  if(phase==='close'){
    child.stdout.write(frame('after'));
    await turn();
  }
  assert.equal(requests.at(-1),phase==='before'?'before\n':'after\n');
  t.mock.timers.tick(29999);
  assert.equal(child.killed,false);
  t.mock.timers.tick(1);
  await turn();
  assert.equal(child.killed,true);
  await failed;
});
