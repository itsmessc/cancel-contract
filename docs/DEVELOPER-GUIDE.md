# Developer guide

New to the package? Start with the [complete runnable first test](GETTING-STARTED.md). This guide covers the API and advanced contracts.

CancelContract verifies cancellation contracts using real HTTP/1.1 loopback requests and independently registered lifecycle probes. It does not require a testing framework at runtime. Install with npm install --save-dev cancel-contract@0.2.0. From the source checkout run npm run verify:pack -- --publishable-candidate after npm ci, then install the resulting tarball in another project as shown in the README.

## CommonJS usage

Install the package exactly as for ESM. In a CommonJS project use `const { createCancellationTester, assertCancellation } = require('cancel-contract');`. Both return promises as usual. No dynamic import, wrapper or separate artifact is needed, and mixing the two formats in one Node process preserves class identity.

A TypeScript CommonJS file (`.cts` or a CommonJS package with NodeNext resolution) can use `import cancel = require('cancel-contract');` to access named functions and types, including `cancel.CancellationTester`. The JSON Schema subpath also supports CommonJS require. See the compatibility guide for the verified Node and TypeScript versions.

## Simple API: the recommended first test

~~~js
import { assertCancellation } from 'cancel-contract';
import test from 'node:test';
import { createApp } from './app.js';

// Adapt the factory argument to your app's existing configuration.
test('search cancels cleanly', async () => {
  await assertCancellation({
    app: url => createApp({ searchUrl: url }),
    path: '/api/search'
  });
});
~~~

The factory receives the URL of a disposable HTTP dependency, not a mock object. Return your real Node HTTP handler or Express app (sync or async); do not call listen or start a second server. Supply the URL through the existing config or dependency injection. In tests, don't use production credentials or URLs. A factory is called twice, with a separate loopback listener in each run. Normal completion is mandatory before testing cancellation; a missing dependency start, wrong route, unexpected response status, repeated fixture call or premature termination fails instead of allowing a misleading pass. The entire pair is owned by the harness, except resources the caller creates itself. For app-owned cleanup hooks use the advanced API.

| Option | Purpose |
|---|---|
| app | Required function (upstreamUrl) => handler; use actual app, not a test-only implementation |
| path | Local route, default /; query strings allowed, absolute URLs not allowed |
| method | GET (default), POST, PUT, PATCH or DELETE |
| headers | Up to 32 text headers; framing and authority headers are owned by the harness |
| body | String or Uint8Array, maximum 64 KiB; not for GET or upload phase |
| upload | In upload phase, {first, rest} with non-empty text or bytes, together max 64 KiB |
| expectedStatus | Connected control and streaming expected 2xx status (default 200) |
| withinMs | Positive integer cancellation observation bound, default 500 |
| controlWithinMs | Normal completion bound, default max(1000, withinMs); configurable separately |
| phase | pre-headers (default), stream (first chunk), sse (complete event), or upload (partial body) |
| action | disconnect (default) or client-deadline |
| clientDeadlineMs | Optional positive delay after actual work starts for client-deadline only; default 25 |
| upstreamResponse | For pre-headers or upload, custom {body: string, contentType?: string}, maximum body 64 KiB; default JSON {"ok":true} |

It returns an object with connected and cancellation PASS results, or throws a ContractAssertionError from whichever scenario failed (see error.result.action). The fixture models a single HTTP request and can be used for either fetch or ordinary Node HTTP clients. For several routes using the same configured dependency, import createCancellationTester and call it once with the options except path. The returned async function takes only a route path and performs a fresh isolated verification. This is the simplest route-only workflow: no base URL or server start needed. A streaming fixture sends a chunk and then stalls; custom response bodies apply to pre-headers and upload. Use the advanced API if the app needs several independent resources, app-owned cleanup, authentication state, server deadlines, a database/AI probe or durable-work completion. A blocked factory cannot be forcibly terminated.

