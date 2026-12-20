import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const entry = fileURLToPath(new URL('../build/owned-visible-pair-stdin.js', import.meta.url));
function reject(input, stage) {
  const child = spawnSync(process.execPath, [entry], {input, encoding:'utf8', timeout:10000});
  assert.equal(child.error, undefined);
  assert.equal(child.status, 2);
  assert.equal(child.stderr, '');
  const result = JSON.parse(child.stdout);
  assert.equal(result.state, 'blocked');
  if (stage) assert.equal(result.stage, stage);
  for (const flag of ['source_revision_verified','engineering_verified','migration_authorized']) assert.equal(result[flag], false);
  return result;
}
test('private child rejects empty, malformed and invalid UTF-8 input', () => {
  for (const input of ['', '{', Buffer.from([0xff])]) reject(input, 'transport');
});
test('private child refuses input over its byte budget', () => {
  const result = reject(' '.repeat(16 * 1024 * 1024 + 1), 'transport');
  assert.match(result.reason, /protocol limits/);
});
test('a success-shaped supervisor summary cannot create a live pair', () => {
  reject(JSON.stringify({schema_version:1, state:'observed-lineage-consistent',source_revision_verified:true}));
});
