# PostgreSQL cancellation contracts

Use `assertPostgresCancellation` to run a normal connected control and a real HTTP disconnect (or client deadline) against a Node/Express handler that actually executes SQL on a disposable PostgreSQL database.

The library does not install a database driver and never calls `pg_cancel_backend` during observation. Your app is responsible for propagating client cancellation. The test verifies the app's existing behavior, not the harness's ability to cancel the query.

## Setup

Install the driver in your project (unless you already use it):

~~~sh
npm install pg
npm install -D cancel-contract
~~~

Create a dedicated local test database, with a fresh max-one-client pool for each scenario and a separate observing connection. Use a **disposable test database only**, not production, shared staging or real customer data. The independent observer needs PostgreSQL activity visibility for the work connection; the same limited test database user can observe its own sessions. Do not enable broad monitoring permissions in production just for this test.

Per-scenario application resources (such as its own cancellation connection) can be supplied as optional `appContext` from the database factory; the app factory receives that context as its second argument, so parallel route checks do not need shared state.

The app accepts the provided `ObservedPostgresPool`, a structural promise-based subset of node-postgres's client/pool API (`connect()`, then `client.query(text, values?)` and `client.release()`). It exposes the actual backend PID for the app's cancellation implementation. The observed client permits one checked-out lease and one SQL statement per test, with explicit release after the query settles. Internally the actual pg client executes the text through the extended query protocol, which rejects multi-statement SQL even when no parameter values are supplied. It is not a general-purpose pg pool replacement or monkeypatch.

~~~js
import test from 'node:test';
import { Pool, Client } from 'pg';
import { assertPostgresCancellation } from 'cancel-contract';

const connection = {connectionString: process.env.TEST_DATABASE_URL,
                    connectionTimeoutMillis: 2000, query_timeout: 8000};

test('a disconnected search stops SQL and returns its connection', async () => {
  await assertPostgresCancellation({
    path: '/search',
    async database() {
      const pool = new Pool({...connection, max: 1});
      const observer = new Client(connection);
      const cancelClient = new Client(connection);
      try {
        await observer.connect();
        await cancelClient.connect();
        return {
          pool, observer, appContext: cancelClient,
          async close() {
            await Promise.allSettled([pool.end(), observer.end(), cancelClient.end()])
              .then(results => {
                if (results.some(result => result.status === 'rejected')) {
                  throw new Error('Database cleanup failed');
                }
              });
          }
        };
      } catch (error) {
        await Promise.allSettled([pool.end(), observer.end(), cancelClient.end()]);
        throw error;
      }
    },
    app(db, cancellationConnection) {
      return async (req, res) => {
        const client = await db.connect();
        const abort = () => {
          if (!res.writableFinished) {
            // Application-owned cancellation, not the probe.
            // In your application use its actual existing cancellation path.
            void cancellationConnection.query('SELECT pg_cancel_backend($1)',
                                                [client.pid]).catch(() => {});
          }
        };
        res.once('close', abort);
        try {
          await client.query('SELECT pg_sleep($1)', [1.5]);
          if (!res.destroyed) res.writeHead(200).end('ok');
        } catch {
          if (!res.destroyed) res.writeHead(500).end();
        } finally {
          res.removeListener('close', abort);
          client.release();
        }
      };
    },
    withinMs: 1000,
    controlWithinMs: 3000
  });
});
~~~

Alternatively use `createPostgresCancellationTester({database, app, withinMs, controlWithinMs})` once, then call the returned function with each route path. Every assertion still creates fresh connections for each scenario.

A deliberately slow statement makes the start barrier observable; use the same app path and real query for both scenarios. The connected scenario allows the statement to finish. It must complete normally **before** the cancellation case is attempted. Commenting out the app's cancellation logic must fail the cancellation case; forgetting to release the lease must also fail.

## Evidence

