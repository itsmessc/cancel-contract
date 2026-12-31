# CancelContract

**Verify that abandoned requests actually stop downstream work.**

CancelContract is a Node.js testing library with no mandatory runtime dependencies. It runs real local client requests, observes actual downstream work, deliberately disconnects the client or simulates a timeout, and checks that the operation cancels and releases resources. Automatic normal-completion controls and independently observed evidence prevent false passes.

## Installation

Node.js **22.24+ (22.x) or 24.14+ (24.x)**, JavaScript/TypeScript, ESM/CommonJS.

~~~bash
npm install --save-dev cancel-contract@0.2.0
~~~

The examples below target 0.2.0. If that version is not yet available in your registry, build and install the candidate tarball using the source instructions below. Optional secure/abrupt WebSocket tests require `ws` in your project.

## Quickstart: configure once, test any supported route

~~~js
import test from 'node:test';
import { createCancellationTester } from 'cancel-contract';
import { createApp } from './app.js';

const check = createCancellationTester({
  app: url => createApp({ searchUrl: url })
});

test('abandoned search cancels', () => check('/api/search'));
test('recommendations cancel', () => check('/api/recommendations'));
~~~

Run `node --test` or your existing test runner. Return your real Node HTTP/Express handler with its dependency URL configured, without calling listen; CancelContract owns the listeners. Each route must actually call the controlled dependency. With CommonJS, replace the import with `const { createCancellationTester } = require('cancel-contract')`.

### Test POST requests, bodies and streaming

~~~js
const check = createCancellationTester({
  app: url => createApp({ searchUrl: url }),
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ query: 'example' }),
  withinMs: 500
});
await check('/api/search');
~~~

Supports GET, POST, PUT, PATCH, DELETE; bounded headers and text/binary payloads, normal responses, real SSE data events, and staged incomplete uploads. For individual requests use `assertCancellation({app, path, ...options})`. The normal control uses a separate timing allowance. See [HTTP harness](docs/HTTP-HARNESS.md) for upload and SSE details.

### Several HTTP dependencies

~~~js
import { createMultiCancellationTester } from 'cancel-contract';

const check = createMultiCancellationTester({
  dependencies: ['search', 'recommendations'],
  app: urls => createApp({
    searchUrl: urls.search,
    recommendationsUrl: urls.recommendations
  })
});
await check('/api/search');
~~~

Each selected dependency is independently observed; one ignored operation fails. Configure 2–16 distinct upstreams, then pass a path for all or an explicit route subset, e.g. check({ path: "/api/search", dependencies: ["search"] }). Unselected endpoints actively reject unexpected calls. Multi tests also support stream/SSE, client deadlines and independently observed partial uploads; sequential or mixed durable-work policies still use [explicit contracts](docs/CORE-CONTRACT.md).

### Real framework server and URL

~~~js
import { createUrlCancellationTester } from 'cancel-contract';
import { createServer } from 'node:http';

const check = createUrlCancellationTester({
  start({ upstreamUrl, listen }) {
    return listen(createServer(createApp({ searchUrl: upstreamUrl })));
  }
});
await check(baseUrl => new URL('/api/search', baseUrl));
~~~

The harness creates the real disposable app URL and tests its listener directly. For frameworks such as Fastify, pass a fresh `app.server` after readiness and register owned resources for cleanup. See [URL testing guide](docs/URL-TESTING.md). Existing arbitrary production URLs are never adopted.

## Choose the right test

| Use case | API |
| --- | --- |
| Ordinary Node/Express HTTP route | createCancellationTester / assertCancellation |
| Multiple independent concurrent HTTP dependencies | createMultiCancellationTester |
| Existing framework's fresh local server | createUrlCancellationTester |
| Real PostgreSQL query cancellation, transaction rollback and pool release | createPostgresCancellationTester / assertPostgresCancellation |
| HTTPS, HTTP/2, WebSocket and WSS (clean or abrupt close) | createProtocolCancellationTester / assertProtocolCancellation |
| OpenAI background response cancellation | createOpenAIBackgroundCancellationTester / assertOpenAIBackgroundCancellation |
| Independent provider-side durable operation status | watchOperation + explicit contract |
| Custom policies, drivers or evidence | defineContract + assertHttpContract / assertProtocolContract / assertScenario |

### Real database cancellation

Use a dedicated disposable PostgreSQL database, a fresh max-one pool and independent observing session. The adapter waits for the actual SQL statement to become active, observes SQL cancellation and verifies the same backend is reusable after lease release. Optional explicit transaction mode additionally verifies real BEGIN, normal COMMIT or application ROLLBACK on cancellation, and an idle connection; the harness does not repair missing rollback. It never cancels SQL itself during the observation window. Your application owns propagation.

