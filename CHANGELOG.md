# Changelog

## 0.2.1

- Clarify npm installation and published-version guidance; add a developer pilot guide.
- Keep CI artifact verification working after an npm version is published.
- No runtime behavior changes.

## 0.2.0

- Added a runnable first-use app, positive and broken controls, and documentation drift checks. Clarified controlled HTTP evidence and the limits of database/provider claims.

- Expanded HTTP/1.1 GET/POST/PUT/PATCH/DELETE, bounded headers and full bodies, real SSE events and independently observed incomplete uploads.
- Added shared CommonJS/ESM module identity and installed-consumer declarations.
- Added reusable multi-dependency route and owned local framework URL testing.
- Added real PostgreSQL SQLSTATE/activity/connection-reuse checks and optional explicit transaction COMMIT/ROLLBACK, verified against actual database state, using a consumer-supplied driver.
- Added HTTPS, HTTP/2, WebSocket and WSS client actions, actual TLS verification, clean/abrupt WS closure and bounded HTTP methods/body support for HTTPS/H2.
- Added independently observed durable operation status watcher and OpenAI background-response route helper, including explicit unavailable release. No universal real-provider computation or billing claim.
- Extended complete SSE and held partial-upload verification to HTTPS and HTTP/2, and multi-dependency route subsets.
- Track returned HTTP/protocol handler and response callback promises through cleanup; late failures cannot report PASS. Reject overdue status reads even if the event loop delays the timer.
- Reject copied or fabricated PASS results in assertContract; use reports only for display and storage.
- Declare ws as an optional peer for WSS and abrupt WebSocket tests, including isolated pnpm workspaces.
- New integration tests, docs, CI database fixture, and packed-consumer tests. Existing 0.1.0 route API retains its defaults.

## 0.1.0 (2026-12-30)

- First normal release: simple route-only cancellation checks after one-time app-factory configuration, with automatic connected and cancellation controls.
- Includes explicit advanced contracts, independent observation, structured results, Node/Express examples and TypeScript declarations.
- Supports scoped HTTP/1.1 GET testing only. Database, AI-provider and URL-only downstream observation adapters are not included; see README and roadmap.

## 0.1.0-beta.2 (2026-12-30, release candidate)

- Introduced assertCancellation and createCancellationTester: a one-call test or one-time setup for route-only tests with a normal completion control and real cancellation check, using a standard Node or Express app factory and configurable local upstream.
- Defaults require no custom contract, probes, sockets, timers or lifecycle code. Normal completion and cancellation use separate time allowances. Supports client deadline, streaming and a configurable pre-headers fixture response. The advanced API remains intact.
- Added executable quickstarts and independent consumer tests that catch deliberately broken cancellation; refreshed developer and publication guides.

## 0.1.0-beta.1 (2026-12-30, local candidate, unpublished)

- Hardened runtime HTTP options and prepared scenario validation; immutable snapshots reject unknown/accessor fields before allocating fixtures.
- Await async completion/deadline hooks, fail closed on unexpected handler/response/probe errors and disallow async scope timer callbacks.
- Added bounded scope resource counts, closure-race drain and completed-evidence assertion checks.
- Added testing walkthrough and guarded future publishable-artifact verification mode; current package stays private. No speculative protocol or framework expansions.

## 0.1.0-beta.0 (2026-12-30, local candidate, unpublished)

### Added
- Strict TypeScript contract declarations and runtime parsing; isolated monotonic event ledger and explicit capability checks.
- Real scoped HTTP/1.1 GET harness, upstream fixtures, pre-headers and streaming disconnects, client and server deadlines, connected positive control.
- Request-owned, durable and observe-only policies; independent bounded observation and cleanup with six result categories.
- Runner-independent assertion API and immutable redacted report schema v1, including a separately exported JSON Schema.
- Working plain Node and Express examples, tested node:test and Vitest usage.
- Local Windows/Ubuntu WSL2 compatibility evidence for Node 22.24.0, 24.14.0 and 24.24.0; configured hosted CI matrix.
- Explicit minimal package contents, isolated packed-consumer verification, development lint and release checklist.

### Limitations
- ESM-only beta candidate. Scoped local synthetic fixtures, not production traffic.
- A socket close does not establish remote processing cessation, billing cessation or database cancellation. Application-owned evidence is required.
- No HTTPS, HTTP/2, WebSocket, uploads, framework-wide adapter claims or shared connection pooling.
- Historical beta.0 was a local candidate. See published release notes and CI results for later verification.
