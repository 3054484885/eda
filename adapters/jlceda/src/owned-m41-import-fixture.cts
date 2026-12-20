/** Fixed identities for supervised OpenBattery imports; no caller-supplied digest can expand this list. */
import crypto = require('node:crypto');
import {checkOwnedEpro2} from './owned-project-import.cjs';

export function getOwnedM41ImportFixture(name: unknown) {
  switch (name) {
    case 'OpenBattery-M41-Lineage-Typed':
      return {name, bytes: 531586, sha256: 'd3dc836fdb585a963efe07d1c1a6900b576c991f1b80ee1d70c4eb7685c7771e'} as const;
    case 'OpenBattery-M41-Archive-Reopen':
      return {name, bytes: 238916, sha256: '51b6a2fc4533d9d604df56c1581156d91c8409fb376893eb79b4f5b26f202631'} as const;
    default: throw Error('Unexpected native import project name');
  }
}

export function assertOwnedM41ImportArchive(fixture: ReturnType<typeof getOwnedM41ImportFixture>, bytes: Buffer) {
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  if (bytes.length !== fixture.bytes || sha256 !== fixture.sha256) throw Error('Unexpected native import archive');
  checkOwnedEpro2(bytes);
  return sha256;
}
