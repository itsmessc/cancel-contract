export const ACTIONS = ['disconnect', 'client-deadline', 'server-deadline', 'connected'] as const;
export const SIGNALS = ['started', 'cancelled', 'completed', 'released', 'failed'] as const;
export const POLICIES = ['should-cancel', 'should-complete', 'observe-only'] as const;
export type Action = typeof ACTIONS[number];
export type Signal = typeof SIGNALS[number];
export type Policy = typeof POLICIES[number];
export type Status = 'PASS' | 'CONTRACT_VIOLATION' | 'INVALID_SCENARIO' |
  'INFRA_FAILURE' | 'MISSING_CAPABILITY' | 'CLEANUP_FAILURE';

export interface OperationSpec {
  readonly id: string;
  readonly policy: Policy;
  /** Declares complete observation of these signals, not a guarantee of occurrence. */
  readonly capabilities: readonly Signal[];
  readonly required?: readonly Signal[];
  readonly forbidden?: readonly Signal[];
}
export interface ContractSpec {
  readonly action: Action;
  readonly withinMs: number;
  readonly setupTimeoutMs?: number;
  readonly actionTimeoutMs?: number;
  readonly cleanupTimeoutMs?: number;
  readonly barriers: readonly string[];
  readonly operations: readonly OperationSpec[];
}
export interface OperationContract {
  readonly id: string;
  readonly policy: Policy;
  readonly capabilities: readonly Signal[];
  readonly required: readonly Signal[];
  readonly forbidden: readonly Signal[];
}
export interface Contract {
  readonly action: Action;
  readonly withinMs: number;
  readonly setupTimeoutMs: number;
  readonly actionTimeoutMs: number;
  readonly cleanupTimeoutMs: number;
  readonly barriers: readonly string[];
  readonly operations: readonly OperationContract[];
}
export type Phase = 'setup' | 'observation' | 'cleanup';
interface EventBase {
  readonly seq: number;
  readonly ms: number;
  readonly phase: Phase;
}
export type EvidenceEvent = EventBase & (
  | { readonly kind: 'signal' | 'unavailable'; readonly operation: number; readonly signal: Signal }
  | { readonly kind: 'action'; readonly action: Action }
);
export type FindingCode = 'BARRIER_MISSING' | 'BARRIER_TERMINATED' | 'DUPLICATE_START' | 'ACTION_MISSING' |
  'ACTION_WRONG' | 'ACTION_DUPLICATE' | 'WINDOW_INCOMPLETE' | 'CAPABILITY_MISSING' |
  'REQUIRED_MISSING' | 'REQUIRED_LATE' | 'FORBIDDEN_OBSERVED' | 'SETUP_TIMEOUT' |
  'SETUP_ERROR' | 'ACTION_TIMEOUT' | 'ACTION_ERROR' | 'OBSERVATION_ERROR' |
  'CLEANUP_TIMEOUT' | 'CLEANUP_ERROR' | 'TRANSPORT_PRECONDITION';
export interface Finding {
  readonly code: FindingCode;
  readonly operation?: number;
  readonly signal?: Signal;
  readonly evidenceSeq?: number;
}
export interface Assessment {
  readonly status: Exclude<Status, 'CLEANUP_FAILURE'>;
  readonly findings: readonly Finding[];
}
export interface ContractResult {
  readonly schemaVersion: 1;
  readonly status: Status;
  /** Original observation outcome, even if cleanup fails. */
  readonly assessment: Assessment;
  readonly cleanup: 'passed' | 'failed' | 'not-run';
  readonly cleanupFinding?: Finding;
  readonly action: Action;
  readonly withinMs: number;
  readonly operations: readonly { readonly operation: number; readonly policy: Policy }[];
  readonly actionMs: number | null;
  readonly deadlineMs: number | null;
  readonly observationClosedMs: number | null;
  readonly timeline: readonly EvidenceEvent[];
}

export interface Probe {
  /** False after the scenario has closed; no payloads are accepted. */
  emit(signal: Signal): boolean;
  /** Explicitly indicate the signal is no longer observable. */
  unavailable(signal: Signal): boolean;
}
