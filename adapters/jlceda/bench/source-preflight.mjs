// Offline benchmark: npm run build, then node bench/source-preflight.mjs <cli.js> <source-root> [measured-rounds]
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdir, realpath } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { runProcess, requireDPath } from '../build/probe.js';
import { sourcePreflight } from '../build/source-preflight.js';

const [, , toolArg, rootArg, roundsArg = '3'] = process.argv;
const rounds = Number(roundsArg);
assert(toolArg && rootArg && Number.isInteger(rounds) && rounds >= 1 && rounds <= 20,
  'Usage: node bench/source-preflight.mjs <cli.js> <source-root> [measured-rounds:1-20]');
const tool = requireDPath(await realpath(requireDPath(toolArg)));
const root = requireDPath(await realpath(requireDPath(rootArg)));
const extensions = new Set(['.esch2', '.epcb2', '.epan2']);
const sources = [];
async function walk(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) await walk(path);
    if (entry.isFile() && extensions.has(extname(path).toLowerCase())) sources.push(path);
  }
}
await walk(root);
sources.sort();
assert(sources.length > 0, 'No supported source files found');
const baseline = new Map(), samples = [], roundTimes = [];
const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
for (let round = 0; round <= rounds; round++) {
  const roundStart = performance.now();
  for (const [index, input] of sources.entries()) {
    let launched, returned;
    const start = performance.now();
    const report = await sourcePreflight({ kind: 'installed-cli', tool, input, onlyD: true },
      async (...args) => {
        launched = performance.now();
        try { return await runProcess(...args); }
        finally { returned = performance.now(); }
      });
    const end = performance.now();
    assert(report.summary.state === 'completed' && Number.isFinite(launched) && Number.isFinite(returned),
      `Incomplete confirmation for input ${index + 1} in round ${round}`);
    const { started_at, finished_at, raw: { duration_ms, ...raw }, ...rest } = report;
    const fingerprintValue = fingerprint({ ...rest, raw });
    if (round === 0) baseline.set(input, { fingerprintValue, result: report.summary.format_result, bytes: report.before.source.bytes });
    else {
      assert.equal(fingerprintValue, baseline.get(input).fingerprintValue,
        `Diagnostic or identity mismatch for input ${index + 1} in round ${round}`);
      samples.push({ before: launched - start, validator: returned - launched, after: end - returned, total: end - start });
    }
  }
  if (round !== 0) roundTimes.push(performance.now() - roundStart);
}
function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return { median: +((sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2).toFixed(1),
    p95: +sorted[Math.ceil(sorted.length * .95) - 1].toFixed(1) };
}
const files = [...baseline.values()];
console.log(JSON.stringify({ node: process.version, source_files: files.length, source_bytes: files.reduce((sum, f) => sum + f.bytes, 0),
  observation_sha256: fingerprint(files.map(f => f.fingerprintValue)),
  warmup_rounds: 1, measured_rounds: rounds, measured_calls: samples.length,
  strict_pass: files.filter(f => f.result === 'passed').length, strict_fail: files.filter(f => f.result === 'failed').length,
  ms: { ...Object.fromEntries(['before', 'validator', 'after', 'total'].map(k => [k, stats(samples.map(s => s[k]))])), batch: stats(roundTimes) } }, null, 2));
