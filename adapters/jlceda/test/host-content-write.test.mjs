import test from 'node:test';
import assert from 'node:assert/strict';
import { assessHostContentWrite, assertHostWritePreflight } from '../build/host-content-write.js';

const connected = {connector:'connected', windows:1, project_identity:'matched', target_identity:'matched'};

test('unconnected daemon is unsupported and cannot be upgraded by empty observations', () => {
  const result = assessHostContentWrite('plan-1', {preflight:{connector:'missing', windows:0, project_identity:'unknown', target_identity:'unknown'}});
  assert.equal(result.state, 'unsupported');
  assert.deepEqual(result.phases, {write:'not-run', memory:'not-run', save:'not-run', reopen:'not-run', readback:'not-run'});
  assert.ok(result.unknowns.includes('connector-window-not-connected'));
});

test('write attempt without persistence remains write-attempted', () => {
  const result = assessHostContentWrite('plan-2', {preflight:connected, write:'attempted'});
  assert.equal(result.state, 'write-attempted');
  assert.ok(result.unknowns.includes('persistence-not-run'));
});

test('only the complete observed chain reaches readback-matched', () => {
  const result = assessHostContentWrite('plan-3', {preflight:connected, write:'attempted', memory:'matched', save:'matched', reopen:'matched', readback:'matched'});
  assert.equal(result.state, 'readback-matched');
  assert.deepEqual(result.unknowns, []);
});

test('different or unknown phase forces incomplete', () => {
  const result = assessHostContentWrite('plan-4', {preflight:connected, write:'attempted', memory:'matched', save:'different'});
  assert.equal(result.state, 'incomplete');
});

test('preflight rejects missing connector before any host write', () => {
  assert.throws(() => assertHostWritePreflight({connector:'missing', windows:0, project_identity:'unknown', target_identity:'unknown'}), /not connected/);
});

test('failed write cannot be upgraded by later matched observations', () => {
  const result = assessHostContentWrite('failed-write', {preflight:connected, write:'failed', memory:'matched', save:'matched', reopen:'matched', readback:'matched'});
  assert.equal(result.state, 'incomplete');
  assert.ok(result.unknowns.includes('host-write-failed'));
});

test('later observations cannot skip any prerequisite, including the write attempt', () => {
  const complete = {write:'attempted', memory:'matched', save:'matched', reopen:'matched', readback:'matched'};
  for (const missing of Object.keys(complete).slice(0, -1)) {
    const observations = {...complete, preflight:connected};
    delete observations[missing];
    const result = assessHostContentWrite(`missing-${missing}`, observations);
    assert.equal(result.state, 'incomplete', missing);
    assert.ok(result.unknowns.some(reason => reason.endsWith('-without-complete-prerequisites')));
  }
});

test('each valid partial prefix reports only its observed progress', () => {
  const observations = {preflight:connected, write:'attempted'};
  for (const [name, state] of [['memory','memory-changed'], ['save','save-confirmed'], ['reopen','reopen-confirmed'], ['readback','readback-matched']]) {
    observations[name] = 'matched';
    assert.equal(assessHostContentWrite('prefix', observations).state, state);
  }
});

test('all phase combinations require a complete ordered chain for final matching', () => {
  const values = ['not-run', 'matched', 'different', 'unknown'];
  for (const write of [undefined, 'attempted', 'failed']) {
    for (const memory of values) for (const save of values) for (const reopen of values) for (const readback of values) {
      const result = assessHostContentWrite('exhaustive', {preflight:connected, write, memory, save, reopen, readback});
      const complete = write === 'attempted' && [memory,save,reopen,readback].every(value => value === 'matched');
      assert.equal(result.state === 'readback-matched', complete, JSON.stringify(result.phases));
      if (write === 'failed' || [memory,save,reopen,readback].some(value => ['different','unknown'].includes(value))) {
        assert.equal(result.state, 'incomplete');
      }
    }
  }
});

test('runtime JSON rejects invalid windows, enums, phases and plan identifiers', () => {
  for (const windows of [NaN, Infinity, -1, 1.5, '1', null]) {
    const preflight = {...connected, windows};
    assert.throws(() => assertHostWritePreflight(preflight), /window count/);
    assert.throws(() => assessHostContentWrite('invalid', {preflight}), /window count/);
  }
  for (const key of ['connector', 'project_identity', 'target_identity']) {
    assert.throws(() => assessHostContentWrite('invalid', {preflight:{...connected, [key]:'bogus'}}), /Invalid/);
  }
  const extra = {...connected, extra:'unexpected'};
  assert.throws(() => assertHostWritePreflight(extra), /Unexpected preflight/);
  assert.throws(() => assessHostContentWrite('extra', {preflight:extra}), /Unexpected preflight/);
  for (const key of ['write', 'memory', 'save', 'reopen', 'readback']) {
    for (const value of [null, true, 'bogus', 1]) {
      assert.throws(() => assessHostContentWrite('invalid', {preflight:connected, [key]:value}), /observation/);
    }
  }
  assert.throws(() => assessHostContentWrite('invalid', {preflight:connected, write:'matched'}), /write observation/);
  for (const plan of ['', '  ', null, 42]) {
    assert.throws(() => assessHostContentWrite(plan, {preflight:connected}), /plan_id/);
  }
});

test('returned preflight does not alias mutable input', () => {
  const preflight = {...connected};
  const result = assessHostContentWrite('immutable-result', {preflight, write:'attempted'});
  preflight.connector = 'missing';
  assert.equal(result.preflight.connector, 'connected');
});
