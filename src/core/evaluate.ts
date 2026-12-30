import type { Assessment, ContractResult, EvidenceEvent, Finding, FindingCode, Signal } from './types.js';
import { EventLedger } from './ledger.js';

type Observed = EvidenceEvent & { kind: 'signal' | 'unavailable'; operation: number; signal: Signal };
const frozenFinding = (f: Finding): Finding => Object.freeze(f);
const assessment = (status: Assessment['status'], findings: Finding[]): Assessment =>
  Object.freeze({ status, findings: Object.freeze(findings.map(frozenFinding)) });
const terminal: readonly Signal[] = ['cancelled','completed','released','failed'];

export function evaluate(ledger: EventLedger, failure?: FindingCode): ContractResult {
  // Use only observations from this ledger; cleanup cannot supply evidence.
  const { contract } = ledger;
  const snapshot = ledger.snapshot();
  const events = snapshot.events.filter(e => e.phase !== 'cleanup');
  const actions = events.filter(e => e.kind === 'action');
  const action = actions[0];
  const deadline = action ? action.ms + contract.withinMs : null;
  const observations = events.filter((e): e is Observed => e.kind !== 'action');
  const findings: Finding[] = [];
  const use = (code: FindingCode, operation?: number, signal?: Signal, evidenceSeq?: number) => {
    findings.push({ code, ...(operation === undefined ? {} : { operation }),
      ...(signal === undefined ? {} : { signal }), ...(evidenceSeq === undefined ? {} : { evidenceSeq }) });
  };
  const wrap = (a: Assessment): ContractResult => Object.freeze({
    schemaVersion: 1, status: a.status, assessment: a, cleanup: 'not-run',
    action: contract.action, withinMs: contract.withinMs,
    operations: Object.freeze(contract.operations.map((op, i) => Object.freeze({ operation: i + 1, policy: op.policy }))),
    actionMs: action?.ms ?? null, deadlineMs: deadline,
    observationClosedMs: snapshot.observationClosedMs, timeline: snapshot.events,
  });
  if (failure || snapshot.fault) {
    use(snapshot.fault ? 'OBSERVATION_ERROR' : failure ?? 'OBSERVATION_ERROR');
    return wrap(assessment(!snapshot.fault && failure === 'TRANSPORT_PRECONDITION' ? 'INVALID_SCENARIO' : 'INFRA_FAILURE', findings));
  }
  if (!action) use('ACTION_MISSING');
  else {
    if (action.action !== contract.action) use('ACTION_WRONG', undefined, undefined, action.seq);
    if (actions.length > 1) use('ACTION_DUPLICATE', undefined, undefined, actions[1]!.seq);
  }
  const actionSeq = action?.seq ?? Infinity;
  const cutoff = deadline ?? Infinity;
  for (const [i, op] of contract.operations.entries()) {
    const operation = i + 1;
    const needs = new Set([...op.required, ...op.forbidden,
      ...(contract.barriers.includes(op.id) ? ['started' as const] : [])]);
    const seen = observations.filter(e => e.operation === operation);
    for (const signal of needs) {
      const unavailable = seen.find(e => e.kind === 'unavailable' && e.signal === signal && e.ms <= cutoff);
      if (!op.capabilities.includes(signal) || unavailable) use('CAPABILITY_MISSING', operation, signal, unavailable?.seq);
    }
    if (contract.barriers.includes(op.id)) {
      const starts = seen.filter(e => e.kind === 'signal' && e.signal === 'started' && e.ms <= cutoff);
      if (starts.length > 1) use('DUPLICATE_START', operation, 'started', starts[1]!.seq);
      const barrier = seen.find(e => e.kind === 'signal' && e.signal === 'started' && e.seq < actionSeq);
      if (!barrier) use('BARRIER_MISSING', operation, 'started');
      else {
        const ended = seen.find(e => e.kind === 'signal' && terminal.includes(e.signal) && e.seq < actionSeq);
        if (ended) use('BARRIER_TERMINATED', operation, ended.signal, ended.seq);
      }
    }
  }
  if (findings.some(f => f.code === 'CAPABILITY_MISSING')) return wrap(assessment('MISSING_CAPABILITY', findings));
  if (findings.length) return wrap(assessment('INVALID_SCENARIO', findings));
  if (!action || deadline === null || snapshot.observationClosedMs === null ||
      snapshot.observationClosedMs < deadline) {
    use('WINDOW_INCOMPLETE');
    return wrap(assessment('INVALID_SCENARIO', findings));
  }
  for (const [i, op] of contract.operations.entries()) {
    const operation = i + 1;
    const observed = observations.filter(e => e.kind === 'signal' && e.operation === operation && e.seq > action.seq);
    for (const signal of op.required) {
      if (!observed.some(e => e.signal === signal && e.ms <= deadline)) {
        const late = observed.find(e => e.signal === signal && e.ms > deadline);
        use(late ? 'REQUIRED_LATE' : 'REQUIRED_MISSING', operation, signal, late?.seq);
      }
    }
    for (const signal of op.forbidden) {
      const observedForbidden = observed.find(e => e.signal === signal && e.ms <= deadline);
      if (observedForbidden) use('FORBIDDEN_OBSERVED', operation, signal, observedForbidden.seq);
    }
  }
  return wrap(assessment(findings.length ? 'CONTRACT_VIOLATION' : 'PASS', findings));
}
