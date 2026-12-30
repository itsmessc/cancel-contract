# CancelContract

**Verify that abandoned HTTP requests actually stop downstream work.**

CancelContract is a zero-runtime-dependency testing library for Node.js backends. It creates real local HTTP requests, deliberately disconnects the client or triggers its deadline, and independently checks whether the controlled upstream operation cancels and releases resources. A normal-completion control prevents a broken endpoint that never starts the work from falsely passing.

## Installation

Node.js **22.24+ (22.x)** or **24.14+ (24.x)**, with ESM or CommonJS, JavaScript or TypeScript. Add CancelContract only to your testing dependencies:

~~~bash
npm install --save-dev cancel-contract
~~~

Version 0.1.0 is an early release with intentionally scoped HTTP testing capabilities. If you want to test from a checkout, use [the source installation](#build-and-test-from-source) below. No server setup, production middleware, runtime dependency or paid account is required to run tests.

## Quickstart

Configure your existing app once. Then test each GET route using only its path.

~~~js
import test from 'node:test';
import { createCancellationTester } from 'cancel-contract';
import { createApp } from './app.js';

const check = createCancellationTester({
  app: url => createApp({ searchUrl: url })
});

test('abandoned search releases its upstream', () => check('/api/search'));
test('abandoned recommendations cancel', () => check('/api/recommendations'));
~~~

Run your usual test runner:

~~~bash
node --test
~~~

Use an ordinary Node HTTP handler or Express app factory that accepts the upstream service URL. Adapt one line to your app's configuration. Do not call listen inside the factory. The helper starts and cleans up its own test servers. Each tested route must actually use the controlled HTTP dependency.

For a single test, the equivalent is:

~~~js
import { assertCancellation } from 'cancel-contract';

await assertCancellation({
  app: url => createApp({ searchUrl: url }),
  path: '/api/search'
});
~~~

CommonJS projects use the same API with synchronous module loading, without a second build or dynamic import:

~~~js
const test = require('node:test');
const { createCancellationTester } = require('cancel-contract');
const { createApp } = require('./app.cjs');

const check = createCancellationTester({
  app: url => createApp({ searchUrl: url })
});
test('abandoned search', () => check('/api/search'));
~~~

Both can be used with Vitest or another compatible async test runner. For complete runnable applications see [plain Node](https://github.com/itsmessc/cancel-contract/tree/main/examples/node-http) and [Express](https://github.com/itsmessc/cancel-contract/tree/main/examples/express).

## What is tested?

1. A controlled downstream HTTP operation starts.
2. The app and client successfully complete a connected positive control.
3. A fresh instance handles a real request. CancelContract waits for downstream work to start, then disconnects the client.
4. The fixture must independently observe cancellation and resource release within the configured deadline.
5. Cleanup is checked separately, so forced teardown never repairs a failed observation.

A healthy test passes. A deliberately broken app fails with a readable timeline and stable error code `ERR_CANCEL_CONTRACT`.

## Options

~~~js
const check = createCancellationTester({
  app: url => createApp({ searchUrl: url }),
  withinMs: 500,
  controlWithinMs: 1000,
  upstreamResponse: {
    body: JSON.stringify({ items: [] }),
    contentType: 'application/json'
  }
});
~~~

| Option | Default / purpose |
| --- | --- |
| app | Required factory returning a fresh Node/Express handler |
| path | GET path, default / (for assertCancellation; reusable tester accepts the path directly) |
| withinMs | 500 ms cancellation observation |
| controlWithinMs | max(1000 ms, withinMs) for normal completion |
| phase | pre-headers; use stream to disconnect after the first received chunk |
| action | disconnect; use client-deadline to simulate a client timeout |
| clientDeadlineMs | 25 ms for client-deadline, after actual work starts |
| upstreamResponse | Pre-headers normal-control response; defaults to JSON {"ok":true}, supports body and contentType |

Both APIs return the connected and cancellation PASS results on success, or throw a structured assertion error on failure.

## Advanced contracts

Use `defineContract` and `assertHttpContract` for multiple operations, explicit probes, custom cleanup, normal or server deadlines and durable-work policies. Use `runHttpContract` for a structured result instead of an assertion. `assertScenario` / `runContract` provide an explicit custom observation driver. Reports can be formatted or serialized with `formatResult`, `resultJSON` and `toReport`; the JSON schema is exported as `cancel-contract/result.schema.json`.

See [the developer guide](https://github.com/itsmessc/cancel-contract/blob/main/docs/DEVELOPER-GUIDE.md) for API details and real examples.

## What this library does not claim

- A client-side abort alone does not prove backend cancellation. The simple API independently observes one synthetic HTTP upstream.
- Real database queries need a genuine database-side cancellation and resource-release probe. A PostgreSQL adapter is planned, not included.
- For AI services, closing an HTTP connection does not prove remote generation or billing stopped. That requires provider-side evidence.
- A URL alone cannot verify invisible downstream work. Use a test-only app factory and configurable dependency, or supply independent probes.
- Only local test-owned HTTP/1.1 GET requests today. No arbitrary production URL testing, HTTPS, HTTP/2, WebSocket, request-body uploads. No monkeypatching or telemetry.

## Build and test from source

~~~bash
git clone https://github.com/itsmessc/cancel-contract.git
cd cancel-contract
npm ci --ignore-scripts
npm run lint
npm test
npm run typecheck
npm run verify:examples
npm run verify:pack -- --publishable-candidate
npm run verify:consumer -- --publishable-candidate
~~~

The pack command writes a checked tarball under `artifacts/publishable/` without publishing it. To install locally in another project, use its full path instead of the registry package. To see the difference immediately:

~~~bash
npm run demo:quickstart
npm run demo:quickstart -- --broken
~~~

The first exits 0, the second intentionally exits 1 with CONTRACT_VIOLATION.

## Documentation

- [Developer guide](https://github.com/itsmessc/cancel-contract/blob/main/docs/DEVELOPER-GUIDE.md)
- [Testing walkthrough](https://github.com/itsmessc/cancel-contract/blob/main/docs/TESTING.md)
- [Core contract semantics](https://github.com/itsmessc/cancel-contract/blob/main/docs/CORE-CONTRACT.md)
- [HTTP harness](https://github.com/itsmessc/cancel-contract/blob/main/docs/HTTP-HARNESS.md)
- [Compatibility and limitations](https://github.com/itsmessc/cancel-contract/blob/main/docs/COMPATIBILITY.md)
- [Roadmap](https://github.com/itsmessc/cancel-contract/blob/main/docs/ROADMAP.md)
- [Changelog](https://github.com/itsmessc/cancel-contract/blob/main/CHANGELOG.md)

Feedback and contributions are welcome via [GitHub issues](https://github.com/itsmessc/cancel-contract/issues).

MIT license.
