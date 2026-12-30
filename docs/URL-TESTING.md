# URL-driven tests for framework-owned HTTP servers

The ordinary `createCancellationTester` accepts a request handler factory. If your framework constructs its own Node HTTP `Server` and does not export a handler, use `createUrlCancellationTester` instead. It directly tests the real app server (not a facade or reverse proxy).

Configure the test app **once**; then choose each route by local path or by a URL built from the harness-issued base URL:

~~~js
import test from 'node:test';
import { createServer } from 'node:http';
import { createUrlCancellationTester } from 'cancel-contract';
import { createApp } from './app.js';

const check = createUrlCancellationTester({
  async start({ upstreamUrl, listen }) {
    // Supply the test dependency URL exactly as your app normally receives it.
    const app = createApp({ searchUrl: upstreamUrl });
    // Use the actual framework-owned HTTP Server instead if it has one.
    return listen(createServer(app));
  }
});

test('search cancels', () => check('/api/search'));
test('recommendations cancel', () =>
  check(baseUrl => new URL('/api/recommendations', baseUrl)));
~~~

With frameworks that expose a Node HTTP server, prepare the framework before giving the **fresh, not-listening** server to `listen(server)`. For example, if the framework provides `await app.ready()` and `app.server`, await readiness and return `listen(app.server)`. Register any additional resources that **this invocation owns** through `onCleanup(signal => ...)` as they are allocated. Cleanup runs after the client and listeners are closed. Callbacks must honor the signal; extra resources that you allocate are not automatically tracked.
The `start` callback runs twice for every check, first for a connected control and then for cancellation, with distinct app/fixture objects and ephemeral loopback listeners. A URL selector sees the actual connected-control base URL; the selected origin-form route is reused against the separately created cancellation app. An absolute URL returned by the selector must have exactly the issued origin. Paths and queries are validated. Literal arbitrary base URLs, remote hosts, redirects, credentials, fragments, pre-existing listeners, forged targets and reused server objects are rejected. The library cannot safely adopt a deployed endpoint or an unrelated process. Only local HTTP/1.1 requests are supported. GET, POST, PUT, PATCH, DELETE, bounded headers/bodies, pre-headers, stream, SSE and staged upload phases, and disconnect/client-deadline are supported. The SSE phase waits for a complete received data event; a staged upload waits for independently observed partial receipt at the controlled fixture and sends the remaining bytes only for the normal completion control.

The controlled HTTP dependency must **actually start because of the tested route**. Use a fresh app without unrelated startup/background traffic to the fixture, point only the dependency under test at its URL, and let the app perform its ordinary cancellation propagation. The test fails when the dependency is not observed, starts too early, continues working after the client leaves, or fails to release. The connected control must complete normally. Each check owns and closes its own HTTP resources, even on failure, and no private URLs, headers or provider secrets are emitted in reports. The app code itself is trusted test code, not sandboxed: do not point it at production or expensive real services. Handle app/server handler errors normally.

Optional configuration: `withinMs` (500), `controlWithinMs` (at least 1000 by default), `setupTimeoutMs` (10000), `cleanupTimeoutMs` (3000), `barrierTimeoutMs` (up to 1000 by default), `phase` ('pre-headers', 'stream', 'sse' or 'upload'), `action` ('disconnect' or 'client-deadline'), `clientDeadlineMs`, `expectedStatus` (2xx, 200 by default), and `upstreamResponse` (bounded body/content type for a pre-headers or upload normal response). Request options are method, headers, body (text or binary, max 64 KiB), and upload (two non-empty chunks, max 64 KiB total, mutually exclusive with body). Host/framing headers are controlled by the harness and cannot be overridden; see the HTTP harness guide for other request bounds.

## Why a URL alone cannot prove downstream work stopped
Two servers can have identical network behavior toward the caller: both close the HTTP response, but one continues database/AI work in the background. A client cannot distinguish them from that connection alone. The test setup above provides a **controlled upstream that independently observes its own operation**. For the real system, use the advanced contract API with specific, independently verified operation evidence instead of attributing every socket close to every dependency.

## Real AI provider evidence

A synthetic streaming HTTP fixture is useful for testing whether the app propagates cancellation to its outbound request. It does **not** measure remote token generation, billing, or a provider-side computing job.

Only assert a provider-side operation when you actually have a documented, verifiable provider-specific API or telemetry for that operation:

1. Correlate the test's unique provider operation ID and independently confirm it started; record the `started` signal for that operation only.
2. Let the application perform its normal disconnect/deadline cancellation logic. An observer must not itself call cancel during observation to create a passing result.
3. Observe a provider-confirmed terminal cancellation state or event; report `cancelled` only if that evidence identifies the same operation. Report `released` only with independent resource-release evidence; a transport close or accepted cancellation request is not sufficient.
4. Distinguish completion, failure and cancellation. Where the provider cannot expose reliable evidence, declare the relevant capability unavailable through the advanced probe API; an unobservable claim cannot pass.
5. A billing estimate or transport close is not proof billing stopped. Provider-specific authoritative usage or billing evidence is required separately; some providers or operations cannot supply such evidence at all.

Use only authorized disposable/synthetic environments. Do not perform real provider calls simply to infer cancellation. The package has no automatic provider-specific billing or computation adapter and does not claim universal remote-work verification.
