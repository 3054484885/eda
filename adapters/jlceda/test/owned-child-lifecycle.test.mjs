import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {runOwnedChild} from '../build/owned-child-lifecycle.js';

function fake(pid=123) {const child=new EventEmitter();child.pid=pid;return child;}
test('launch record failure still terminates once and confirms close',async()=>{
 const child=fake(),report={};let stops=0;
 await assert.rejects(runOwnedChild(()=>child,()=>{throw Error('disk full');},()=>{
  stops++;setImmediate(()=>child.emit('close',1,null));return {status:0};
 },report,100,30),/disk full/);
 assert.equal(stops,1);assert.equal(report.process_exit_confirmed,true);
 assert.equal(report.mutation_state,'unknown');assert.equal(report.process_exit.code,1);
 assert.equal(child.listenerCount('error'),1); // consumed once if a late process error occurs
});
test('unconfirmed teardown remains unknown and does not replay',async()=>{
 const child=fake(),report={};let starts=0,stops=0;
 await assert.rejects(runOwnedChild(()=>{starts++;return child;},()=>{throw Error('disk full');},()=>{stops++;throw Error('kill failed');},report,100,10),/not confirmed/);
 assert.equal(starts,1);assert.equal(stops,1);assert.equal(report.process_exit_confirmed,false);
 assert.equal(report.mutation_state,'unknown');assert.match(report.teardown_error,/kill failed/);
});
test('spawn failure and successful early close install listeners before logging',async()=>{
 const failed=fake(undefined);failed.pid=undefined;const r={};
 await assert.rejects(runOwnedChild(()=>failed,()=>{queueMicrotask(()=>failed.emit('error',Error('spawn failed')));},()=>assert.fail('no process'),r,100,10),/spawn failed/);
 assert.equal(r.process_exit_confirmed,true);assert.equal(r.process_spawn_failed,true);assert.equal(r.mutation_state,'not-started');
 const child=fake(),report={};
 const result=await runOwnedChild(()=>child,()=>child.emit('close',0,null),()=>assert.fail('already closed'),report,100,10);
 assert.equal(result.code,0);assert.equal(report.process_exit_confirmed,true);
});
test('deadline termination waits for actual close and bounds missing confirmation',async()=>{
 for(const close of [true,false]) {
  const child=fake(),report={};let stops=0;
  await assert.rejects(runOwnedChild(()=>child,()=>{},()=>{stops++;if(close)setTimeout(()=>child.emit('close',1,null),5);},report,10,20),close?/exceeded deadline/:/not confirmed/);
  assert.equal(stops,1);assert.equal(report.process_exit_confirmed,close);assert.equal(report.owner_deadline_exceeded,true);
 }
});
test('exited parent with delayed close is not killed by stale PID',async()=>{
 const child=fake(),report={};child.exitCode=0;child.signalCode=null;
 await assert.rejects(runOwnedChild(()=>child,()=>{throw Error('log failure');},()=>assert.fail('dead parent PID'),report,100,10),/not confirmed/);
 assert.equal(report.teardown.status,'parent-exited-awaiting-close');
 assert.equal(report.process_exit_confirmed,false);assert.equal(report.mutation_state,'unknown');
});
