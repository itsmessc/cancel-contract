import { performance } from 'node:perf_hooks';
import { requireContract } from './contract.js';
import { ACTIONS, SIGNALS } from './types.js';
import type { Action, Contract, EvidenceEvent, Phase, Probe, Signal } from './types.js';

export interface LedgerSnapshot {
  readonly events: readonly EvidenceEvent[];
  readonly observationClosedMs: number | null;
  readonly fault: boolean;
}
const MAX_EVENTS = 4096;
export class EventLedger {
  readonly #contract: Contract;
  get contract(): Contract { return this.#contract; }
  readonly #clock: () => number;
  readonly #origin: number;
  #last = 0;
  #events: EvidenceEvent[] = [];
  #phase: Phase = 'setup';
  #closed = false;
  #observationClosedMs: number | null = null;
  #observationFault = false;
  #cleanupFault = false;
  constructor(contract: Contract, clock: () => number = () => performance.now()) {
    requireContract(contract);
    this.#contract = contract;
    this.#clock = clock;
    this.#origin = clock();
    if (!Number.isFinite(this.#origin)) throw new TypeError('Invalid monotonic clock');
  }
  #fault(): false {
    if (this.#phase === 'cleanup') this.#cleanupFault = true;
    else this.#observationFault = true;
    return false;
  }
  now(): number {
    try {
      const n = this.#clock() - this.#origin;
      if (!Number.isFinite(n) || n < this.#last) { this.#fault(); return this.#last; }
      this.#last = n;
    } catch { this.#fault(); }
    return this.#last;
  }
  #record(event: Omit<Extract<EvidenceEvent, { kind: 'action' }>, 'ms' | 'phase' | 'seq'> |
    { kind: 'signal' | 'unavailable'; operation: number; signal: Signal }): boolean {
    if (this.#closed) return false;
    if (this.#events.length >= MAX_EVENTS) return this.#fault();
    this.#events.push(Object.freeze({ ...event, seq: this.#events.length + 1, ms: this.now(), phase: this.#phase }) as EvidenceEvent);
    return true;
  }
  probe(id: string): Probe {
    const index = this.contract.operations.findIndex(o => o.id === id);
    if (index < 0) throw new TypeError('Unknown operation');
    const operation = index + 1;
    const record = (kind: 'signal' | 'unavailable', signal: Signal): boolean => {
      if (this.#closed) return false;
      if (!SIGNALS.includes(signal) || !this.contract.operations[index]!.capabilities.includes(signal)) return this.#fault();
      return this.#record({ kind, operation, signal });
    };
    return Object.freeze({
      emit: (signal: Signal) => record('signal', signal),
      unavailable: (signal: Signal) => record('unavailable', signal),
    });
  }
  /** The adapter records the actual trigger, before downstream effects occur. */
  markAction(action: Action): boolean {
    if (this.#closed) return false;
    if (!ACTIONS.includes(action) || this.#phase === 'cleanup' || this.#observationClosedMs !== null) return this.#fault();
    this.#phase = 'observation';
    return this.#record({ kind: 'action', action });
  }
  isReady(): boolean {
    return this.contract.barriers.every(id => {
      const op = this.contract.operations.findIndex(o => o.id === id) + 1;
      const events = this.#events.filter(e => e.kind === 'signal' && e.operation === op);
      return events.length === 1 && events[0]?.kind === 'signal' && events[0].signal === 'started';
    });
  }
  /** Does not manufacture a full observation window. */
  sealObservation(): void {
    if (this.#closed || this.#phase === 'cleanup' || this.#observationClosedMs !== null) throw new Error('Observation already sealed');
    this.#observationClosedMs = this.now();
    this.#phase = 'cleanup';
  }
  close(): void {
    this.#closed = true;
  }
  get cleanupFault(): boolean { return this.#cleanupFault; }
  snapshot(): LedgerSnapshot {
    return Object.freeze({
      events: Object.freeze([...this.#events]),
      observationClosedMs: this.#observationClosedMs,
      fault: this.#observationFault,
    });
  }
}