- A run-specific SQL comment identifies the exact statement. The observer polls `pg_stat_activity` for that marker and the actual backend process identity (PID plus backend start time) on a separate database session.
- The transport does not disconnect until that exact SQL statement is independently observed active. A query that is too fast to observe, missing visibility or a reused/vanished backend is not accepted as cancellation.
- The driver's actual PostgreSQL query result must indicate normal completion in the connected control or SQLSTATE `57014` (query canceled) in the cancellation test. A JS AbortError alone is not sufficient.
- Cancellation also requires independent activity evidence that the same backend is idle after the observed query; a lost socket or an aborted/open transaction is not accepted as release.
- The app must release the lease. The harness then performs an actual pool checkout of the same backend and successfully executes `SELECT 1`, returning the lease. Pool counters alone never establish release.
- The observer is read-only during the observation window. Test-owned resources may be closed after the window is sealed; that cleanup cannot satisfy missing evidence.
- Reports contain only normalized operation ordinals/events/times, not raw SQL, passwords, connection strings or backend PIDs.

## Options and boundaries

`database(signal)`, `app(pool)` are required; each returns a fresh disposable setup. The factory must respond to abort and release any partially acquired resources. Use a dedicated max-one-client pool and finite connection/query timeouts. `path` defaults to `/`. `withinMs` defaults to 1000ms, `controlWithinMs` to at least 5000ms, `pollMs` to 15ms, setup and cleanup timeouts to 5000ms. `action` defaults to `disconnect`; use `client-deadline` and optional `clientDeadlineMs` for a client timeout. Use optional `method` (GET, POST, PUT, PATCH, DELETE), bounded `headers`, full `body` (string or Uint8Array up to 64 KiB), and successful `expectedStatus` (2xx, default 200). GET cannot carry a body. The database adapter specifically observes pre-headers cancellation after SQL starts; staged partial upload and response streaming are not supported by this helper. All observation windows include polling latency; do not choose a bound shorter than your database can reliably observe.

The current adapter covers one text SQL statement on a single reusable PostgreSQL pool lease over a real local test HTTP request, either in autocommit mode (the default) or the explicit transaction mode described below. It is intentionally conservative: prepared-statement config objects, concurrent/multiple tracked statements, savepoints, nested transactions, intentionally destroyed leases, distributed connections, and arbitrary production URLs need additional explicit evidence. It proves observable SQL cancellation and reuse under the supplied test driver; it cannot prove cancellation of unrelated queries or work outside the supplied observed lease, other databases, arbitrary remote services, or billing.

## Explicit transaction mode

Set `transaction: true` for an application-owned transaction containing **one** tracked statement. The actual application must issue standard `BEGIN`, `COMMIT` and `ROLLBACK` through the observed lease. It must commit in the healthy connected control, roll back if the client disconnects and the query is canceled, then release the lease. The harness never issues a transaction command to rescue the application.

~~~js
await assertPostgresCancellation({
  database, // same fresh disposable pool/independent observer factory shown above
  path: '/search',
  transaction: true,
  app(db, cancellationConnection) {
    return async (req, res) => {
      const client = await db.connect();
      const abort = () => {
        if (!res.writableFinished) {
          void cancellationConnection.query('SELECT pg_cancel_backend($1)', [client.pid]).catch(() => {});
        }
      };
      res.once('close', abort);
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_sleep($1)', [1.5]);
        await client.query('COMMIT');
        if (!res.destroyed) res.writeHead(200).end('ok');
      } catch {
        // This belongs to the application and must actually settle before its release.
        try { await client.query('ROLLBACK'); }
        catch { if (!res.destroyed) res.writeHead(500).end(); }
        if (!res.destroyed && !res.writableEnded) res.writeHead(500).end();
      } finally {
        res.removeListener('close', abort);
        client.release();
      }
    };
  },
  withinMs: 1000,
  controlWithinMs: 3000,
});
~~~

