import {compileModuleEvidencePackage} from '../src/module-evidence-package.js';
import type {ModuleEvidencePackageInput, SourceSnapshotIdentity} from '../src/module-evidence-package.js';

const sourceSnapshot = {
  identity_scope: 'complete-project',
  snapshot_id: 'snapshot-example',
  root_sha256: 'a'.repeat(64),
  revision: 'immutable-revision-example',
} satisfies SourceSnapshotIdentity;

const packageInput = {
  identity_scope: 'complete-project',
  source_snapshot: sourceSnapshot,
  candidate: {source_snapshot: sourceSnapshot},
  netlist: {source_snapshot: sourceSnapshot},
  ports: {source_snapshot: sourceSnapshot},
} satisfies ModuleEvidencePackageInput;

compileModuleEvidencePackage(packageInput);

const snapshotWithoutScope = {
  snapshot_id: 'snapshot-example',
  root_sha256: 'a'.repeat(64),
  revision: 'immutable-revision-example',
};
// @ts-expect-error identity_scope must be explicitly complete-project
const invalidSnapshot: SourceSnapshotIdentity = snapshotWithoutScope;
void invalidSnapshot;

const packageWithoutScope = {
  source_snapshot: sourceSnapshot,
  candidate: {},
  netlist: {},
  ports: {},
};
// @ts-expect-error package input must explicitly declare complete-project scope
const invalidPackage: ModuleEvidencePackageInput = packageWithoutScope;
void invalidPackage;