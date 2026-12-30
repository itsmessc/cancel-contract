import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { Probe } from './core/types.js';
import { defineContract } from './core/contract.js';
import type { HttpHandler } from './http/scope.js';
import type { HttpContractResult } from './http/run.js';
import { assertHttpContract } from './assert.js';
import type { PassedResult } from './assert.js';
import { dataFields, validatePath } from './http/config.js';
import { normalizeRequestFields } from './http/request.js';
import type { HttpRequestOptions } from './http/request.js';
import { abortable, deferred } from './http/wait.js';

/** Structural subset of pg's promise API. No driver is loaded by CancelContract. */
export interface PostgresQueryResult { readonly rows: readonly unknown[]; readonly command?: string; }
export interface PostgresQueryClient {
  query(text: string, values?: unknown[]): Promise<PostgresQueryResult>;
}
export interface PostgresPoolClient extends PostgresQueryClient {
  query(text: string, values?: unknown[]): Promise<PostgresQueryResult>;
  /** pg's extended mode rejects multiple SQL statements, including when no values are bound. */
  query(config: {text: string; queryMode: 'extended'; values?: unknown[]}): Promise<PostgresQueryResult>;
  release(destroy?: boolean): void;
}
export interface PostgresPool {
  connect(): Promise<PostgresPoolClient>;
  readonly totalCount: number;
  readonly idleCount: number;
  readonly waitingCount: number;
}
/** A fresh, dedicated test pool (max 1) and a different observer connection. */
export interface PostgresTestDatabase<ApplicationContext = undefined> {
  readonly pool: PostgresPool;
  readonly observer: PostgresQueryClient;
  /** Optional opaque per-scenario application resources, never the observer itself. */
  readonly appContext?: ApplicationContext;
  close(): Promise<void>;
}
export interface ObservedPostgresClient extends PostgresQueryClient {
  /** Actual PostgreSQL backend PID, available for the app's own cancellation mechanism. */
  readonly pid: number;
  /** Release the lease after the application's query has settled. */
  release(): void;
}
export interface ObservedPostgresPool {
  connect(): Promise<ObservedPostgresClient>;
}
export interface PostgresCancellationOptions<ApplicationContext = undefined> extends Omit<HttpRequestOptions,'upload'> {
  /** Fresh disposable database connections for each scenario; never use production. */
  database(signal: AbortSignal): PostgresTestDatabase<ApplicationContext> | Promise<PostgresTestDatabase<ApplicationContext>>;
  /** Actual application handler, wired to the single-query test pool. */
  app(pool: ObservedPostgresPool, context: ApplicationContext | undefined): HttpHandler | Promise<HttpHandler>;
  path?: string;
  /** Connected control must return this successful status, default 200. */
  expectedStatus?: number;
  /** Require app-owned BEGIN, one statement and COMMIT/ROLLBACK with observed closure. */
  transaction?: boolean;
  withinMs?: number;
  controlWithinMs?: number;
  pollMs?: number;
  setupTimeoutMs?: number;
  cleanupTimeoutMs?: number;
  action?: 'disconnect' | 'client-deadline';
  clientDeadlineMs?: number;
}
export interface PostgresCancellationVerification {
  readonly connected: PassedResult<HttpContractResult>;
  readonly cancellation: PassedResult<HttpContractResult>;
}

export type PostgresCancellationTester = (path: string) => Promise<PostgresCancellationVerification>;
const POSTGRES_DEFAULT_FIELDS = ['database','app','withinMs','controlWithinMs','pollMs','setupTimeoutMs','cleanupTimeoutMs','action','clientDeadlineMs','method','headers','body','expectedStatus','transaction'] as const;
const SIGNALS = ['started','cancelled','completed','failed','released'] as const;
const IDENTITY_SQL = "SELECT pg_backend_pid() AS pid, extract(epoch from backend_start)::text AS backend_start FROM pg_stat_activity WHERE pid = pg_backend_pid()";
const OBSERVE_SQL = "SELECT state, extract(epoch from xact_start)::text AS xact_start, (left(query, length($3::text)) = $3::text) AS matching, (left(query, length($4::text)) = $4::text) AS end_matching FROM pg_stat_activity WHERE pid = $1 AND extract(epoch from backend_start)::text = $2 AND datname = current_database()";

