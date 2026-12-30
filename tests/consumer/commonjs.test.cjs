'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { realpathSync } = require('node:fs');
const { join } = require('node:path');

// Exercise the real package root from a CommonJS consumer, before importing it.
const contract = require('cancel-contract');
const schema = require('cancel-contract/result.schema.json');
const { assertCancellation, createCancellationTester, ContractAssertionError } = contract;

function createApp(upstreamUrl, broken = false) {
  return (_req, res) => {
    const outgoing = http.get(upstreamUrl, { agent: false }, upstream => {
      upstream.on('error', () => res.destroy());
      if (res.destroyed) {
        upstream.resume();
        return;
      }
      res.writeHead(upstream.statusCode ?? 502);
      upstream.pipe(res);
    });
    outgoing.on('error', () => {
      if (!res.destroyed) res.destroy();
    });
    res.once('close', () => {
      if (!res.writableFinished && !broken) outgoing.destroy();
    });
  };
}

test('CommonJS require resolves the installed ESM entry and shares import identity', async () => {
  assert.equal(realpathSync(require.resolve('cancel-contract')),
    realpathSync(join(process.cwd(), 'node_modules/cancel-contract/dist/index.js')));
  const imported = await import('cancel-contract');
  assert.equal(contract, imported);
  assert.equal(contract.ContractAssertionError, imported.ContractAssertionError);
  assert.equal(contract.createCancellationTester, imported.createCancellationTester);
  assert.equal(contract.HttpScope, imported.HttpScope);
  assert.equal(schema.title, 'CancelContract result report v1');
  assert.throws(() => require('cancel-contract/dist/core/ledger.js'),
    { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' });
});

test('CommonJS require API verifies a real connected and cancellation control', async () => {
  const check = createCancellationTester({
    app: url => createApp(url),
    withinMs: 500
  });
  const result = await check('/search');
  assert.equal(result.connected.status, 'PASS');
  assert.equal(result.cancellation.status, 'PASS');
});

test('CommonJS require API detects a genuine cancellation regression', async () => {
  const imported = await import('cancel-contract');
  await assert.rejects(assertCancellation({
    app: url => createApp(url, true),
    path: '/search'
  }), error => {
    assert.ok(error instanceof ContractAssertionError);
    assert.ok(error instanceof imported.ContractAssertionError);
    assert.equal(error.code, 'ERR_CANCEL_CONTRACT');
    assert.equal(error.result.status, 'CONTRACT_VIOLATION');
    return true;
  });
});
