import { openSync, closeSync, fstatSync, readSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { ENET_V2_MAX_BYTES } from './build/enet-v2.js';
import { classifyEnetScope } from './build/enet-scope-experiment.js';
import { parseEnvelope } from './build/probe.js';

function readBounded(path, max) {
  const fd = openSync(path, 'r');
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > max) throw new Error('Invalid input size or type');
    const bytes = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const n = readSync(fd, bytes, offset, bytes.length - offset, null);
      if (n === 0) break;
      offset += n;
    }
    if (offset !== stat.size) throw new Error('Input size changed while reading');
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, offset));
  } finally { closeSync(fd); }
}

try {
  if (process.argv.length !== 3) throw new Error('Usage: node enet-scope-experiment.mjs <manifest.json>');
  const path = resolve(process.argv[2]);
  const manifest = parseEnvelope('{"ok":true,"value":'+readBounded(path, 64 * 1024).replace(/^\uFEFF/, '')+'}');
  if (manifest?.schema_version !== 1 || !Array.isArray(manifest.captures) || manifest.captures.length !== 3)
    throw new Error('Expected schema_version 1 and exactly three captures');
  const captures = manifest.captures.map(c => ({activePage:c.activePage, enet:readBounded(resolve(dirname(path), c.enetFile), ENET_V2_MAX_BYTES)}));
  const result = classifyEnetScope(manifest.pages, captures);
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.observation === 'unknown' ? 1 : 0;
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
