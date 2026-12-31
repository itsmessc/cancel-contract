import { setTimeout as delay } from 'node:timers/promises';
import { defineContract, requireContract } from '../core/contract.js';
import { InvalidScenarioError, runContract } from '../core/run.js';
import { markCompleted } from '../core/completed.js';
import type { Contract, ContractResult, Probe } from '../core/types.js';
import type { HttpPhase } from '../fixtures/stalled.js';
import { HttpScope } from './scope.js';
import type { HttpResources, LoopbackTarget } from './scope.js';
import type { HttpExchange } from './exchange.js';
import type { HttpRequestOptions } from './request.js';
import { abortable, deferred } from './wait.js';
import { normalizeHttpOptions, normalizePrepared } from './config.js';

const CLIENT_ID = 'httpClient';
export interface HttpSetupContext {
  readonly scope: HttpScope;
  readonly signal: AbortSignal;
  probe(id: string): Probe;
}
export interface PreparedHttpScenario {
  readonly target: LoopbackTarget;
  /** Must observe real dependency start, not merely client dispatch. */
  waitForStarted(signal: AbortSignal): Promise<void>;
  /** Upload only: independent observation of a partially received body. */
  waitForUpload?(signal: AbortSignal):Promise<void>;
  /** Normal connected positive control. Trigger actual completion. */
  complete?(): void | Promise<void>;
  /** Arm an application-owned deadline; call markDeadline at its actual source. */
  armServerDeadline?(markDeadline: () => boolean, signal: AbortSignal): void | Promise<void>;
}
export interface HttpScenarioOptions extends HttpRequestOptions {
  readonly phase: HttpPhase;
  readonly path?: string;
  readonly barrierTimeoutMs?: number;
  readonly clientDeadlineMs?: number;
  readonly expectedStatus?: number;
  prepare(context: HttpSetupContext): PreparedHttpScenario | Promise<PreparedHttpScenario>;
  cleanup?(signal: AbortSignal): void | Promise<void>;
}
export interface HttpContractResult extends ContractResult {
  readonly transport: {
    readonly phase: HttpPhase;
    readonly clientOperation: number;
    readonly statusCode: number | null;
    readonly chunksSeen: number;
    readonly cleanupResources: HttpResources;
  };
}
function bound(n: number, name: string): number {
  if (!Number.isInteger(n) || n < 1 || n > 60_000) throw new TypeError('Invalid ' + name);
  return n;
}

