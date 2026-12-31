# CancelContract

**Test whether your backend stops its downstream request when the client leaves.**

Imagine a user opens search, then closes the page. The browser stops waiting, but
your server might still be calling another service. CancelContract starts a
local test app and a controlled upstream, waits until work actually starts,
disconnects the client, and checks the upstream's observed cancellation and
release. It also runs a normal connected request first, so a broken route
cannot pass just because nothing started.

This is a **test dependency**, not cancellation middleware. It does not fix
your app, call production URLs, or automatically prove that a database query
or AI provider stopped. Use the dedicated adapters or independent probes for
those claims.

## Start here

Requires Node 22.24+ (22.x) or 24.14+ (24.x).

~~~bash
npm install --save-dev cancel-contract@0.2.0
~~~

Version 0.2.0 is published on [npm](https://www.npmjs.com/package/cancel-contract).
Follow the [complete getting-started guide](docs/GETTING-STARTED.md) for a
runnable example and a deliberately broken control.

Your app must accept a configurable downstream URL and return a Node HTTP
handler or Express app **without calling listen()**. The test supplies a
temporary URL; your app remains responsible for aborting its outgoing request.

For example, in app.test.mjs:

~~~js
import test from 'node:test';
import { createCancellationTester } from 'cancel-contract';
import { createApp } from './app.mjs';

const check = createCancellationTester({
  app: searchUrl => createApp({ searchUrl })
});

test('search cancels when the client leaves', () => check('/api/search'));
~~~

The [getting-started guide](docs/GETTING-STARTED.md) includes the complete
app.mjs and runnable tests, including a deliberately broken version. The same
files ship as [app.mjs](examples/getting-started/app.mjs) and [app.test.mjs](examples/getting-started/app.test.mjs). Run your test with:

~~~bash
node --test app.test.mjs
~~~

A pass means the connected request completed and the controlled upstream
cancelled and released after the disconnect. A failed contract throws
ContractAssertionError with a redacted timeline; invalid options can throw TypeError. Do not use a production
service as the test dependency.

## Choose a test

| Need | API and guide |
| --- | --- |
| One HTTP route | createCancellationTester / assertCancellation, [start here](docs/GETTING-STARTED.md) |
| POST, deadlines, SSE, partial uploads | HTTP options in the [developer guide](docs/DEVELOPER-GUIDE.md) |
| Several concurrent HTTP dependencies | createMultiCancellationTester, [multi-dependency guide](docs/OBSERVATION.md) |
| Framework-owned local server | createUrlCancellationTester, [URL guide](docs/URL-TESTING.md) |
| Real PostgreSQL query or transaction | createPostgresCancellationTester / assertPostgresCancellation, [PostgreSQL guide](docs/POSTGRES.md) |
| HTTPS, HTTP/2, WS or WSS | createProtocolCancellationTester / assertProtocolCancellation, [protocol guide](docs/PROTOCOLS.md) |
| OpenAI background response status | createOpenAIBackgroundCancellationTester, [provider guide](docs/AI-PROVIDER.md) |
| Other independently observable work | watchOperation or explicit contracts, [core guide](docs/CORE-CONTRACT.md) |

PostgreSQL requires a dedicated disposable database and a separate observer.
Secure/abrupt WebSocket tests require the optional ws peer. Provider tests
can incur costs if your own app calls a real provider; no provider calls are
made automatically. See the linked guides for setup and limits.

## Run the source examples

~~~bash
npm ci --ignore-scripts
npm run verify:docs
npm run demo:beginner
npm run demo:beginner -- --broken
npm test
~~~

The healthy demo exits 0 with PASS. The broken demo exits 1 with
CONTRACT_VIOLATION on purpose. For a clean packed install and release checks,
see [testing](docs/TESTING.md) and the [publishing checklist](docs/PUBLISHING.md).
The latter uses a dry run unless a maintainer explicitly publishes.

## Boundaries

The simple test verifies the lifecycle of the controlled HTTP upstream, not
arbitrary invisible work behind a URL. A closed socket does not prove remote
AI computation or billing stopped. Use independent database/provider
evidence when needed. All harness listeners are local and disposable; your
application must not be configured with production credentials or services.
The library cannot forcibly stop arbitrary JavaScript or unreturned
background work.

[Compatibility](docs/COMPATIBILITY.md) · [Developer API](docs/DEVELOPER-GUIDE.md) ·
[Roadmap](docs/ROADMAP.md) · [Pilot guide](https://github.com/itsmessc/cancel-contract/blob/main/docs/PILOT.md) · [Changelog](CHANGELOG.md) ·
[GitHub issues](https://github.com/itsmessc/cancel-contract/issues)

MIT license.
