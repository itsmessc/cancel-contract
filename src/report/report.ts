import { ACTIONS, POLICIES, SIGNALS } from '../core/types.js';
import type { ContractResult, EvidenceEvent, Finding, FindingCode, Status } from '../core/types.js';
import type { HttpContractResult } from '../http/run.js';

export const findingDescriptions = Object.freeze({
  BARRIER_MISSING: 'dependency start not observed before action',
  BARRIER_TERMINATED: 'dependency ended before action',
  DUPLICATE_START: 'dependency occurrence recorded more than once',
  ACTION_MISSING: 'requested action not observed',
  ACTION_WRONG: 'different action observed',
  ACTION_DUPLICATE: 'action marked more than once',
  WINDOW_INCOMPLETE: 'full observation window did not elapse',
  CAPABILITY_MISSING: 'probe could not observe a required or forbidden signal',
  REQUIRED_MISSING: 'required event not observed before deadline',
  REQUIRED_LATE: 'required event observed after deadline',
  FORBIDDEN_OBSERVED: 'forbidden event observed within window',
  SETUP_TIMEOUT: 'setup exceeded its bound',
  SETUP_ERROR: 'setup failed',
  ACTION_TIMEOUT: 'action exceeded its bound',
  ACTION_ERROR: 'action failed',
  OBSERVATION_ERROR: 'observation infrastructure failed',
  CLEANUP_TIMEOUT: 'cleanup exceeded its bound',
  CLEANUP_ERROR: 'cleanup failed',
  TRANSPORT_PRECONDITION: 'actual HTTP start or trigger phase not established',
} satisfies Record<FindingCode, string>);
const FINDINGS = Object.keys(findingDescriptions) as FindingCode[];
const ASSESSMENTS = ['PASS','CONTRACT_VIOLATION','INVALID_SCENARIO','INFRA_FAILURE','MISSING_CAPABILITY'] as const;
const STATUSES = [...ASSESSMENTS,'CLEANUP_FAILURE'] as const satisfies readonly Status[];
export type ContractReport = ContractResult & { readonly transport?: HttpContractResult['transport'] };

function invalid(): never { throw new TypeError('Invalid contract result'); }
function pick<T extends readonly string[]>(value: unknown, allowed: T): T[number] {
  if (typeof value !== 'string' || !allowed.includes(value)) return invalid();
  return value as T[number];
}
function integer(value: unknown, min: number, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) return invalid();
  return value;
}
function timestamp(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER) return invalid();
  return Number(value.toFixed(3));
}
function timeOrNull(value: unknown): number | null { return value === null ? null : timestamp(value); }
function fields(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  return value as Record<string, unknown>;
}
function list<T>(value: unknown, max: number, fn: (item: unknown) => T): readonly T[] {
  if (!Array.isArray(value) || value.length > max) return invalid();
  const out: T[] = [];
  for (let i = 0; i < value.length; i++) out.push(fn(value[i]));
  return Object.freeze(out);
}
function projectFinding(value: unknown): Finding {
  const f = fields(value);
  return Object.freeze({
    code: pick(f.code, FINDINGS),
    ...(f.operation === undefined ? {} : { operation: integer(f.operation,1,64) }),
    ...(f.signal === undefined ? {} : { signal: pick(f.signal,SIGNALS) }),
    ...(f.evidenceSeq === undefined ? {} : { evidenceSeq: integer(f.evidenceSeq,1,4096) }),
  });
}
function projectEvent(value: unknown): EvidenceEvent {
  const e = fields(value);
  const event = { seq: integer(e.seq,1,4096), ms: timestamp(e.ms), phase: pick(e.phase,['setup','observation','cleanup'] as const) };
  const kind = pick(e.kind,['action','signal','unavailable'] as const);
  return kind === 'action' ? Object.freeze({ ...event,kind,action:pick(e.action,ACTIONS) }) :
    Object.freeze({ ...event,kind,operation:integer(e.operation,1,64),signal:pick(e.signal,SIGNALS) });
}
function projectTransport(value: unknown): HttpContractResult['transport'] {
  const t = fields(value);
  const r = fields(t.cleanupResources);
  return Object.freeze({
    phase: pick(t.phase,['pre-headers','stream','sse','upload'] as const),
    clientOperation: integer(t.clientOperation,1,64),
    statusCode: t.statusCode === null ? null : integer(t.statusCode,100,599),
    chunksSeen: integer(t.chunksSeen,0),
    cleanupResources: Object.freeze({
      servers:integer(r.servers,0),serverSockets:integer(r.serverSockets,0),
      exchanges:integer(r.exchanges,0),timers:integer(r.timers,0),
    }),
  });
}
/** Allowlisted schema v1; timestamps normalized to 0.001ms for transport, not evaluation. */
export function toReport(result: ContractResult): ContractReport {
  try {
    const r = fields(result);
    if (r.schemaVersion !== 1) return invalid();
    const a = fields(r.assessment);
    return Object.freeze({
      schemaVersion: 1,
      status: pick(r.status,STATUSES),
      assessment: Object.freeze({ status:pick(a.status,ASSESSMENTS),findings:list(a.findings,4096,projectFinding) }),
      cleanup: pick(r.cleanup,['passed','failed','not-run'] as const),
      ...(r.cleanupFinding === undefined ? {} : {cleanupFinding:projectFinding(r.cleanupFinding)}),
      action: pick(r.action,ACTIONS),
      withinMs: integer(r.withinMs,1,60000),
      operations: list(r.operations,64,value=>{
        const o=fields(value);
        return Object.freeze({operation:integer(o.operation,1,64),policy:pick(o.policy,POLICIES)});
      }),
      actionMs:timeOrNull(r.actionMs),deadlineMs:timeOrNull(r.deadlineMs),observationClosedMs:timeOrNull(r.observationClosedMs),
      timeline:list(r.timeline,4096,projectEvent),
      ...(r.transport === undefined ? {} : {transport:projectTransport(r.transport)}),
    });
  } catch { return invalid(); } // Do not include untrusted values or raw thrown errors.
}
