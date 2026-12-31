# Independent status observers

The optional watchOperation helper is for asynchronous providers, queues or work engines that expose an **authoritative, stable status for an exact operation identity**. It does not automatically intercept requests, cancel work or discover billing. The application still owns cancellation; the independent status source reports what actually happened.

A source must distinguish pending, running, cancelled, completed and failed, and separately confirm release when available. Use released: null when the source cannot observe release. A provider whose API exposes only a client connection close or opaque "done" cannot satisfy a cancellation contract. An independently reported terminal cancellation can satisfy a cancellation-only contract, but explicitly unknown release (null) fails any contract requiring release. Never replace an unknown result with cancelled. Polling can miss brief transient transitions: use durable, monotonic provider states, a real observed running state, and a window appropriate for the source. No real provider is integrated or invoked by this package.

~~~ts
import { watchOperation } from 'cancel-contract';

// In the advanced scenario driver's setup (before triggering cancellation):
const observer = watchOperation(context.probe('work'), {
  intervalMs: 50,
  readTimeoutMs: 500,
  async read(signal) {
    // User-supplied function queries the independent source for THIS request ID.
    // It must not trigger cancellation itself.
    // It returns { state: 'pending'|'running'|'cancelled'|'completed'|'failed',
    //              released: boolean|null } from actual evidence.
    return readActualProviderStatus(operationId, signal);
  }
});
await observer.waitForStarted(context.signal);
// During cleanup: await observer.close()
~~~

Declare the observed operation's capabilities as all five signals and choose its required release and normal/cancel policy in defineContract. Use runContract or the advanced transport driver to trigger the actual client action only after the independently observed start. Always close the observer during cleanup, including failed setup.

The required terminal snapshot must be obtained before the declared cancellation bound; a required release must also be independently observed. A missing start, read error, timeout, malformed snapshot or nonmonotonic state is fail-closed, not a pass. A polling job uses monotonic timing, one in-flight read, interruptible waits and bounded lifetime. Read timeouts are also checked by elapsed time after the callback returns, so a blocked event loop cannot turn an overdue read into evidence. Cleanup aborts its own reads; a noncooperative caller callback cannot be forcibly terminated. The result timeline records only lifecycle enums and times, not provider request IDs, response bodies, URLs, credentials, or underlying errors.

**AI services**: If a provider documents a cancellation status and independently exposes resource release, a caller can map those states through this helper. Closing an HTTP client connection, receiving an AbortError, or observing a stopped local stream does not establish that remote generation or billing ceased. Billing requires separate provider-side records with appropriate permissions and timing. Do not run paid remote operations for tests by default; use a disposable synthetic local service unless explicitly testing your provider's owned sandbox.

## Several independent HTTP dependencies

For a route that starts multiple downstream HTTP calls in parallel, configure
the actual app once with distinct controlled URLs:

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

By default all configured dependencies must actually start, and all must independently
cancel and release after the real disconnect. The connected control proves
each completes normally, using the default JSON response or per-dependency
responses. A single ignored downstream operation fails the test. Supported:
2 to 16 distinct configured HTTP dependencies, pre-headers, first response chunk, complete SSE event, or genuine partial upload phases, with disconnect or client-deadline actions. Route checks may select a nonempty subset, as described below.
Sequential dependencies that cannot start simultaneously, mixed durable-work
policies, and non-HTTP providers require explicit advanced contracts. Each
dependency has a fresh local scope target and separate evidence.


### Route-specific dependencies

The original check('/api/search') form continues to require **all** configured
dependencies. If your app has routes that intentionally start different
subsets, explicitly select each route's expected work:

~~~ts
await check({ path: '/api/search', dependencies: ['search'] });
await check({ path: '/api/all', dependencies: ['search', 'recommendations'] });
~~~

Each selection must contain 1 to 16 unique identifiers from the factory's
configured list. The app receives fresh distinct test-owned local URLs for
every configured dependency, in the same configured order: selected
dependencies use observation fixtures; unselected ones use guarded endpoints.
An accidental request to an unselected endpoint gets HTTP 409 and marks the
whole scenario failed even if the app ignores the response. This is a
fail-closed harness/cleanup finding, not cancellation evidence: it means the
explicit route declaration was inconsistent with actual work. There is no
fallback to a production dependency. The report's operation ordinals follow
the **selected list order** (then the actual HTTP client). A missing selected
dependency still fails the connected control; never omit work only to make a
test pass.

### Streaming, deadlines and partial uploads

~~~ts
const checkEvents = createMultiCancellationTester({
  dependencies: ['search', 'recommendations'],
  app: urls => createStreamingApp(urls),
  phase: 'sse',
  action: 'client-deadline',
  clientDeadlineMs: 50
});
await checkEvents('/api/events');
~~~

In a stream or SSE test all selected upstream fixtures must start, and the
client must receive a real chunk or complete data-bearing SSE event before
the actual disconnect/deadline. The app must keep the selected operations
active until action. The connected control releases all fixtures for normal
completion; ignoring just one cancelled dependency is a violation. All selected fixtures use the same phase; use the advanced API when a route mixes independent fixture phases. For these
streaming phases the fixture supplies its own data/event framing: custom
responses are not permitted. Request method, headers, bounded body and
expected 2xx status can still be configured.

~~~ts
const checkUpload = createMultiCancellationTester({
  dependencies: ['search', 'recommendations'],
  app: urls => createUploadFanoutApp(urls),
  method: 'POST',
  phase: 'upload',
  headers: { 'Content-Type': 'application/octet-stream' },
  upload: { first: Uint8Array.of(1, 2), rest: Uint8Array.of(3, 4) }
});
await checkUpload('/api/upload');
~~~

This deliberately sends only the first bytes while retaining the remaining
body. Each selected fixture must independently receive partial request bytes
and remain incomplete through the trigger. The connected control sends the
rest and finishes normally; the disconnect/deadline never sends it.
Topologies that buffer or complete any selected outgoing request before
partial receipt cannot satisfy this test and fail setup/action rather than
claiming a false pass. Use pre-headers or an explicit advanced contract for
such an app; multi upload does not model sequential work. The fixture payloads
remain bounded and entirely test-owned, not real uploaded files or provider
operations. As before, proving transport cancellation does not establish
remote computation or billing cessation.
