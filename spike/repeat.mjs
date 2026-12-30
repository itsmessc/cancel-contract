import os from 'node:os';
import { writeFile } from 'node:fs/promises';
import { runScenario } from './scenario.mjs';

const count = Number(process.argv[2] || 10);
if (!Number.isInteger(count) || count < 1 || count > 50) throw new Error('repetitions must be 1..50');
const runs = [];
const variants = [
  { label: 'good', expected: 'PASS', options: {} },
  { label: 'broken', expected: 'CONTRACT_VIOLATION', options: { cooperative: false } },
  { label: 'stream-good', expected: 'PASS', options: { phase: 'stream' } },
  { label: 'stream-broken', expected: 'CONTRACT_VIOLATION', options: { phase: 'stream', cooperative: false } },
];
for (let round = 1; round <= count; round++) {
  const results = await Promise.all(variants.map(async variant => ({
    round, label: variant.label, expected: variant.expected, result: await runScenario(variant.options),
  })));
  runs.push(...results);
}
const mismatches = runs.filter(run => run.result.status !== run.expected);
const latencies = runs.map(run => run.result.observation?.abortLatencyMs).filter(Number.isFinite);
const summary = {
  evaluatedAt: new Date().toISOString(),
  platform: os.platform(),
  release: os.release(),
  node: process.version,
  rounds: count,
  scenarios: runs.length,
  mismatches: mismatches.length,
  counts: Object.fromEntries(variants.map(v => [v.label, runs.filter(r => r.label === v.label && r.result.status === v.expected).length])),
  successfulAbortLatencyMs: latencies.length ? { min: Math.min(...latencies), max: Math.max(...latencies) } : null,
};
if (process.argv[3]) await writeFile(process.argv[3], JSON.stringify({ summary, runs }, null, 2) + '\n');
console.log(JSON.stringify(summary, null, 2));
process.exitCode = mismatches.length ? 1 : 0;