Here operation 1 is the single tracked query and operation 2 is the transaction (the HTTP client is operation 3). Transaction start is independently observed after the real tagged BEGIN on an initially idle backend. The same `xact_start` must be visible during the tracked statement. The query may be canceled while the transaction remains aborted/open; in that case the query's canceled signal alone is not enough. The transaction's terminal evidence requires the application's exact tagged COMMIT or ROLLBACK command, matching PostgreSQL command tag, and independent observation of the same backend idle with `xact_start` null and that command as its latest query. Only then, after application release, can the same-backend checkout and `SELECT 1` establish the query lease's released signal.

A missing rollback, an open/aborted transaction returned to the pool, or a missing lease release fails independently. An implicit ROLLBACK command tag from an attempted COMMIT after cancellation is not accepted as application rollback. Closing the connection after observation cannot rescue any of these failures.

Supported transaction control is deliberately restricted to literal BEGIN, COMMIT and ROLLBACK (case/outer whitespace and optional trailing semicolon are accepted), with one tracked SELECT/WITH/INSERT/UPDATE/DELETE/MERGE/VALUES text statement. Extended query protocol rejects multi-statement text. Isolation clauses, savepoints, nested or multi-statement transactions, stored-procedure transaction control and intentionally discarded connections are not covered. Do not infer rollback of unrelated work from this test. `pool.query` convenience is not intercepted: the test needs the app-owned lease, genuine PID and independently verified reuse; use `pool.connect()`.


## Run integration tests (source checkout)

With a disposable PostgreSQL database named `cancelcontract_test` listening on loopback only, supply its generated test connection URL:

~~~sh
CANCELCONTRACT_DISPOSABLE_PG_URL=postgresql://test:disposable-password@127.0.0.1:55432/cancelcontract_test npm run test:postgres
~~~

On PowerShell use `$env:CANCELCONTRACT_DISPOSABLE_PG_URL = 'postgresql://...'` before running the script. The test suite refuses non-loopback URLs or other database names. Never put credentials in source or logs.

For CI, use a disposable postgres service container on Ubuntu. Example job (pin and review the actual image digest according to your project's supply-chain policy):

~~~yaml
postgres-contract:
  runs-on: ubuntu-latest
  services:
    postgres:
      image: postgres:18.3
      env:
        POSTGRES_USER: cancelcontract
        POSTGRES_PASSWORD: disposable-test-only
        POSTGRES_DB: cancelcontract_test
      ports:
        - 55432:5432
      options: >-
        --health-cmd "pg_isready -U cancelcontract -d cancelcontract_test"
        --health-interval 5s --health-timeout 3s --health-retries 15
  env:
    CANCELCONTRACT_DISPOSABLE_PG_URL: postgresql://cancelcontract:disposable-test-only@127.0.0.1:55432/cancelcontract_test
  steps:
    - uses: actions/checkout@v6
    - uses: actions/setup-node@v6
      with:
        node-version: 24.14.0
    - run: npm ci --ignore-scripts
    - run: npm run test:postgres
~~~

The service database is disposable and the password in this example is exclusively synthetic; do not replace it with production credentials. The Postgres integration suite is separate from ordinary source tests (which require no database).


Verification: fifteen real integration cases passed on Node 24.14.0 (Windows x64 client), pg 8.23.1, PostgreSQL 18.3 in a native Ubuntu WSL2 disposable loopback cluster. Verified successful connected control, genuine cancellation/reuse, client deadline, missing propagation, leaked lease, shared observer rejection, parallel isolation, a full POST JSON body with a 201 normal response, server-level rejection of multi-statement SQL, explicit BEGIN/COMMIT/ROLLBACK and same-backend reuse, ignored cancellation, returned aborted transaction, leaked lease after rollback, wrong transaction end commands, and actual INSERT commit-versus-cancel data-state verification. This is local verification, not a claim of hosted CI results or universal driver compatibility.