Operation #1 in the simple report is the independently observed upstream; operation #2 is the actual client. If operation #1 is missing a cancelled/released event before the deadline, fix propagation in the usual application code. The package does not implement that propagation for you. If the connected control fails, first check the route and dependency injection, then whether the fixture's JSON shape is compatible with the application. Adjust the observation window only for legitimate processing time, not to hide ignored cancellation.


## Run the working examples (full source checkout)

~~~sh
npm ci --ignore-scripts
npm test
npm run demo:node
npm run demo:express
node examples/node-http/demo.mjs --broken --stream
node examples/express/demo.mjs --broken --stream
~~~

The last two commands intentionally exit 1. The same contract fails when the proxy ignores the disconnect, even though fixture cleanup still succeeds. `npm run verify:examples` checks both working and broken command-line examples after build.

## Use in any JavaScript or TypeScript test runner

Start a real disposable application in a test-owned scope, attach probes to work that actually starts or stops, and let the harness trigger an actual client action after the dependency-start barrier. Example (plain Node handler):

~~~ts
import {
  defineContract,
  stalledUpstream,
  assertHttpContract
} from 'cancel-contract';

const contract = defineContract({
  action: 'disconnect',
  withinMs: 500,
  barriers: ['search'],
  operations: [{
    id: 'search',
    policy: 'should-cancel',
    capabilities: ['started', 'cancelled', 'completed', 'failed', 'released'],
    required: ['released']
  }]
});

const options = {
  phase: 'pre-headers' as const,
  async prepare({ scope, probe }: import('cancel-contract').HttpSetupContext) {
    const upstream = await stalledUpstream(scope, probe('search'));
    const target = await scope.listen((_req, res) => {
      const hop = scope.request(upstream.target, '/search', {
        onResponse(response) {
          if (!res.destroyed) {
            res.writeHead(response.statusCode ?? 502);
            response.pipe(res);
          }
        }
      });
      res.once('close', () => {
        if (!res.writableFinished) hop.abort();
      });
    });

    return { target, waitForStarted: signal => upstream.waitForStarted(signal) };
  }
} satisfies import('cancel-contract').HttpScenarioOptions;

await assertHttpContract(contract, options);
~~~

In a real app, the controlled upstream replaces a synthetic downstream test dependency, and the handler is your actual application route. The Express example uses the Express application as the handler of a scope-owned ephemeral listener; do not use a fixed port or an already-running production service.

**Node test runner:**

~~~js
import test from 'node:test';
import { assertHttpContract } from 'cancel-contract';
import { createNodeScenario } from './scenario.mjs';

test('abandoned search releases its upstream', async () => {
  const { contract, options } = createNodeScenario();
  await assertHttpContract(contract, options);
});
~~~

**Vitest with actual Express 5:**

~~~js
import { it, expect } from 'vitest';
import { assertHttpContract } from 'cancel-contract';
import { createExpressScenario } from './scenario.mjs';

it('catches forgotten propagation', async () => {
  const { contract, options } = createExpressScenario({ cooperative: false });
  await expect(assertHttpContract(contract, options)).rejects.toMatchObject({
    code: 'ERR_CANCEL_CONTRACT',
    result: { status: 'CONTRACT_VIOLATION' }
  });
});
~~~

Runnable examples: `examples/node-http` and `examples/express`. Actual package self-reference imports and test runners are exercised under `tests/integration/examples.test.mjs` and `tests/vitest/express.test.mjs`. Express and Vitest are development dependencies, not dependencies of a consumer's runtime bundle. The packaged Express example requires the consumer to install Express explicitly; the plain Node example has no external dependency.

## Assertion and result API