interface Identity { readonly pid: number; readonly started: string; }
type Terminal = 'completed' | 'cancelled' | 'failed';

function row(result: PostgresQueryResult): Record<string, unknown> {
  if (!Array.isArray(result.rows) || result.rows.length !== 1) throw new Error('Expected one observation row');
  const r: unknown = result.rows[0];
  if (r === null || typeof r !== 'object' || Array.isArray(r)) throw new Error('Invalid observation row');
  return r as Record<string,unknown>;
}
async function identity(client: PostgresQueryClient): Promise<Identity> {
  const r = row(await client.query(IDENTITY_SQL));
  if (typeof r.pid !== 'number' || !Number.isSafeInteger(r.pid) || r.pid < 1 ||
      typeof r.backend_start !== 'string' || !r.backend_start) throw new Error('Postgres backend identity unavailable');
  return { pid: r.pid, started: r.backend_start };
}
const same = (a: Identity, b: Identity) => a.pid === b.pid && a.started === b.started;
function terminalFrom(error: unknown): Terminal {
  // PostgreSQL's query-canceled SQLSTATE; arbitrary AbortError or socket closure is insufficient.
  return error !== null && typeof error === 'object' && 'code' in error && error.code === '57014' ? 'cancelled' : 'failed';
}

function observe(pool: PostgresPool, observer: PostgresQueryClient, observerIdentity: Identity, probe: Probe, pollMs: number, txProbe?: Probe) {
  const token = randomBytes(16).toString('hex');
  const marker = '/* cancel-contract:' + token + ' */ ';
  const beginMarker = '/* cancel-contract-begin:' + token + ' */ ';
  const endMarker = '/* cancel-contract-end:' + token + ' */ ';
  const started = deferred<boolean>();
  const controller = new AbortController();
  let client: PostgresPoolClient | undefined;
  let workIdentity: Identity | undefined;
  let watcher: Promise<void> | undefined;
  let acquiring = false;
  let issued = false;
  let terminal: Terminal | undefined;
  let released = false;
  let closed = false;
  let hasStarted = false;
  let queryTerminalEmitted = false;
  let transaction: 'none' | 'beginning' | 'open' | 'ending' | 'ended' | 'failed' = 'none';
  let transactionStarted: string | undefined;
  let endCommand: 'COMMIT' | 'ROLLBACK' | undefined;

  const unavailable = () => {
    if (closed) return;
    for (const name of SIGNALS) {
      probe.unavailable(name);
      txProbe?.unavailable(name);
    }
    started.resolve(false);
  };
  const invalid = () => {
    if (!closed) {
      probe.emit('failed');
      txProbe?.emit('failed');
      started.resolve(false);
    }
    return new Error('Invalid PostgreSQL application lease or transaction sequence');
  };
  async function activity(queryMarker: string) {
    const observed = row(await observer.query(OBSERVE_SQL,
      [workIdentity!.pid, workIdentity!.started, queryMarker, endMarker]));
    if (typeof observed.state !== 'string' || observed.state === 'disabled' ||
        typeof observed.matching !== 'boolean' || typeof observed.end_matching !== 'boolean' ||
        (observed.xact_start !== null && typeof observed.xact_start !== 'string')) {
      throw new Error('PostgreSQL activity visibility unavailable');
    }
    return observed as { state: string; matching: boolean; end_matching: boolean; xact_start: string | null };
  }
  async function verifyReuse() {
    // Never start competing work until the app explicitly returned its lease.
    while (!released && !closed) await delay(pollMs, undefined, { signal: controller.signal });
    if (closed) return;
    if (pool.totalCount !== 1 || pool.idleCount !== 1 || pool.waitingCount !== 0) { unavailable(); return; }
    const reused = await pool.connect();
    let healthyReuse = false;
    try {
      if (closed) return;
      const actual = await identity(reused);
      if (!same(actual, workIdentity!)) { unavailable(); return; }
      const actualResult = row(await reused.query('SELECT 1 AS ready'));
      if (actualResult.ready !== 1) { unavailable(); return; }
      healthyReuse = true;
    } finally { reused.release(!healthyReuse); }
    if (!closed && healthyReuse && pool.idleCount === 1 && pool.waitingCount === 0) {
      probe.emit('released');
    } else if (!closed) unavailable();
  }
  function markQueryTerminal() {
    if (!queryTerminalEmitted && terminal !== undefined) {
      queryTerminalEmitted = true;
      probe.emit(terminal);
    }
  }
  async function watch() {
    try {
      while (!closed && !controller.signal.aborted) {
        const observed = await activity(marker);
        if (closed) return;
        const active = observed.state === 'active' && observed.matching;
        if (active) {
          // An explicit transaction must be the very transaction we observed after BEGIN.
          if (txProbe && observed.xact_start !== transactionStarted) { unavailable(); return; }
          if (!hasStarted) {
            hasStarted = true;
            probe.emit('started');
            started.resolve(true);
          }
        }
        if (terminal === 'failed') { markQueryTerminal(); started.resolve(false); return; }
        if (transaction === 'failed') return; // failed command already recorded independently of cleanup
        if (!hasStarted && terminal !== undefined && !active) {
          unavailable(); return;
        }
        if (hasStarted && terminal !== undefined && !active) {
          if (!txProbe) {
            if (observed.state !== 'idle') { unavailable(); return; }
            markQueryTerminal();
            await verifyReuse();
            return;
          }
          // The observed statement can be over while the transaction remains open or aborted.
          // This is genuine SQL terminal evidence, not evidence that the lease is reusable.
          const open = observed.matching && (
            (observed.state === 'idle in transaction' && observed.xact_start === transactionStarted) ||
            (observed.state === 'idle in transaction (aborted)' &&
              (observed.xact_start === null || observed.xact_start === transactionStarted))
          );
          const ending = endCommand !== undefined && observed.end_matching &&
            (observed.state === 'active' || observed.state === 'idle');
          if (!open && !ending) { unavailable(); return; }
          markQueryTerminal();
          if (ending && transaction === 'ended' && observed.state === 'idle' && observed.xact_start === null) {
            // The application executed the exact tagged transaction command, PostgreSQL sent its
            // matching command tag, and the separate observer saw an idle backend with no transaction.
            txProbe.emit(endCommand === 'COMMIT' ? 'completed' : 'cancelled');
            await verifyReuse();
            return;
          }
        } else if (hasStarted && !active && observed.state === 'active' && !observed.end_matching) {
          unavailable(); return;
        }
        await delay(pollMs, undefined, { signal: controller.signal });
      }
    } catch { if (!closed) unavailable(); }
  }
  const observedPool: ObservedPostgresPool = Object.freeze({
    async connect() {
      if (closed || acquiring || client) throw invalid();
      acquiring = true;
      const acquired = await pool.connect();
      if (closed) { acquired.release(true); throw new Error('Postgres observation closed'); }
      client = acquired;
      try {
        if (pool.totalCount !== 1 || pool.idleCount !== 0 || pool.waitingCount !== 0) throw new Error('Expected dedicated single-client pool');
        workIdentity = await identity(acquired);
        if (same(workIdentity, observerIdentity)) throw new Error('Independent observer connection required');
        if (closed) throw new Error('Postgres observation closed');
        if (txProbe) {
          const initial = await activity(beginMarker);
          if (initial.state !== 'idle' || initial.xact_start !== null || closed) throw new Error('Initial transaction state unavailable');
        }
      } catch (error) { unavailable(); throw error; }
      const lease: ObservedPostgresClient = Object.freeze({
        pid: workIdentity.pid,
        async query(text: string, values?: unknown[]) {
          if (closed || released || typeof text !== 'string' || !text.trim() || text.includes('\0')) throw invalid();
          const command = text.trim().replace(/;$/, '').trim().toUpperCase();
          if (command === 'BEGIN') {
            if (!txProbe || transaction !== 'none' || issued || (values !== undefined && values.length !== 0)) throw invalid();
            transaction = 'beginning';
            let result: PostgresQueryResult;
            try {
              result = await acquired.query({text:beginMarker+'BEGIN',queryMode:'extended'});
              if (result.command !== 'BEGIN') throw new Error('BEGIN command tag unavailable');
              const begun = await activity(beginMarker);
              if (!begun.matching || begun.state !== 'idle in transaction' || begun.xact_start === null || closed) {
                throw new Error('BEGIN transaction not independently observed');
              }
              transactionStarted = begun.xact_start;
              transaction = 'open';
              txProbe.emit('started');
              return result;
            } catch (error) { transaction = 'failed'; unavailable(); throw error; }
          }
          if (command === 'COMMIT' || command === 'ROLLBACK') {
            if (!txProbe || transaction !== 'open' || terminal === undefined ||
                (values !== undefined && values.length !== 0)) throw invalid();
            transaction = 'ending';
            endCommand = command;
            try {
              const result = await acquired.query({text:endMarker+command,queryMode:'extended'});
              // A COMMIT in a failed transaction can return ROLLBACK. It is not an app rollback.
              if (result.command !== command) throw new Error('Unexpected transaction command tag');
              transaction = 'ended';
              return result;
            } catch (error) {
              transaction = 'failed';
              if (!closed) txProbe.emit('failed');
              throw error;
            }
          }
          if (issued || (txProbe && (transaction !== 'open' || !/^\s*(?:SELECT|WITH|INSERT|UPDATE|DELETE|MERGE|VALUES)\b/i.test(text)))) {
            throw invalid();
          }
          issued = true;
          watcher = watch();
          try {
            const result = await acquired.query({text: marker + text,queryMode:'extended',...(values===undefined?{}:{values})});
            terminal = 'completed';
            return result;
          } catch (error) {
            terminal = terminalFrom(error);
            throw error;
          }
        },
        release() {
          if (closed) return;
          if (released || terminal === undefined || transaction === 'ending' || transaction === 'beginning') throw invalid();
          // A buggy app may actually return an aborted transaction to the pool. We do not repair it.
          // The independent observer must prove the application ended the transaction before reuse.
          acquired.release();
          released = true;
        },
      });
      return lease;
    }
  });
  return {
    pool: observedPool,
    async waitForStarted(signal: AbortSignal) {
      if (!await abortable(started.promise, signal)) throw new Error('Postgres start not observed');
    },
    async close() {
      closed = true;
      controller.abort();
      started.resolve(false);
      // Cleanup is after the observation window. Closing an open transaction is not proof of rollback.
      if (client && !released) { client.release(true); released = true; }
      await watcher;
    }
  };
}
function bound(value: unknown, label: string, fallback: number): number {
  const n = value === undefined ? fallback : value;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > 60_000) throw new TypeError('Invalid '+label);
  return n;
}
function normalized<ApplicationContext>(input: unknown) {
  const o = dataFields(input,[...POSTGRES_DEFAULT_FIELDS,'path'],'Postgres cancellation options');
  if (typeof o.database !== 'function' || typeof o.app !== 'function') throw new TypeError('Postgres database and app factories required');
  const path = o.path === undefined ? '/' : o.path;
  validatePath(path);
  const request = normalizeRequestFields(o);
  const status = o.expectedStatus;
  if (o.transaction!==undefined && typeof o.transaction!=='boolean') throw new TypeError('Invalid Postgres transaction mode');
  const transaction=o.transaction===true;
  if (status!==undefined && (typeof status!=='number'||!Number.isInteger(status)||status<200||status>299)) throw new TypeError('Invalid expected status');
  const withinMs = bound(o.withinMs,'cancellation window',1000);
  const controlWithinMs = bound(o.controlWithinMs,'control window',Math.max(5000,withinMs));
  const pollMs = bound(o.pollMs,'Postgres poll interval',15);
  if (pollMs >= withinMs || pollMs >= controlWithinMs) throw new TypeError('Postgres poll interval must fit both observation windows');
  const setupTimeoutMs = bound(o.setupTimeoutMs,'setup timeout',5000);
  const cleanupTimeoutMs = bound(o.cleanupTimeoutMs,'cleanup timeout',5000);
  const action = o.action === undefined ? 'disconnect' : o.action;
  if (action !== 'disconnect' && action !== 'client-deadline') throw new TypeError('Invalid Postgres cancellation action');
  if (o.clientDeadlineMs !== undefined && action !== 'client-deadline') throw new TypeError('Unexpected client deadline');
  const clientDeadlineMs = o.clientDeadlineMs === undefined ? undefined : bound(o.clientDeadlineMs,'client deadline',25);
  if (clientDeadlineMs !== undefined && clientDeadlineMs >= 1500) throw new TypeError('Client deadline must fit action bound');
  return Object.freeze({database:o.database as PostgresCancellationOptions<ApplicationContext>['database'],app:o.app as PostgresCancellationOptions<ApplicationContext>['app'],
    path,withinMs,controlWithinMs,pollMs,setupTimeoutMs,cleanupTimeoutMs,action,clientDeadlineMs,request,status,transaction} as const);
}

