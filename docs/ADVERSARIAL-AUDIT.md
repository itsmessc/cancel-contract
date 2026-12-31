# Adversarial audit: 2026-12-31

Scope: the unpublished 0.2.0 candidate, based on commit ce8204a. No production URLs,
real provider calls, or published packages were modified. Tests use disposable
loopback listeners and a dedicated disposable PostgreSQL instance.

## Reproduced and fixed

1. **Forged PASS reports.** A fresh install of the public 0.1.0 release and the candidate both reproduced the issue. A failed run could be shallow-copied and its status
   and assessment changed to PASS; `assertContract` previously accepted the
   copy despite missing cancellation/release evidence. Assertions now accept
   only the original immutable in-process result from a runner. Serialized
   reports remain usable for display and storage, not as execution proof.
2. **Strict pnpm workspaces.** A consumer app could install ws, yet a separately
   located CancelContract package could not resolve it for WSS/abrupt WS tests.
   ws is now an optional peer; HTTP-only installs still work without it. A
   packed, isolated pnpm workspace verifies both peer-present and peer-absent
   apps and actual WSS cooperative and broken controls.
3. **Release verification.** npm ls can represent a missing optional peer as
   an empty object. The packed-consumer check now validates that ws is absent
   rather than misclassifying that entry as an installed dependency.

## Verification

- Windows, Node 22.24.0, 24.14.0 and 24.24.0: 252 source/integration/Vitest checks passed on each version.
- PostgreSQL 18.3: 15 real query and transaction tests passed, including negative
  controls, rollback and backend reuse. The disposable server was stopped.
- 12 simultaneous mixed healthy/broken scenarios verified isolated results and
  zero owned resources after cleanup.
- Packed npm consumer, ESM/CommonJS types and examples, reproducible packing,
  lint, typecheck, example exit codes and npm audit passed.
- Isolated pnpm workspace: real WSS clean-close and abrupt-termination positive
  and negative controls passed, plus an app without the optional peer.

## Limits

These tests do not establish perfection, production correctness, or universal
remote AI billing cessation. An application-provided observer must genuinely
observe the operation it claims to observe. Hosted CI for this audit branch
must run before treating it as equivalent to the previous candidate's matrix.
No npm release is published by these checks.
