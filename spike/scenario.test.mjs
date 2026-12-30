import test from 'node:test';
import assert from 'node:assert/strict';
import { runScenario } from './scenario.mjs';

const cases = [
  ['good disconnect before headers', {}, 'PASS'],
  ['broken disconnect before headers', { cooperative: false }, 'CONTRACT_VIOLATION'],
  ['connected control, cooperative', { action: 'complete' }, 'PASS'],
  ['connected control, broken', { action: 'complete', cooperative: false }, 'PASS'],
  ['good mid-stream disconnect', { phase: 'stream' }, 'PASS'],
  ['broken mid-stream disconnect', { phase: 'stream', cooperative: false }, 'CONTRACT_VIOLATION'],
  ['good client deadline', { action: 'client-deadline' }, 'PASS'],
  ['broken client deadline', { action: 'client-deadline', cooperative: false }, 'CONTRACT_VIOLATION'],
  ['good server deadline', { action: 'server-deadline' }, 'PASS'],
  ['broken server deadline', { action: 'server-deadline', cooperative: false }, 'CONTRACT_VIOLATION'],
  ['start barrier absent', { behavior: 'no-work', startTimeoutMs: 120 }, 'INVALID_SCENARIO'],
  ['unexpected early failure', { behavior: 'early-failure' }, 'INFRA_FAILURE'],
];

function assertCleanup(result) {
  assert.ok(result.cleanup);
  for (const key of ['upstreamActive','proxyActive','upstreamSockets','proxySockets','releases','timers','hops','waiters','clientPending']) {
    assert.equal(result.cleanup[key], 0, key + ' after cleanup');
  }
}

for (const [label, options, expected] of cases) {
  test(label, { timeout: 10000 }, async () => {
    const result = await runScenario(options);
    assert.equal(result.status, expected, JSON.stringify(result, null, 2));
    assertCleanup(result);
    assert.equal(result.evidence.some(e => e.name.startsWith('cleanup:')), false);
    if (expected === 'CONTRACT_VIOLATION') {
      assert.equal(result.observation.upstreamActive, 1, 'broken upstream still active before forced teardown');
      assert.equal(result.evidence.some(e => e.name === 'upstream:aborted'), false);
      assert.ok(result.timeline.some(e => e.name === 'upstream:aborted'), 'owned upstream cleaned after observation');
    }
    if (expected === 'PASS' && options.action !== 'complete') {
      assert.ok(result.evidence.some(e => e.name === 'upstream:aborted'));
      assert.equal(result.observation.upstreamActive, 0);
      assert.equal(result.observation.proxyActive, 0);
    }
  });
}

test('concurrent good and broken never share events', { timeout: 10000 }, async () => {
  const [good, broken] = await Promise.all([runScenario(), runScenario({ cooperative: false })]);
  assert.equal(good.status, 'PASS', JSON.stringify(good));
  assert.equal(broken.status, 'CONTRACT_VIOLATION', JSON.stringify(broken));
  assert.equal(good.evidence.filter(e => e.name === 'upstream:started').length, 1);
  assert.equal(broken.evidence.filter(e => e.name === 'upstream:started').length, 1);
  assertCleanup(good);
  assertCleanup(broken);
});
