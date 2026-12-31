import { request } from 'node:http';
import type { IncomingMessage, ClientRequest } from 'node:http';
import type { Socket } from 'node:net';
import type { Probe, Signal } from '../core/types.js';
import { deferred } from './wait.js';
import type { HttpPayload, HttpRequestOptions } from './request.js';
import { byteLength } from './request.js';
import { FirstSseEvent } from './sse.js';

export type ExchangeOutcome = 'completed' | 'cancelled' | 'failed';
export interface ExchangeOptions extends HttpRequestOptions {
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
  readonly #event = deferred<boolean>();
  #sse: FirstSseEvent | undefined;
  #uploadRest: HttpPayload | undefined;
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
  constructor(port: number, path: string, options: ExchangeOptions, onClose: () => void, onFault: () => void,
    trackResponse?: (task: void | Promise<void>, onFailure: () => void) => void) {
    this.#probe = options.probe;
    this.#onFault = onFault;
    this.#expected = options.expectedStatus ?? 200;
    this.#uploadRest=options.upload?.rest;
    const headers:Record<string,string>={...options.headers,Connection:'close'};
    if(options.upload)headers['Content-Length']=String(byteLength(options.upload.first)+byteLength(options.upload.rest));
    else if(options.body!==undefined)headers['Content-Length']=String(byteLength(options.body));
    this.#req = request({
      hostname: '127.0.0.1', port, path, method: options.method??'GET', agent: false,
      headers,
    }, response => {
      this.#response = response;
      this.#responseClosed = false;
      this.#headers = response.statusCode ?? 0;
      const ct=response.headers['content-type'];
      if(typeof ct==='string' && /^text\/event-stream(?:\s*;|$)/i.test(ct.trim()))this.#sse=new FirstSseEvent();
      else this.#event.resolve(false);
      response.on('data', (chunk:Buffer|string) => {
        if(this.#sse?.push(chunk))this.#event.resolve(true);
        else if(this.#sse?.exhausted)this.#event.resolve(false);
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
      if (options.onResponse) {
        const fail = () => { this.#onFault(); this.#req.destroy(); };
        try {
          const task = options.onResponse(response);
          if (trackResponse) trackResponse(task, fail);
          else void Promise.resolve(task).catch(fail);
        } catch { fail(); }
      }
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
    if(options.upload)this.#req.write(options.upload.first);
    else this.#req.end(options.body);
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
    this.#event.resolve(false);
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
  get firstEvent(): Promise<boolean> { return this.#event.promise; }
  get hasSseEvent(): boolean { return this.#sse?.seen??false; }
  get uploadPending():boolean{return this.#uploadRest!==undefined&&!this.#requestClosed&&!this.#outcome;}
  /** Finish the staged request only for a connected positive control. */
  finishUpload():boolean{
    if(!this.uploadPending)return false;
    const rest=this.#uploadRest;
    this.#uploadRest=undefined;
    this.#req.end(rest);
    return true;
  }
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
