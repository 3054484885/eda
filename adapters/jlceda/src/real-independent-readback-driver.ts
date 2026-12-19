import type {IndependentReadbackDriver} from './owned-independent-readback-runner.js';

export class RealReadbackStartupBlockedError extends Error {
  readonly code = 'E5_HOST_ISOLATION_UNVERIFIED' as const;
  readonly phase: 'first' | 'second';

  constructor(phase: 'first' | 'second') {
    super('E5 real host startup blocked: D: isolation of the automatically started EDA owner process and its write paths has not been verified.');
    this.name = 'RealReadbackStartupBlockedError';
    this.phase = phase;
  }
}

/**
 * Fail closed before any CLI invocation. The project copy and the client
 * executable may both be on D: while `open` still starts an owner whose
 * user-data path points to C:. No D:-isolated launch has been verified for
 * this adapter. Synthetic lifecycle testing uses its own injected driver.
 */
export function createRealIndependentReadbackDriver(): IndependentReadbackDriver {
  return {
    async preflight({phase}) {
      throw new RealReadbackStartupBlockedError(phase);
    },
    async start({phase}) {
      throw new RealReadbackStartupBlockedError(phase);
    },
  };
}