| API | Purpose |
|---|---|
| assertCancellation(options) / createCancellationTester(defaults) | Simple connected control + cancellation assertion, optionally configure once and check each route |
| defineContract(spec) | Typed, validated, immutable configuration |
| parseContract(input) | Validate unknown/JS configuration |
| assertHttpContract(contract, options) | Run a real scoped HTTP contract and throw on any failure |
| runHttpContract(contract, options) | Return structured result for programmatic classification instead of throwing for contract failures |
| assertScenario(contract, driver) | Run a generic M1 driver, asserting successful observation and cleanup |
| runContract(contract, driver) | Run a generic M1 driver and return structured outcome |
| assertContract(result) | Assert the original in-process **completed** runner result; returns the narrowed typed PASS result |
| toReport(result) | Produce the normalized allowlisted schema v1 object |
| formatResult(result) | Human-readable timeline, findings and resource counts |
| resultJSON(result) | Serialize normalized report deterministically |
| ContractAssertionError | Catch assertion failures by class or stable code ERR_CANCEL_CONTRACT |

Validation/programmer errors may still throw before a scenario is run. HTTP config and prepared scenario are strict plain own-data objects; unexpected fields and getters are rejected (functions are explicit fields). Options/hooks are snapshotted for the scenario. Async completion and deadline-arming callbacks are awaited. A run returning a failed result is not a thrown assertion until assertContract is used. The assertion requires PASS and completed successful cleanup. Pass the original object returned by a runner: copied, manually constructed, or JSON-deserialized reports cannot be asserted. Use toReport or resultJSON for storage and display, not as proof of a completed run. Manual evaluate(ledger) with cleanup=not-run is not accepted as completed. The assertion error has a sanitized result and human-readable message; no raw URL, identifier, body, arbitrary metadata or underlying exception is added to them. Conventional Error.stack remains an ordinary runner stack with file/line information.

## Understand a failure

An illustrative diagnostic:

~~~text
CONTRACT_VIOLATION (disconnect, 250ms observation)
Assessment: CONTRACT_VIOLATION; cleanup: passed
Action: 18.000ms
Deadline: 268.000ms
Observation closed: 269.000ms
  operation #1: should-cancel
  operation #2: should-cancel
  REQUIRED_MISSING operation #1 cancelled: required event not observed before deadline
  REQUIRED_MISSING operation #1 released: required event not observed before deadline
HTTP/1.1 pre-headers: client operation #2, status not received, chunks 0
Owned resources after cleanup: servers=0, sockets=0, exchanges=0, timers=0
Timeline:
  ...
~~~

The client is the last operation in HTTP scenarios; the other operation ordinals map to the order of your declaration. Inspect timeline phases. Events during cleanup cannot satisfy a contract. A healthy client-side disconnect with missing downstream cancellation is exactly what the library is meant to catch.

The six outcomes are PASS, CONTRACT_VIOLATION, INVALID_SCENARIO, INFRA_FAILURE, MISSING_CAPABILITY and CLEANUP_FAILURE. Cleanup failure preserves the original observation assessment.

## JSON interoperability and redaction

[Result schema v1](result.schema.json) is JSON Schema draft 2020-12. The packed artifact exports it at cancel-contract/result.schema.json; import with Node ESM JSON import attributes. Its allowlisted output schema is validated by Ajv in tests. toReport and resultJSON preserve ordered events by sequence number, timestamps normalized to 0.001ms, separate observation boundary/cleanup, policy/ordinal, findings and optional typed HTTP transport metadata. The evaluator uses full-precision monotonic times before presentation rounding; do not re-evaluate a rounded boundary. Repeated serialization of the same result is stable, not a claim that independent runs have identical wall-clock times.

The reporter constructs new objects from known fields and validates primitive shapes/enums; extra nested fields are discarded, invalid known field values are rejected without echoing them. It is not a semantic authenticity verifier for forged results, nor a sandbox for caller code. Consume results emitted by the library. Even minimized timestamps and operation counts can be sensitive in context; decide where to share test reports.

## Bounds and capability limits

