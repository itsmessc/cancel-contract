import { runContract } from './core/run.js';
import { isCompleted } from './core/completed.js';
import type { ScenarioDriver } from './core/run.js';
import type { Contract, ContractResult } from './core/types.js';
import { runHttpContract } from './http/run.js';
import type { HttpScenarioOptions, HttpContractResult } from './http/run.js';
import { formatResult } from './report/format.js';
import { toReport } from './report/report.js';
import type { ContractReport } from './report/report.js';

export type PassedResult<T extends ContractResult = ContractResult> =
  T & { readonly status: 'PASS'; readonly cleanup: 'passed'; readonly assessment: { readonly status: 'PASS' } };

/** Runner-independent error, with only minimized scenario evidence. */
export class ContractAssertionError extends Error {
  readonly code = 'ERR_CANCEL_CONTRACT';
  readonly result: ContractReport;
  constructor(result: ContractResult) {
    const report = toReport(result);
    super('Expected PASS with completed cleanup.\n' + formatResult(report));
    this.name = 'ContractAssertionError';
    this.result = report;
  }
}
function hasCompletedEvidence(report: ContractReport): boolean {
  const actions=report.timeline.filter(e=>e.kind === 'action');
  if(report.actionMs===null||report.deadlineMs===null||report.observationClosedMs===null||
    report.deadlineMs<report.actionMs||report.observationClosedMs<report.deadlineMs||actions.length!==1||
    actions[0]?.action!==report.action||actions[0].ms!==report.actionMs||actions[0].phase!=='observation'||
    !report.operations.length||report.operations.some((o,i)=>o.operation!==i+1))return false;
  return report.timeline.every((e,i)=>e.seq===i+1&&(i===0||e.ms>=report.timeline[i-1]!.ms));
}
/** Return the original typed result on success; never accept an unevaluated cleanup. */
export function assertContract<T extends ContractResult>(result: T): PassedResult<T> {
  const report = toReport(result);
  if (report.status !== 'PASS' || report.assessment.status !== 'PASS' || report.cleanup !== 'passed' ||
      report.assessment.findings.length !== 0 || report.cleanupFinding !== undefined || !hasCompletedEvidence(report) ||
      (report.transport && Object.values(report.transport.cleanupResources).some(n=>n!==0))) {
    throw new ContractAssertionError(report);
  }
  if (!isCompleted(result)) throw new TypeError('Use the original result returned by a CancelContract runner, not a copied or serialized report');
  return result as PassedResult<T>;
}
export async function assertScenario(contract: Contract, driver: ScenarioDriver): Promise<PassedResult> {
  return assertContract(await runContract(contract,driver));
}
export async function assertHttpContract(contract: Contract, options: HttpScenarioOptions): Promise<PassedResult<HttpContractResult>> {
  return assertContract(await runHttpContract(contract,options));
}
