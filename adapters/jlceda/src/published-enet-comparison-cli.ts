import { openSync, readSync, closeSync, realpathSync, fstatSync } from 'node:fs';
import { ENET_V2_MAX_BYTES } from './enet-v2.js';
import { requireDPath } from './probe.js';
import { comparePublishedEnet } from './published-enet-comparison.js';

function readInput(raw: string): Buffer {
  const file = requireDPath(realpathSync(requireDPath(raw)));
  const fd = openSync(file, 'r');
  try {
    const before = fstatSync(fd, { bigint: true });
    if (!before.isFile() || before.size > BigInt(ENET_V2_MAX_BYTES)) throw Error('Expected a bounded ENET file');
    const bytes = Buffer.alloc(Number(before.size) + 1);
    let read = 0;
    while (read < bytes.length) {
      const count = readSync(fd, bytes, read, bytes.length - read, null);
      if (!count) break;
      read += count;
    }
    const after = fstatSync(fd, { bigint: true });
    if (BigInt(read) !== before.size || before.size !== after.size || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) throw Error('ENET input changed while reading');
    return bytes.subarray(0, read);
  } finally { closeSync(fd); }
}

try {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--help') {
    console.log('node build/published-enet-comparison-cli.js <D:/published.enet> <D:/reexported.enet>');
  } else {
    if (args.length !== 2) throw Error('Expected published and reexported ENET paths; use --help');
    const report = comparePublishedEnet(readInput(args[0]!), readInput(args[1]!));
    console.log(JSON.stringify(report, null, 2));
    if (report.status !== 'matching-projection') process.exitCode = 1;
  }
} catch (error) {
  console.error(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
  process.exitCode = 1;
}
