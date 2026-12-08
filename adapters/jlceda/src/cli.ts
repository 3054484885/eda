import { closeSync, openSync, writeFileSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { win32 } from 'node:path';
import { probe, requireDPath } from './probe.js';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--help') {
    console.log('node build/cli.js --cli D:/path/lceda-pro.exe --output D:/path/new-report.json [--timeout-ms 15000]');
    return;
  }
  const options = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i], value = args[i + 1];
    if (!key || !['--cli', '--output', '--timeout-ms'].includes(key) || !value || options.has(key)) {
      throw new Error('Unknown, duplicate or missing option; use --help');
    }
    options.set(key, value);
  }
  const binary = requireDPath(options.get('--cli') ?? '');
  const output = requireDPath(options.get('--output') ?? '');
  // Resolve actual targets too: reject a D: symlink/junction leading to C:.
  const realBinary = requireDPath(await realpath(binary));
  requireDPath(await realpath(win32.dirname(output)));
  const timeout = options.get('--timeout-ms');
  if (timeout !== undefined && !/^[0-9]+$/.test(timeout)) throw new Error('Invalid timeout-ms');
  const timeoutMs = timeout === undefined ? 15000 : Number(timeout);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30000) {
    throw new Error('timeout-ms must be an integer in [100, 30000]');
  }
  // Reserve exclusively before querying; existing output or symlink must fail without calls.
  const fd = openSync(output, 'wx');
  try {
    const report = await probe(realBinary, timeoutMs);
    writeFileSync(fd, JSON.stringify(report, null, 2) + '\n', 'utf8');
    console.log(JSON.stringify({ output, summary: report.summary }));
    if (report.summary.state !== 'completed') process.exitCode = 1;
  } finally { closeSync(fd); }
}
main().catch((error: unknown) => {
  console.error(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
  process.exitCode = 1;
});