Read the complete [PostgreSQL quickstart](docs/POSTGRES.md) for the one-time database and application factory. The existing Node/Express route remains the system under test; pg is consumer-supplied, not a bundled runtime dependency.

### HTTPS, HTTP/2 and WebSocket

~~~js
import { createProtocolCancellationTester } from 'cancel-contract';

const check = createProtocolCancellationTester({
  protocol: 'http2',
  app: (url, { listenHttp2 }) => listenHttp2(createHttp2Handler(url))
});
await check('/search');
~~~

The secure transport uses a disposable TLS identity and real host/CA verification. HTTP/2 cancellation resets the individual stream while leaving the session open until cleanup. WebSocket tests use a real close handshake or optional abrupt termination. HTTPS and HTTP/2 support bounded methods, headers and bodies, complete SSE event barriers and independently observed staged partial uploads. Only the controlled client action is performed; H2 cancellation uses a stream reset, not a session teardown. Secure/abrupt WebSocket modes require the user-installed ws package. See [protocol guide](docs/PROTOCOLS.md) for exact combinations, TLS and app setup.

## What a passing test proves

A connected control completes the real app's operation normally. A fresh instance then starts actual downstream work before the client action. Each required independent signal must be observed within the declared bound; cleanup occurs separately and cannot repair missing evidence. No early HTTP error, never-started request or client abort alone counts as success.

A failure throws `ERR_CANCEL_CONTRACT` with a minimized timeline and structured result. Reports contain operation ordinals and timings, not raw URLs, request payloads, SQL, keys or underlying errors. Use `formatResult`, `resultJSON`, `toReport` or the exported JSON Schema `cancel-contract/result.schema.json`.

## Honest boundaries

- Testing only owned local applications and disposable resources is intentional. A bare URL does not reveal invisible work; use the server/fixture integration, a database adapter, or independent probes.
- Real PostgreSQL verification is scoped to a dedicated single tracked statement (autocommit or an explicit BEGIN/COMMIT/ROLLBACK transaction), max-one reusable pool lease and independent observer. Other databases, arbitrary multi-statement/nested transactions, convenience pool.query and destroyed/distributed connections need more explicit evidence.
- The OpenAI background-response route helper automatically checks the exact provider-reported status through your supplied retrieval callback. The optional generic durable-state watcher supports other authoritative status sources. Use explicit unknown release evidence when release cannot be observed. HTTP closure does not prove that remote AI generation or billing stopped; billing requires provider-side records. No automatic paid-provider calls.
- Exact HTTP/1.1, HTTPS, HTTP/2 and WebSocket combinations are documented in the [compatibility guide](docs/COMPATIBILITY.md) and [protocol guide](docs/PROTOCOLS.md). No arbitrary remote testing, global interception or telemetry.

## Build and test from source

~~~bash
npm ci --ignore-scripts
npm run lint
npm test
npm run typecheck
npm run verify:examples
npm run verify:pack -- --publishable-candidate
npm run verify:consumer -- --publishable-candidate
npm run verify:release # clean committed source required
npm run verify:pnpm-consumer # optional; requires pnpm
~~~

The pack step writes a checked tarball under `artifacts/publishable/` without publishing. To test an unpublished candidate, install it with `npm install --save-dev <path-to-cancel-contract-0.2.0.tgz>` in a separate project. See the [publishing checklist](docs/PUBLISHING.md) in the source repository for release verification. For genuine PostgreSQL integration, follow the disposable database instructions in [POSTGRES.md](docs/POSTGRES.md) and run `npm run test:postgres`.

~~~bash
npm run demo:quickstart
npm run demo:quickstart -- --broken
node examples/provider-status/demo.mjs
node examples/provider-status/demo.mjs --broken
~~~

Correct demos exit 0; deliberately broken demos intentionally exit 1 with CONTRACT_VIOLATION.

## Documentation

- [Developer guide](docs/DEVELOPER-GUIDE.md), [testing walkthrough](docs/TESTING.md)
- [HTTP and SSE/uploads](docs/HTTP-HARNESS.md), [owned URL server](docs/URL-TESTING.md)
- [Real PostgreSQL](docs/POSTGRES.md), [HTTPS/HTTP2/WebSocket](docs/PROTOCOLS.md)
- [Independent status and multiple dependencies](docs/OBSERVATION.md), [OpenAI background response testing](docs/AI-PROVIDER.md)
- [Core semantics](docs/CORE-CONTRACT.md), [compatibility](docs/COMPATIBILITY.md), [roadmap](docs/ROADMAP.md), [changelog](CHANGELOG.md)

MIT license. Feedback and reproducible cases are welcome at [GitHub issues](https://github.com/itsmessc/cancel-contract/issues).
