# Roadmap

## 0.1.0: implemented

- Independent event ledger, bounded observation and cleanup, typed contracts and structured error/timeline.
- Local HTTP/1.1 GET disconnect, timeout and streaming harness.
- Normal-completion positive control, a deliberately broken negative control, and stable classification.
- Simple app-factory setup and route-only tests with isolated fixtures.
- Executable Node/Express examples, source and installed-package tests, zero runtime dependencies.

## Candidate improvements

1. PostgreSQL independent observation adapter: prove a real running query stops and a connection is released, not just an aborted JavaScript promise. Validate against a disposable local database and negative controls.
2. Additional framework and test-runner examples based on actual user feedback.
3. Additional independently observable dependencies, including provider-side evidence when available. A transport close alone cannot establish AI billing or computation cessation.
4. Explore a test-only observation integration for URL-driven testing. Unsupported or missing evidence must be inconclusive, never a fake pass.
5. Expand transport support only with demonstrated demand and reliable tests.

No dates or support guarantees are implied by these plans. Please share real use cases and reproducible issues in the repository.
