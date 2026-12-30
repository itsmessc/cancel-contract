import { assertContract, assertHttpContract, assertScenario, toReport, ContractAssertionError } from 'cancel-contract';
import type { Contract, ContractResult, HttpScenarioOptions, ScenarioDriver, PassedResult, HttpContractResult } from 'cancel-contract';
declare const contract: Contract, options: HttpScenarioOptions, driver: ScenarioDriver, result: ContractResult;
const p: PassedResult=assertContract(result);
const status: 'PASS'=p.status;
const cleanup:'passed'=p.cleanup;
void status;void cleanup;
const h:Promise<PassedResult<HttpContractResult>>=assertHttpContract(contract,options);
void h;void assertScenario(contract,driver);
const report=toReport(result);
const e=new ContractAssertionError(result);
const code:'ERR_CANCEL_CONTRACT'=e.code;
void code;void report;
// @ts-expect-error assertion requires a result, not configuration
assertContract(contract);
// @ts-expect-error successful result cannot be typed as violation
const bad:'CONTRACT_VIOLATION'=p.status;
void bad;
