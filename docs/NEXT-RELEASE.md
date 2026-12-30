# CancelContract 0.2 development plan

The published 0.1.0 package remains immutable. The next release branch expands real capability without making unsupported claims; publication is a separate decision after integration tests and review.

| Milestone | Scope | Acceptance |
|---|---|---|
| M7 - HTTP and runtime compatibility | Methods, bounded request bodies, streaming/upload evidence, CommonJS | Actual healthy and intentionally broken tests, CJS/ESM identity and packed declarations |
| M8 - PostgreSQL | Disposable PostgreSQL fixture; exact active query and independent terminal/release observation | Actual server-side positive and negative controls; no probe-triggered cancellation before sealing evidence |
| M9 - Protocols | HTTPS, HTTP/2, WebSocket; transport-specific cancellation evidence | Real test-owned protocol interactions; TLS verified; no false remote computation claim |
| M10 - URL-driven and provider observation | One-time local fixture/app setup, scoped URL checks, independent durable status reader | Wrong target or unknown evidence fails closed, proper cleanup |
| M11 - Integration and release | Reconcile exports/schema, existing and new tests, actual tarball and docs, CI | Backward compatible 0.1.0 usage, no runtime dependency bloat, no secrets, no claims beyond tested evidence |

## Non-negotiable boundaries

- A transport connection's closure alone cannot prove a real database or AI provider stopped work. Independent observations, durable identity, explicit unsupported states.
- For provider billing, require a documented authoritative provider record. A universal billing guarantee is impossible.
- No arbitrary production URL testing. Test-owned local apps and disposable fixtures, intentional operations only.
- Keep existing route-only helper simple, all new transports and advanced providers opt-in. No monkeypatching or implicit paid network calls.
## Local integration status

All five milestones implemented within the documented scopes. 211 source + 8 genuine PostgreSQL + 25 clean packed-consumer tests = 244 passed. See VERIFICATION-0.2.0.md for the exact source, artifact, fallback readiness and audit evidence. Hosted 0.2.0 CI and public npm publication are distinct steps.

## Final parity and independent provider fixes

Completed secure HTTPS/HTTP2 complete SSE and held-upload barriers, multi-dependency phase parity and explicit guarded route subsets, one-transaction PostgreSQL rollback verification and OpenAI background response state testing (no paid calls). Final local integrated suite: 291/291. The release scope intentionally excludes unobservable remote computation or billing, arbitrary production targets and unsupported database-driver/topology combinations. No remaining known failure within the verified scope.
