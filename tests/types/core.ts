import { defineContract, parseContract, EventLedger, evaluate, runContract, formatResult, resultJSON } from 'cancel-contract';
import type { ContractSpec, ContractResult, Action, Probe, ScenarioDriver } from 'cancel-contract';

const spec = {
  action: 'disconnect', withinMs: 10, barriers: ['work'],
  operations: [{ id: 'work', policy: 'should-cancel',
    capabilities: ['started','cancelled','completed','failed','released'], required: ['released'] }],
} satisfies ContractSpec;
const contract = defineContract(spec);
const raw: unknown = spec;
parseContract(raw);
const ledger = new EventLedger(contract);
const probe: Probe = ledger.probe('work');
probe.emit('started');
ledger.markAction('disconnect');
const result: ContractResult = evaluate(ledger);
formatResult(result); resultJSON(result);
const driver: ScenarioDriver = {
  setup(ctx) { ctx.probe('work').emit('started'); },
  action(ctx) { ctx.markAction('disconnect'); ctx.probe('work').emit('cancelled'); ctx.probe('work').emit('released'); },
  cleanup() {},
};
void runContract(contract, driver);
const action: Action = 'server-deadline';
ledger.markAction(action);
// @ts-expect-error invalid action should fail static typechecking
defineContract({ ...spec, action: 'maybe' });
// @ts-expect-error raw input requires parseContract
defineContract(raw);
// @ts-expect-error unknown property should fail static typechecking
defineContract({ ...spec, secret: 'never' });
// @ts-expect-error unknown signal is rejected
probe.emit('socket_magic');
// @ts-expect-error results are read-only
result.status = 'PASS';
