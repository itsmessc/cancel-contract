# Getting started with CancelContract

## What problem does it solve?

A user sends a request to your API, then closes the tab. Your API may still be
waiting for an expensive downstream HTTP call. A client-side timeout alone
cannot tell you whether that work stopped.

CancelContract runs two isolated tests against your app:

1. **Connected control:** start the app and a local, controlled upstream.
   Let the request finish normally and verify the expected response.
2. **Cancellation:** start fresh, wait until the upstream actually starts,
   disconnect the client, then independently observe whether the controlled
   upstream cancels and releases its resources within the time limit.

Your app must propagate cancellation. CancelContract does not add that
behavior to production code. The simple test replaces one HTTP dependency
with a local fixture; it does not prove an unrelated database query, AI
computation or bill stopped. See the advanced guides for independent evidence.

## Install

Use Node 22.24+ (22.x) or 24.14+ (24.x). Once 0.2.0 is published:

~~~bash
mkdir cancellation-demo
cd cancellation-demo
npm init -y
npm install --save-dev cancel-contract@0.2.0
~~~

If 0.2.0 is not yet on npm, use the source checkout instead:

~~~bash
npm ci --ignore-scripts
npm run verify:pack -- --publishable-candidate
~~~

Then, in your separate demo project, install the generated tarball with its
absolute path, for example on Windows PowerShell:

~~~powershell
npm install --save-dev "D:\path\to\cancel-contract-public\artifacts\publishable\cancel-contract-0.2.0.tgz"
~~~

The package is a development dependency. No server needs to be running in
advance. The test starts and closes its own loopback listeners.

## 1. Create the app

Save as app.mjs. This is an ordinary Node handler; the search URL is injected
so the test can point it at the controlled upstream. The example's broken
switch exists only to demonstrate a regression. Do not add such a switch to
your production app.

<!-- example:examples/getting-started/app.mjs -->
~~~js
// An ordinary Node HTTP handler. The app owns cancellation propagation;
// CancelContract only supplies the test dependency URL.
export function createApp({ searchUrl, broken = false }) {
  return async (req, res) => {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (req.method !== 'GET' || path !== '/api/search') {
      res.writeHead(404).end('Not found');
      return;
    }

    const controller = new AbortController();
    const onClose = () => {
      if (!res.writableFinished && !broken) controller.abort();
    };
    res.once('close', onClose);
    try {
      const upstream = await fetch(searchUrl, { signal: controller.signal });
      const body = await upstream.text();
      if (!res.destroyed) {
        res.writeHead(upstream.status, {
          'content-type': upstream.headers.get('content-type') ?? 'text/plain'
        });
        res.end(body);
      }
    } catch {
      if (!res.destroyed && !res.headersSent) res.writeHead(502).end('Upstream failed');
      else if (!res.destroyed) res.destroy();
    } finally {
      res.off('close', onClose);
    }
  };
}
~~~

## 2. Create the test

Save as app.test.mjs in the same folder. The first test checks normal completion
and cancellation. The second checks a client deadline. The third deliberately
breaks propagation and asserts that the library catches it.

<!-- example:examples/getting-started/app.test.mjs -->
~~~js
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
~~~

Run:

~~~bash
node --test app.test.mjs
~~~

All three tests should pass: the third passes **because the broken app is
rejected**. To see the actual failure from a source checkout:

~~~bash
npm run demo:beginner
npm run demo:beginner -- --broken
~~~

The first exits 0 with PASS. The second exits 1 with CONTRACT_VIOLATION.
A timeline shows the client action and each observed operation. Cleanup events
cannot repair missing evidence from the observation window.

## 3. Use it in your existing backend

Keep your real route and its normal cancellation code. In a test-only app
factory, inject the supplied URL in place of the one downstream dependency
you want to verify. Do not start a separate listener or point it at a live
service.

~~~js
import { createCancellationTester } from 'cancel-contract';
import { createApp } from './your-app.mjs';

const check = createCancellationTester({
  app: searchUrl => createApp({ searchUrl }),
  withinMs: 500,
  controlWithinMs: 1500
});

await check('/api/search');
~~~

The factory is called twice with fresh URLs. Match the app's actual
configuration signature. If you use Express, return the Express app itself,
not the result of app.listen(). For a single test, use
assertCancellation({ app, path: '/api/search' }) instead. For CommonJS use
require('cancel-contract').

For a JSON POST, supply the same method, headers and body your route expects:

~~~js
const check = createCancellationTester({
  app: url => createApp({ searchUrl: url }),
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ query: 'books' })
});
await check('/api/search');
~~~

The supplied example app handles GET only; this POST snippet is for an existing
app with a POST route. Use upstreamResponse to match the controlled service's
normal JSON response if your app requires a different shape. Set expectedStatus
if your normal route returns a different 2xx status.

## 4. Read failures

- PASS: the connected control completed, and the controlled dependency
  cancelled and released within the cancellation window.
- CONTRACT_VIOLATION: required evidence was missing or forbidden evidence
  occurred. Check the operation number and timeline, then inspect your app's
  disconnect propagation. A deliberately broken example produces this.
- INVALID_SCENARIO: the required start or trigger phase was not established.
  Check the route, dependency injection, streaming format or upload behavior.
- MISSING_CAPABILITY: the chosen observer cannot independently see a required
  signal. Do not turn unknown evidence into a pass.
- INFRA_FAILURE or CLEANUP_FAILURE: a setup, callback, transport or cleanup
  failed or timed out. Inspect the assessment and cleanup fields separately.

Catch ContractAssertionError to inspect error.result, or use formatResult on a
runner result. Reports omit raw request bodies, URLs and credentials. Invalid
options can also throw TypeError before a test runs.

## 5. Pick a more advanced test when needed

- [HTTP phases, SSE and uploads](HTTP-HARNESS.md): stream, complete SSE events,
  held partial uploads, request options and server deadlines.
- [Multiple dependencies and status observers](OBSERVATION.md): explicitly
  select route dependencies; durable work can be required to complete.
- [Framework-owned local server](URL-TESTING.md): use a fresh unbound server,
  not a deployed URL.
- [PostgreSQL](POSTGRES.md): requires a dedicated disposable database, separate
  observer and app-owned cancellation; optional explicit transactions.
- [HTTPS, HTTP/2 and WebSocket](PROTOCOLS.md): real local protocol actions;
  WSS and abrupt WebSocket termination need the optional ws peer.
- [OpenAI background responses](AI-PROVIDER.md): requires a caller-supplied
  authoritative status retrieval function. Real provider calls may cost money;
  use synthetic fixtures unless explicitly authorized.
- [Developer API](DEVELOPER-GUIDE.md) and [core semantics](CORE-CONTRACT.md):
  custom contracts, timing, evidence, report formats and cleanup.

### Runnable offline recipes

From the source checkout, run npm run build first, then:

~~~bash
node examples/recipes/multi.mjs
node examples/recipes/http2.mjs
node examples/recipes/provider-simulation.mjs
~~~

Each has a negative control: append --broken. Healthy runs exit 0 with PASS;
broken runs exit 1 with CONTRACT_VIOLATION. The multi example cancels two
independent HTTP calls. The HTTP/2 example uses a real local stream reset.
The provider example simulates durable OpenAI-shaped status locally; it makes
no OpenAI request and needs no API key. The examples are also installed under
node_modules/cancel-contract/examples/recipes/ in a packed consumer.

Only test environments you control. The harness does not start production
services, infer invisible remote work, or prove billing cessation.
