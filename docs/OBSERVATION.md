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

The required terminal snapshot must be obtained before the declared cancellation bound; a required release must also be independently observed. A missing start, read error, timeout, malformed snapshot or nonmonotonic state is fail-closed, not a pass. A polling job uses monotonic timing, one in-flight read, interruptible waits and bounded lifetime. Cleanup aborts its own reads; a noncooperative caller callback cannot be forcibly terminated. The result timeline records only lifecycle enums and times, not provider request IDs, response bodies, URLs, credentials, or underlying errors.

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

All configured dependencies must actually start, and all must independently
cancel and release after the real disconnect. The connected control proves
each completes normally, using the default JSON response or per-dependency
responses. A single ignored downstream operation fails the test. Supported:
2 to 16 distinct concurrently started HTTP dependencies, pre-headers phase with supported HTTP methods, headers and bounded full request bodies.
Sequential dependencies that cannot start simultaneously, mixed durable-work
policies, and non-HTTP providers require explicit advanced contracts. Each
dependency has a fresh local scope target and separate evidence.
