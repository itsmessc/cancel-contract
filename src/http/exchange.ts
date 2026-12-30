import { request } from 'node:http';
import type { IncomingMessage, ClientRequest } from 'node:http';
import type { Socket } from 'node:net';
import type { Probe, Signal } from '../core/types.js';
import { deferred } from './wait.js';

export type ExchangeOutcome = 'completed' | 'cancelled' | 'failed';
export interface ExchangeOptions {
  readonly probe?: Probe;
  readonly expectedStatus?: number;
  readonly onResponse?: (response: IncomingMessage) => void | Promise<void>;
}

/** Owns one request with a one-use HTTP agent and tracks actual closure. */
export class HttpExchange {
  readonly #req: ClientRequest;
  readonly #probe: Probe | undefined;
  readonly #expected: number;
  readonly #onFault: () => void;
  readonly #connected = deferred<boolean>();
  readonly #chunk = deferred<boolean>();
  readonly #done = deferred<ExchangeOutcome>();
  readonly #closed = deferred<void>();
  #socket: Socket | undefined;
  #response: IncomingMessage | undefined;
  #requestClosed = false;
  #socketClosed = true;
  #responseClosed = true;
  #started = false;
  #intentional = false;
  #outcome: ExchangeOutcome | undefined;
  #released = false;
  #headers: number | null = null;
  #chunks = 0;
  constructor(port: number, path: string, options: ExchangeOptions, onClose: () => void, onFault: () => void) {
    this.#probe = options.probe;
    this.#onFault = onFault;
    this.#expected = options.expectedStatus ?? 200;
    this.#req = request({
      hostname: '127.0.0.1', port, path, method: 'GET', agent: false,
      headers: { Connection: 'close' },
    }, response => {
      this.#response = response;
      this.#responseClosed = false;
      this.#headers = response.statusCode ?? 0;
      response.on('data', () => {
        if (this.#chunks === 0) this.#chunk.resolve(true);
        this.#chunks++;
      });
      response.once('end', () => this.#settle(
        response.complete && this.#headers === this.#expected ? 'completed' : 'failed'));
      response.on('error', () => {}); // close, not error text, provides evidence
      response.once('close', () => {
        this.#responseClosed = true;
        if (!this.#outcome) this.#settle(this.#intentional && !response.complete ? 'cancelled' : 'failed');
        this.#checkReleased(onClose);
      });
      try { void Promise.resolve(options.onResponse?.(response)).catch(() => { this.#onFault(); this.#req.destroy(); }); } catch { this.#onFault(); this.#req.destroy(); }
    });
    this.#req.once('socket', socket => {
      this.#socket = socket;
      this.#socketClosed = socket.destroyed;
      const connected = () => {
        if (this.#started || this.#requestClosed) return;
        this.#started = true;
        this.#emit('started');
        this.#connected.resolve(true);
      };
      if (socket.connecting) socket.once('connect', connected);
      else if (!socket.destroyed) connected();
      socket.once('close', () => {
        this.#socketClosed = true;
        this.#checkReleased(onClose);
      });
    });
    this.#req.on('error', () => {}); // settle only on termination evidence
    this.#req.once('close', () => {
      this.#requestClosed = true;
      if (!this.#outcome && !this.#response) this.#settle(this.#intentional && this.#started ? 'cancelled' : 'failed');
      this.#checkReleased(onClose);
    });
    this.#req.end();
  }
  #emit(signal: Signal): void {
    try { this.#probe?.emit(signal); } catch { this.#onFault(); }
  }
  #settle(outcome: ExchangeOutcome): void {
    if (this.#outcome) return;
    this.#outcome = outcome;
    this.#emit(outcome);
    this.#done.resolve(outcome);
    this.#connected.resolve(false);
    this.#chunk.resolve(false);
  }
  #checkReleased(onClose: () => void): void {
    if (this.#released || !this.#requestClosed || !this.#responseClosed || !this.#socketClosed) return;
    if (!this.#outcome) this.#settle('failed');
    this.#released = true;
    this.#emit('released');
    this.#closed.resolve(undefined);
    onClose();
  }
  get connected(): Promise<boolean> { return this.#connected.promise; }
  get firstChunk(): Promise<boolean> { return this.#chunk.promise; }
  get terminal(): Promise<ExchangeOutcome> { return this.#done.promise; }
  get closed(): Promise<void> { return this.#closed.promise; }
  get statusCode(): number | null { return this.#headers; }
  get chunkCount(): number { return this.#chunks; }
  get outcome(): ExchangeOutcome | undefined { return this.#outcome; }
  get isReleased(): boolean { return this.#released; }
  /** Called when the application or test actually initiates cancellation. */
  abort(): boolean {
    if (this.#outcome || this.#requestClosed || !this.#started || this.#intentional) return false;
    this.#intentional = true;
    this.destroy();
    return true;
  }
  /** Cleanup is not a declared cancellation. */
  destroy(): void {
    this.#response?.destroy();
    this.#req.destroy();
    this.#socket?.destroy();
  }
}
