import { performance } from 'node:perf_hooks';
import { EventLedger } from './ledger.js';
import { evaluate } from './evaluate.js';
import { markCompleted } from './completed.js';
import type { Action, Contract, ContractResult, Finding, FindingCode, Probe } from './types.js';

export interface ScenarioContext {
  readonly signal: AbortSignal;
  probe(id: string): Probe;
}
export interface ActionContext extends ScenarioContext {
  markAction(action: Action): boolean;
}
export interface ScenarioDriver {
  /** Register observers and wait for actual dependency start. */
  setup(context: ScenarioContext): void | Promise<void>;
  /** Trigger the real action and record it at its source. */
  action(context: ActionContext): void | Promise<void>;
  /** Release only driver-owned resources, even if setup fails. */
  cleanup(context: ScenarioContext): void | Promise<void>;
}
export class InvalidScenarioError extends Error {}
type BoundedOutcome = 'passed' | 'timeout' | 'error' | 'invalid';

async function bounded(ms: number, invoke: (signal: AbortSignal) => void | Promise<void>): Promise<BoundedOutcome> {
  const controller = new AbortController();
  const start = performance.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<BoundedOutcome>(resolve => {
    timer = setTimeout(() => resolve('timeout'), ms);
  });
  const task = Promise.resolve().then(() => invoke(controller.signal)).then(
    (): BoundedOutcome => performance.now() - start > ms ? 'timeout' : 'passed',
    (error: unknown): BoundedOutcome => performance.now() - start > ms ? 'timeout' : error instanceof InvalidScenarioError ? 'invalid' : 'error',
  );
  try {
    const result = await Promise.race([task, timeout]);
    if (result !== 'passed') controller.abort();
    return result;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function runContract(contract: Contract, driver: ScenarioDriver): Promise<ContractResult> {
  const ledger = new EventLedger(contract);
  const context = (signal: AbortSignal): ScenarioContext =>
    Object.freeze({ signal, probe: (id: string) => ledger.probe(id) });
  let failure: FindingCode | undefined;
  try {
    const setup = await bounded(contract.setupTimeoutMs, signal => driver.setup(context(signal)));
    if (setup !== 'passed') failure = setup === 'timeout' ? 'SETUP_TIMEOUT' : setup === 'invalid' ? 'TRANSPORT_PRECONDITION' : 'SETUP_ERROR';
    else if (ledger.isReady()) {
      const action = await bounded(contract.actionTimeoutMs, signal => driver.action(Object.freeze({
        ...context(signal), markAction: (a: Action) => !signal.aborted && ledger.markAction(a),
      })));
      if (action !== 'passed') failure = action === 'timeout' ? 'ACTION_TIMEOUT' : action === 'invalid' ? 'TRANSPORT_PRECONDITION' : 'ACTION_ERROR';
      else {
        const firstAction = ledger.snapshot().events.find(e => e.kind === 'action');
        if (firstAction) {
          // Do not exit early on success: forbidden evidence may arrive at the end.
          const deadline = firstAction.ms + contract.withinMs;
          let remaining = deadline - ledger.now();
          while (remaining > 0) {
            await new Promise<void>(resolve => setTimeout(resolve, Math.ceil(remaining)));
            remaining = deadline - ledger.now();
          }
        }
      }
    }
  } catch { failure = 'OBSERVATION_ERROR'; }
  ledger.sealObservation();
  const original = evaluate(ledger, failure);
  const cleanup = await bounded(contract.cleanupTimeoutMs, signal => driver.cleanup(context(signal)));
  const cleanupFailed = cleanup !== 'passed' || ledger.cleanupFault;
  ledger.close();
  const cleanupFinding: Finding | undefined = cleanupFailed ?
    Object.freeze({ code: cleanup === 'timeout' ? 'CLEANUP_TIMEOUT' : 'CLEANUP_ERROR' }) : undefined;
  return markCompleted(Object.freeze({
    ...original,
    status: cleanupFailed ? 'CLEANUP_FAILURE' : original.status,
    cleanup: cleanupFailed ? 'failed' : 'passed',
    ...(cleanupFinding ? { cleanupFinding } : {}),
    timeline: ledger.snapshot().events,
  }));
}
