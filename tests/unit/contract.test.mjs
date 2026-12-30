import test from 'node:test';
import assert from 'node:assert/strict';
import { defineContract, parseContract, EventLedger } from '../../dist/index.js';

export function spec(overrides = {}) {
  return {
    action: 'disconnect', withinMs: 10, setupTimeoutMs: 80, actionTimeoutMs: 80, cleanupTimeoutMs: 80,
    barriers: ['upstream'],
    operations: [{ id: 'upstream', policy: 'should-cancel',
      capabilities: ['started','cancelled','completed','failed','released'], required: ['released'] }],
    ...overrides,
  };
}

test('normalizes, freezes and isolates the contract from caller mutation', () => {
  const raw = spec();
  const c = defineContract(raw);
  raw.operations[0].required.push('failed');
  raw.barriers.push('fake');
  assert.deepEqual(c.operations[0].required, ['cancelled','released']);
  assert.deepEqual(c.operations[0].forbidden, ['completed','failed']);
  assert.equal(c.barriers.length, 1);
  assert.ok(Object.isFrozen(c) && Object.isFrozen(c.operations) &&
    Object.isFrozen(c.operations[0]) && Object.isFrozen(c.operations[0].required));
  assert.throws(() => new EventLedger(raw), /defineContract/);
});

test('strict parser rejects malformed input and unsupported fields without leaking values', () => {
  const invalid = [
    null, 42, [], spec({ action: 'secret-token' }), spec({ withinMs: NaN }),
    spec({ withinMs: Infinity }), spec({ withinMs: 0 }), spec({ withinMs: 1.5 }),
    spec({ withinMs: 60001 }), spec({ setupTimeoutMs: -1 }), spec({ unknownSecret: 'secret-token' }),
    spec({ barriers: [] }), spec({ barriers: ['missing'] }), spec({ barriers: ['upstream','upstream'] }),
    spec({ operations: [] }), spec({ operations: [null] }),
    spec({ operations: [{ ...spec().operations[0], id: 'https://example.test/?token=secret-token' }] }),
    spec({ operations: [{ ...spec().operations[0], policy: 'maybe' }] }),
    spec({ operations: [{ ...spec().operations[0], capabilities: ['started','unknown'] }] }),
    spec({ operations: [{ ...spec().operations[0], capabilities: ['started','started'] }] }),
    spec({ operations: [{ ...spec().operations[0], forbidden: ['released'] }] }),
    spec({ operations: [{ ...spec().operations[0], required: ['started'] }] }),
    spec({ operations: [{ ...spec().operations[0], token: 'secret-token' }] }),
    spec({ operations: [spec().operations[0], spec().operations[0]] }),
    spec({ operations: new Array(1).concat([{ ...spec().operations[0] }]) }),
    spec({ action: 'connected' }),
    spec({ operations: [{ ...spec().operations[0], policy: 'observe-only' }] }),
  ];
  for (const item of invalid) assert.throws(() => parseContract(item), err =>
    err instanceof TypeError && !err.message.includes('secret-token'));
});
test('accessor config rejected without executing getter', () => {
  const raw = spec();
  let called = false;
  Object.defineProperty(raw, 'action', { get() { called = true; return 'disconnect'; } });
  assert.throws(() => parseContract(raw), /accessor/);
  assert.equal(called, false);
});
test('default bounds and explicit supported enums', () => {
  const c = defineContract({ ...spec(), setupTimeoutMs: undefined, actionTimeoutMs: undefined, cleanupTimeoutMs: undefined });
  assert.equal(c.setupTimeoutMs, 1500);
  assert.equal(c.actionTimeoutMs, 1500);
  assert.equal(c.cleanupTimeoutMs, 1500);
});
