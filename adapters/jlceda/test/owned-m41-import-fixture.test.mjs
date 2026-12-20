import assert from 'node:assert/strict';
import {test} from 'node:test';
import {assertOwnedM41ImportArchive, getOwnedM41ImportFixture} from '../build/owned-m41-import-fixture.cjs';

test('visible import binds a distinct archive identity to each exact fixture name', () => {
  const historical = getOwnedM41ImportFixture('OpenBattery-M41-Lineage-Typed');
  const reopened = getOwnedM41ImportFixture('OpenBattery-M41-Archive-Reopen');
  assert.notEqual(historical.sha256, reopened.sha256);
  assert.notEqual(historical.bytes, reopened.bytes);
  for (const badName of [undefined, '', ' OpenBattery-M41-Archive-Reopen', 'openbattery-m41-archive-reopen', '../OpenBattery-M41-Archive-Reopen', 'constructor'])
    assert.throws(() => getOwnedM41ImportFixture(badName), /Unexpected native import project name/);
});

test('visible import rejects unpinned bytes, including same-size replacements', () => {
  for (const name of ['OpenBattery-M41-Lineage-Typed', 'OpenBattery-M41-Archive-Reopen']) {
    const fixture = getOwnedM41ImportFixture(name);
    for (const size of [fixture.bytes - 1, fixture.bytes])
      assert.throws(() => assertOwnedM41ImportArchive(fixture, Buffer.alloc(size)), /Unexpected native import archive/);
  }
});
