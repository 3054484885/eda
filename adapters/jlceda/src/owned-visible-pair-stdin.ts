/** Bounded private child protocol for the pair coordinator. Never an independent revision authority. */
import {reconcileOwnedVisiblePair} from './owned-visible-pair-acquisition.js';

const MAX_INPUT_BYTES = 16 * 1024 * 1024;
try {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    if (!Buffer.isBuffer(chunk) || (bytes += chunk.byteLength) > MAX_INPUT_BYTES) throw Error('Pair input exceeds byte budget');
    chunks.push(chunk);
  }
  if (!bytes) throw Error('Pair observations are required');
  const input: unknown = JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(Buffer.concat(chunks, bytes)));
  const result = reconcileOwnedVisiblePair(input);
  process.stdout.write(`${JSON.stringify(result)}\n`);
  if (result.state === 'blocked') process.exitCode = 2;
} catch (error) {
  // No private input or absolute paths on the protocol error stream.
  const reason = error instanceof SyntaxError ? 'Invalid pair JSON' : 'Could not read pair observations within the protocol limits';
  process.stdout.write(`${JSON.stringify({state:'blocked', stage:'transport',reason,source_revision_verified:false,engineering_verified:false,migration_authorized:false})}\n`);
  process.exitCode = 2;
}
