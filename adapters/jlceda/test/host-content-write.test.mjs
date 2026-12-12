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
