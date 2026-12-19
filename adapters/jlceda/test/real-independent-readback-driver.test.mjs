import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createRealIndependentReadbackDriver,
  RealReadbackStartupBlockedError,
} from '../build/real-independent-readback-driver.js';

for (const phase of ['first', 'second']) {
  test(`real E5 ${phase} startup stays blocked even with a D: project and snapshot`, async () => {
    const root = `D:/gptwork/e5-not-created/${phase}`;
    const project = `${root}/project`;
    const sourceSnapshot = new Map([['Fixture.eprj3', Buffer.from('{}')]]);
    await assert.rejects(
      createRealIndependentReadbackDriver().start({
        runId: `e5-${phase}`,
        isolationRoot: root,
        projectRoot: project,
        sourceSnapshot,
        phase,
        inputRoot: project,
      }),
      error => error instanceof RealReadbackStartupBlockedError
        && error.code === 'E5_HOST_ISOLATION_UNVERIFIED'
        && error.phase === phase,
    );
  });
}