/** Runs connected control and real HTTP cancellation, independently observing a genuine PostgreSQL statement. */
export async function assertPostgresCancellation<ApplicationContext = undefined>(input: PostgresCancellationOptions<ApplicationContext>): Promise<PostgresCancellationVerification> {
  return verifyPostgres(normalized<ApplicationContext>(input));
}

/** Configure fresh disposable database and app factories once, then check routes individually. */
export function createPostgresCancellationTester<ApplicationContext = undefined>(defaults: Omit<PostgresCancellationOptions<ApplicationContext>,'path'>): PostgresCancellationTester {
  const o = normalized<ApplicationContext>(dataFields(defaults,POSTGRES_DEFAULT_FIELDS,'Postgres cancellation tester defaults'));
  return async path => { validatePath(path); return verifyPostgres(Object.freeze({...o,path})); };
}

async function verifyPostgres<ApplicationContext>(o: ReturnType<typeof normalized<ApplicationContext>>): Promise<PostgresCancellationVerification> {
  const run = async (connected: boolean) => {
    const contract = defineContract({
      action: connected ? 'connected' : o.action,
      withinMs: connected ? o.controlWithinMs : o.withinMs,
      setupTimeoutMs: o.setupTimeoutMs, cleanupTimeoutMs: o.cleanupTimeoutMs,
      barriers:o.transaction?['postgres','postgresTransaction']:['postgres'],
      operations:[{id:'postgres',policy:connected?'should-complete':'should-cancel',capabilities:SIGNALS,required:['released']},
        ...(o.transaction?[{id:'postgresTransaction',policy:connected?'should-complete' as const:'should-cancel' as const,capabilities:SIGNALS}]:[])]
    });
    let database: PostgresTestDatabase<ApplicationContext> | undefined;
    let monitor: ReturnType<typeof observe> | undefined;
    return assertHttpContract(contract,{
      phase:'pre-headers',path:o.path,...o.request,...(o.status===undefined?{}:{expectedStatus:o.status}),
      ...(!connected&&o.clientDeadlineMs!==undefined?{clientDeadlineMs:o.clientDeadlineMs}:{}),
      async prepare({scope,signal,probe}) {
        const fresh = await o.database(signal);
        if (signal.aborted) { await fresh.close(); throw new Error('Postgres setup aborted'); }
        database = fresh;
        const independent = await identity(database.observer);
        if (signal.aborted) throw new Error('Postgres setup aborted');
        monitor = observe(database.pool,database.observer,independent,probe('postgres'),o.pollMs,o.transaction?probe('postgresTransaction'):undefined);
        const app = await o.app(monitor.pool,database.appContext);
        const target = await scope.listen(app);
        return {target,waitForStarted:s=>monitor!.waitForStarted(s),...(connected?{complete:()=>{ /* let actual SQL complete */ }}:{})};
      },
      async cleanup() {
        // Closing the driver and observer after the observation window may unblock pending calls.
        // Both failures are surfaced as CLEANUP_FAILURE, never reported as evidence.
        const settled = await Promise.allSettled([
          Promise.resolve().then(()=>monitor?.close()),
          Promise.resolve().then(()=>database?.close()),
        ]);
        if (settled.some(s=>s.status==='rejected')) throw new Error('Postgres cleanup failed');
      }
    });
  };
  const connected = await run(true);
  const cancellation = await run(false);
  return Object.freeze({connected,cancellation});
}
