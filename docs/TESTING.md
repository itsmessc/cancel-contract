# Testing CancelContract

For a first-time setup with complete app and test files, read [Getting started](GETTING-STARTED.md).

This walkthrough works with a local candidate or the npm registry release, without reaching a real external service. See README for tarball creation and [developer guide](DEVELOPER-GUIDE.md) for the JavaScript/TypeScript API.

## What the test actually does

~~~text
test runner -> client GET request -> your disposable app -> synthetic upstream
                                       |
                           actual client disconnect
                                       |
                    independently observe downstream close/release
                                       |
                        evaluate within declared time window
                                       |
                       separate cleanup and readable result
~~~

Imagine a user opens a search page, triggering a slow API call, and leaves midway. The client stopping does not prove that the backend stopped its outgoing work. CancelContract waits until the upstream **actually started**, then does a real disconnect (or a configured deadline) and checks what each explicitly observed operation did before the deadline. A request-owned operation may need to cancel and release. A durable operation can instead be required to complete. Cleanup runs afterwards and cannot fake a successful cancellation.

## 1. Test the source checkout

From the CancelContract source folder:

~~~powershell
npm ci --ignore-scripts
npm run lint
npm test
npm run typecheck
npm run verify:examples
~~~

The source tests include contract validation, a deterministic evaluator, actual HTTP healthy/broken controls, mid-stream/client and server deadlines, durable work, cleanup, isolation and actual Express/Vitest examples. Check test summaries for zero failures. The network tests use only ephemeral 127.0.0.1 listeners and release them at the end; there is no app server to keep running.

## 2. See the important difference yourself

~~~powershell
npm run demo:quickstart
npm run demo:quickstart -- --broken
npm run demo:node
npm run demo:node -- --broken --stream
npm run demo:express
npm run demo:express -- --broken
~~~

Expected healthy behavior:
- The fixture records started.
- The actual local client disconnects after that event.
- The app aborts the downstream request; the fixture independently records cancelled and released in the observation phase.
- PASS, exit 0, all owned resources zero after cleanup.

Expected broken behavior:
- The test's client disconnects, but the app skips propagation.
- The required downstream signal is missing before the deadline.
- CONTRACT_VIOLATION, exit 1. The fixture may only stop during cleanup; those events do not satisfy the contract.
- The intentionally broken command transfers no money, sends no request outside localhost, and is supposed to fail.

On Windows PowerShell, inspect `$LASTEXITCODE` after each command (0 healthy, 1 intentionally broken). Run `npm run verify:examples` for an automated check of those exit expectations.

## 3. Try the actual packed library

~~~powershell
npm run verify:pack -- --publishable-candidate
npm run verify:consumer -- --publishable-candidate
~~~

The first command builds clean runtime JS/declarations and emits an inspected publishable-candidate tarball plus its hashes. The second installs that exact tarball offline into an unrelated temporary npm project, tests public imports, Node HTTP, TypeScript declarations, real Express/Vitest and shipped example exit codes. It subsequently cleans that temporary consumer. No workspace-source link is used.

For an additional isolated pnpm workspace check (requires pnpm on PATH), run `npm run verify:pnpm-consumer`. It packs the package, installs it in separate workspace apps with and without the optional ws peer, and verifies real WSS healthy and broken controls.

For manual installation, use the README's commands in a newly created separate folder, substituting the full path to the candidate tarball on your computer. Generating the tarball does not publish anything; maintainers must approve and publish the exact artifact.

## 4. Test your own app

The recommended path needs only a normal app factory and the route to test. In an existing ESM project, install the packed tarball as a dev dependency, then create a test file:

~~~js
import test from 'node:test';
import { assertCancellation } from 'cancel-contract';
import { createApp } from './app.js';

test('slow search stops on disconnect', async () => {
  await assertCancellation({
    app: url => createApp({ searchUrl: url }),
    path: '/api/search'
  });
});
~~~

Adapt the createApp argument to how the actual app receives its dependency URL. Do not start the app server yourself; CancelContract owns the disposable listeners. Run node --test or your existing test runner. The helper automatically performs a connected positive control then a real disconnect, independently observes the controlled upstream cancellation and release, and fails the test if evidence is missing. For multiple routes, createCancellationTester({ app: url => createApp({ searchUrl: url }) }) returns a reusable function that takes only the route. For a deliberate regression, temporarily remove cancellation forwarding from an isolated test variant. The same test should fail; restore it and confirm it passes.

Use the [developer guide](DEVELOPER-GUIDE.md) for JSON response customization and deadline/stream options. For real database resources, multi-dependency or durable work, use the underlying explicit contract and independent probes (assertHttpContract or assertScenario). A socket close alone is not proof of remote computation or billing cessation.
## 5. Read failures and troubleshoot

| Result | Meaning / next action |
|---|---|
| PASS | Required observation within the bound, successful cleanup |
| CONTRACT_VIOLATION | Required evidence missing/late or a forbidden event occurred; inspect operation ordinal and timeline |
| INVALID_SCENARIO | Missing start/phase/action or incomplete window; fix the test precondition rather than claiming cancellation |
| MISSING_CAPABILITY | A needed signal is not observable; add a supported independent probe or narrow the assertion |
| INFRA_FAILURE | Setup/action/clock/HTTP infrastructure error or timeout; fix fixture/setup |
| CLEANUP_FAILURE | Scope/driver cleanup or observed unexpected callback failure; inspect assessment separately and ensure callbacks/resources settle |

The human report and JSON contain operation ordinals, signal/action enums and monotonic times, not raw bodies, URLs or underlying exceptions. Time normalization is for display only. Increase a bounded observation window only if real expected work needs more time; do not replace a start barrier with a random sleep. The test harness is test-owned local traffic; the dedicated protocol and PostgreSQL adapters cover additional verified cases documented separately. Remote billing or app-owned work without probes is not verified. Review [compatibility](COMPATIBILITY.md) and [transport details](HTTP-HARNESS.md) before extending it.

### Additional verification

Use the source-only PostgreSQL integration test command with an actual disposable test database as specified in [POSTGRES.md](POSTGRES.md). The hosted workflow includes a separate real PostgreSQL service job, so regular HTTP/transport/unit tests require no database. Use [PROTOCOLS.md](PROTOCOLS.md), [URL-TESTING.md](URL-TESTING.md) and [OBSERVATION.md](OBSERVATION.md) for respective fixtures, positive/broken controls and boundaries. Multiple dependency tests require actual starts from every configured operation.