- Local, caller-owned ephemeral 127.0.0.1 HTTP/1.1 GET, POST, PUT, PATCH and DELETE; no arbitrary URL, redirect, production endpoint or shared connection pool.
- Observe the actual dependency start before action. Pre-headers means the client has not yet received headers; streaming means successful headers and a first chunk received; SSE means a complete data-bearing event received. Upload means an independently observed partial body with remaining bytes held by the client. Use independent observers and explicit source for the server deadline.
- A cancelled socket proves only that observed transport stopped; it does not prove remote processing, database work, AI usage or billing stopped. Register an explicit validated resource probe for supported operations. Unknown capability is not success.
- Request-owned work may be should-cancel; accepted durable work may be should-complete. One operation occurrence per probe; no automatic production cancellation or blanket classification of all work.
- Bounds are finite; required and forbidden events apply within the observation window only. Setup, action and cleanup are independently bounded. Driver code must respect abort signals; a stalled arbitrary promise or blocked synchronous code cannot be forcibly killed.
- No global process monkeypatches, external service, telemetry, paid request or broad resource destruction. The harness tracks and closes its own scopes, not all handles in a process.
- Operation limits: up to 63 user operations for HTTP plus reserved client operation, up to 4096 events per ledger. Per scope: 64 listeners, 256 accepted sockets, 256 concurrent client exchanges and 256 owned timers; limit overflow fails closed. Unexpected escaped handler/probe/response errors fail scope verification; scope.after callbacks must be synchronous. An overflow or invalid monotonic clock fails closed.
- Actual OS/Node versions, CI status and developer dependency policy are documented in [compatibility](COMPATIBILITY.md).


## POST, streaming events and partial uploads

~~~ts
await assertCancellation({
  app: url => createApp({ generationUrl: url }),
  path: '/api/generate',
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ prompt: 'synthetic test' }),
  phase: 'sse'
});
~~~

This uses a real HTTP request with a test-only POST body. The SSE fixture supplies a data-bearing event and remains open; a successful trigger requires the client to have parsed a complete event, not a comment-only heartbeat or an unfinished data line. It proves the controlled upstream HTTP operation stopped, not that an AI provider stopped processing or billing. Use a normal app factory that forwards the fixture's events and propagates cancellation.

~~~ts
await assertCancellation({
  app: url => createUploadProxy({ upstreamUrl: url }),
  path: '/api/upload',
  method: 'PUT',
  headers: { 'Content-Type': 'application/octet-stream' },
  phase: 'upload',
  upload: {
    first: Uint8Array.of(1, 2),
    rest: Uint8Array.of(3, 4)
  }
});
~~~

With upload phase, the client deliberately sends only the first bytes while holding the remainder. The default synthetic upstream independently observes actual receipt of an incomplete body. The connected test sends the rest and requires normal completion; the cancellation test never sends the remaining bytes. An app that buffers the entire request before starting any downstream operation cannot satisfy this partial-upload contract. That is an invalid scenario, not a false success. When using advanced runHttpContract, supply waitForUpload as an independent observer that both awaits partial receipt and verifies that receipt remains incomplete at the trigger. Do not simulate this by measuring only client writes.

All payloads are bounded to 64 KiB; binary payloads and headers are snapshotted for both trials. Hop-by-hop/framing/authority headers are blocked and Content-Length/Connection are managed internally. Use only disposable test values. Reports contain neither header names/values nor body bytes.

## Expanded adapters

- One route with several parallel independently observed HTTP dependencies: [createMultiCancellationTester](OBSERVATION.md).
- Direct local URL server created and owned per scenario, including legitimate framework-created listeners: [createUrlCancellationTester](URL-TESTING.md).
- Actual PostgreSQL cancellation and same-backend release/reuse: [PostgreSQL guide](POSTGRES.md).
- Real HTTPS, HTTP/2 and WebSocket/WSS actions: [protocol guide](PROTOCOLS.md).
- Independently observable durable provider status: [watchOperation](OBSERVATION.md). Unknown release is explicitly unavailable and fails a contract requiring release.

For optional integrations, the application supplies pg and (for secure/abrupt WebSocket tests) ws. The package runtime dependency tree remains empty.
- Provider-confirmed background response cancellation with a reusable route tester: [OpenAI background response guide](AI-PROVIDER.md). The app owns its cancel operation and user supplies independent retrieval; no provider billing or resource-release guarantee is inferred.
