# Compatibility

CancelContract 0.2 supports the Node 22.x line from 22.24.0 and the Node 24.x line from 24.14.0. Both ESM and CommonJS use the same synchronous ESM module graph through Node's built-in require(esm) support; no separate module build or duplicate class identity. TypeScript 5.9.3 with NodeNext verifies ESM and CommonJS .cts declarations. Older Node/TypeScript releases, Deno, Bun and browser runtimes are not supported or verified.

## Scope

| Capability | Supported combinations |
| --- | --- |
| HTTP/1.1 handler and owned URL | GET/POST/PUT/PATCH/DELETE, bounded headers and full text/binary bodies, pre-headers, stream chunk, actual SSE data event, staged partial upload, disconnect/client deadline and mandatory connected control |
| Multi-dependency HTTP | 2–16 configured independent upstreams, explicit per-route subsets, all HTTP/1.1 phases when every selected dependency has real start/partial evidence |
| PostgreSQL | Real single tracked text statement on dedicated max-one pool, optional explicit BEGIN/COMMIT/ROLLBACK, separate observer, exact SQL cancellation + verified transaction end and reusable lease, pre-headers supported HTTP methods/full body, connected/disconnect/client deadline |
| HTTPS / HTTP2 | Real verified TLS (HTTPS and TLS HTTP2), h2c, stream reset or socket cancellation, pre-headers/stream/SSE/held upload, bounded methods and headers; actual complete event or partial upstream evidence required |
| WebSocket | Local ws:// and wss://, open/message, clean close and optional abrupt terminate, independent downstream work observation; consumer-supplied ws for secure/abrupt modes |
| Provider status | OpenAI background response helper via caller-supplied retrieval, or generic authoritative durable exact operation status; explicitly unknown release can never satisfy required release |

Local tests only, never arbitrary production URLs. The simple APIs create mandatory positive normal-completion controls. Advanced custom policies remain available, including app-controlled server deadlines only in the HTTP/1.1 pre-headers scenario. Owned listener checks, observation and resource release are scoped: no global monkeypatching, automatic paid-provider calls or guarantees about remote computation/billing.

## Dependencies and verification

Core runtime dependencies: zero. `pg` and `ws` are development dependencies used to test optional integrations; consumers provide the driver or WebSocket implementation when needed. The PostgreSQL adapter is structural and does not load pg itself. Secure/abrupt WebSocket mode lazily imports the consumer's ws package only when selected; ws is an optional peer, not a required runtime dependency.

The published 0.1.0 passed nine hosted jobs on Windows/Ubuntu/macOS with Node 22.24.0, 24.14.0 and 24.24.0. Version 0.2 adds the above capabilities and an actual disposable PostgreSQL CI job. Consult the source release verification record and actual Actions results for the exact candidate/platform checks. Audit results are time-specific, not a guarantee of security.
