import test from 'node:test';
import assert from 'node:assert/strict';
import { assertCancellation, createCancellationTester, ContractAssertionError } from 'cancel-contract';
import { createApp } from './app.mjs';

const check = createCancellationTester({
  app: searchUrl => createApp({ searchUrl }),
  withinMs: 500,
  controlWithinMs: 1500
});

test('search finishes when connected and stops when the client leaves', async () => {
  const { connected, cancellation } = await check('/api/search');
  assert.equal(connected.status, 'PASS');
  assert.equal(cancellation.status, 'PASS');
  assert.deepEqual(cancellation.transport.cleanupResources, {
    servers: 0, serverSockets: 0, exchanges: 0, timers: 0
  });
});

test('client deadline also stops the search', async () => {
  await assertCancellation({
    app: searchUrl => createApp({ searchUrl }),
    path: '/api/search',
    action: 'client-deadline',
    clientDeadlineMs: 50,
    withinMs: 500
  });
});

test('the deliberately broken handler is detected', async () => {
  await assert.rejects(assertCancellation({
    app: searchUrl => createApp({ searchUrl, broken: true }),
    path: '/api/search',
    withinMs: 500
  }), error => error instanceof ContractAssertionError &&
    error.result.status === 'CONTRACT_VIOLATION');
});
