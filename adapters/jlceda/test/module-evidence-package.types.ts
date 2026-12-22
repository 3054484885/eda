import { compileModuleEvidencePackage, type ModuleEvidencePackageInput } from '../src/module-evidence-package.js';

declare const candidate: unknown;
declare const netlist: unknown;
declare const ports: unknown;

const accepted: ModuleEvidencePackageInput = {
  identity_kind: 'jlceda-source-project-observation',
  identity_scope: 'complete-project',
  source_snapshot: {
    snapshot_id: 'snapshot-1',
    project_id: 'project-1',
    root_sha256: 'a'.repeat(64),
    revision: 'rev-1',
    identity_kind: 'jlceda-source-project-observation',
    identity_scope: 'complete-project',
  },
  candidate,
  netlist,
  ports,
};
compileModuleEvidencePackage(accepted);

const missingSnapshotIdentity: ModuleEvidencePackageInput = {
  identity_kind: 'jlceda-source-project-observation',
  identity_scope: 'complete-project',
  // @ts-expect-error project_id and complete-project identity evidence are required on snapshot identity
  source_snapshot: { snapshot_id: 'snapshot-1', root_sha256: 'a'.repeat(64), revision: 'rev-1' },
  candidate, netlist, ports,
};
void missingSnapshotIdentity;

// @ts-expect-error supported project observation kind is required on the package input
const missingInputKind: ModuleEvidencePackageInput = {
  identity_scope: 'complete-project',
  source_snapshot: {
    snapshot_id: 'snapshot-1', project_id: 'project-1', root_sha256: 'a'.repeat(64), revision: 'rev-1',
    identity_kind: 'jlceda-source-project-observation', identity_scope: 'complete-project',
  },
  candidate, netlist, ports,
};
void missingInputKind;