/** Real HTTP/1.1 loopback scenario integrated with the M1 contract evaluator. */
export async function runHttpContract(contract: Contract, input: HttpScenarioOptions): Promise<HttpContractResult> {
  requireContract(contract);
  const options = normalizeHttpOptions(input);
  if (contract.action === 'server-deadline' && options.phase !== 'pre-headers') throw new TypeError('Server deadline requires pre-headers phase');
  if (contract.operations.some(op => op.id === CLIENT_ID) || contract.operations.length >= 64) throw new TypeError('Reserved client ID or operation limit');
  if (contract.action !== 'client-deadline' && options.clientDeadlineMs !== undefined) throw new TypeError('Unexpected client deadline');
  const deadlineMs = bound(options.clientDeadlineMs ?? 25, 'client deadline');
  if (contract.action === 'client-deadline' && deadlineMs >= contract.actionTimeoutMs) throw new TypeError('Client deadline must fit action bound');
  const barrierMs = bound(options.barrierTimeoutMs ?? Math.max(1, Math.floor(contract.setupTimeoutMs / 2)), 'barrier timeout');
  if (barrierMs >= contract.setupTimeoutMs) throw new TypeError('Barrier timeout must fit setup bound');
  if (options.expectedStatus !== undefined && (contract.action === 'server-deadline' ||
      !Number.isInteger(options.expectedStatus) || options.expectedStatus < 200 || options.expectedStatus > 299)) throw new TypeError('Expected status must be a 2xx response (not server-deadline)');
  const normal = contract.action === 'connected' || contract.action === 'server-deadline';
  const combined = defineContract({
    ...contract, barriers: [...contract.barriers, CLIENT_ID],
    operations: [...contract.operations, {
      id: CLIENT_ID, policy: normal ? 'should-complete' : 'should-cancel',
      capabilities: ['started','cancelled','completed','released','failed'], required: ['released'],
    }],
  });
  const scope = new HttpScope();
  let scenario: PreparedHttpScenario | undefined;
  let client: HttpExchange | undefined;
  let statusCode: number | null = null;
  let chunksSeen = 0;
  const checkPhase = () => {
    if (!client || client.outcome ||
      ((options.phase==='pre-headers'||options.phase==='upload') && client.statusCode!==null) ||
      (options.phase==='upload'&&!client.uploadPending) ||
      (options.phase==='stream'&&client.chunkCount===0) ||
      (options.phase==='sse'&&!client.hasSseEvent)) {
      throw new InvalidScenarioError('HTTP trigger phase not observed');
    }
    if ((options.phase === 'stream'||options.phase==='sse') && client.statusCode !== (options.expectedStatus ?? 200)) throw new Error('Unexpected streaming response');
  };
  const result = await runContract(combined, {
    async setup(ctx) {
      scenario = normalizePrepared(await options.prepare(Object.freeze({
        scope, signal: ctx.signal,
        probe: (id: string) => {
          if (id === CLIENT_ID) throw new TypeError('Reserved client probe');
          return ctx.probe(id);
        },
      })));
      if (ctx.signal.aborted) throw new Error('Setup aborted');
      if (contract.action === 'connected' && typeof scenario.complete !== 'function') throw new TypeError('Connected completion hook required');
      if (contract.action === 'server-deadline' && typeof scenario.armServerDeadline !== 'function') throw new TypeError('Server deadline hook required');
      if (options.phase==='upload'&&typeof scenario.waitForUpload!=='function') throw new TypeError('Independent partial upload observer required');
      client = scope.request(scenario.target, options.path ?? '/', {
        ...(options.method===undefined?{}:{method:options.method}),
        ...(options.headers===undefined?{}:{headers:options.headers}),
        ...(options.body===undefined?{}:{body:options.body}),
        ...(options.upload===undefined?{}:{upload:options.upload}),
        probe: ctx.probe(CLIENT_ID), expectedStatus: contract.action === 'server-deadline' ? 504 : options.expectedStatus ?? 200,
      });
      const wait = new AbortController();
      const signal = AbortSignal.any([ctx.signal, wait.signal]);
      let timedOut = false;
      const cancel = scope.after(barrierMs, () => { timedOut = true; wait.abort(); });
      try {
        const readiness = (async () => {
          if (!await abortable(client!.connected, signal)) throw new Error('Client connection failed');
          await scenario!.waitForStarted(signal);
          if (options.phase==='upload')await scenario!.waitForUpload!(signal);
          if (options.phase==='sse'&&!await abortable(client!.firstEvent,signal))throw new InvalidScenarioError('SSE ended before complete event');
          if (options.phase === 'stream' && !await abortable(client!.firstChunk, signal)) throw new InvalidScenarioError('Stream ended before chunk');
        })();
        const early = client.terminal.then(outcome => {
          if (outcome === 'failed') throw new Error('Unexpected HTTP failure before trigger');
          throw new InvalidScenarioError('Client ended before trigger');
        });
        await abortable(Promise.race([readiness, early]), signal);
        checkPhase();
      } catch (error) {
        if (timedOut) throw new InvalidScenarioError('HTTP start barrier timeout');
        throw error;
      } finally { cancel(); wait.abort(); }
    },
    async action(ctx) {
      if (!client || !scenario) throw new Error('HTTP setup incomplete');
      if (contract.action === 'client-deadline') await delay(deadlineMs, undefined, { signal: ctx.signal });
      if(options.phase==='upload')await scenario.waitForUpload!(ctx.signal);
      checkPhase();
      if (contract.action === 'server-deadline') {
        const fired = deferred<boolean>();
        let sourceMarked = false;
        await scenario.armServerDeadline!(() => {
          if (ctx.signal.aborted) return false;
          if (sourceMarked) return ctx.markAction('server-deadline');
          try { checkPhase(); } catch { fired.resolve(false); return false; }
          const marked = ctx.markAction('server-deadline');
          sourceMarked = marked;
          fired.resolve(marked);
          return marked;
        }, ctx.signal);
        if (!await abortable(fired.promise, ctx.signal)) throw new InvalidScenarioError('Server deadline phase invalid');
      } else {
        if (!ctx.markAction(contract.action)) throw new Error('Action marker rejected');
        if (contract.action === 'connected') {
          if(options.phase==='upload'&&!client.finishUpload())throw new InvalidScenarioError('Upload did not remain pending');
          await scenario.complete!();
        }
        else if (!client.abort()) throw new InvalidScenarioError('Client disconnect did not occur');
      }
    },
    async cleanup(ctx) {
      statusCode = client?.statusCode ?? null;
      chunksSeen = client?.chunkCount ?? 0;
      const settled = await Promise.allSettled([scope.close(), Promise.resolve().then(() => options.cleanup?.(ctx.signal))]);
      if (settled.some(s => s.status === 'rejected')) throw new Error('HTTP cleanup failed');
    },
  });
  return markCompleted(Object.freeze({ ...result, transport: Object.freeze({
    phase: options.phase, clientOperation: combined.operations.length,
    statusCode, chunksSeen, cleanupResources: scope.resources(),
  }) }));
}
