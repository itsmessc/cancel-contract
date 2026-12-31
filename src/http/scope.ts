import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import { HttpExchange } from './exchange.js';
import type { ExchangeOptions } from './exchange.js';
import { deferred } from './wait.js';
import { TrackedTasks } from './tasks.js';
import { normalizeExchangeOptions, validatePath } from './config.js';

const targetBrand: unique symbol = Symbol('LoopbackTarget');
export interface LoopbackTarget {
  readonly [targetBrand]: true;
  readonly url: string;
}
export type HttpHandler = (request: IncomingMessage, response: ServerResponse) => void | Promise<void>;
export interface HttpResources {
  readonly servers: number;
  readonly serverSockets: number;
  readonly exchanges: number;
  readonly timers: number;
}
interface ServerState {
  readonly server: Server;
  readonly sockets: Set<Socket>;
  readonly ready: Promise<boolean>;
}
const limits=Object.freeze({servers:64,serverSockets:256,exchanges:256,timers:256});
const scopeFaults=new WeakMap<HttpScope,()=>void>();
/** Internal fixture callback fault reporter; does not expose raw errors. */
export function recordScopeFault(scope: HttpScope): void { scopeFaults.get(scope)?.(); }

/** Test-owned servers and requests only. No arbitrary host, port, redirect or shared agent. */
export class HttpScope {
  #servers = new Set<ServerState>();
  #targets = new WeakMap<LoopbackTarget, number>();
  #exchanges = new Set<HttpExchange>();
  #timers = new Set<ReturnType<typeof setTimeout>>();
  #closing = false;
  #closeTask: Promise<void> | undefined;
  #fault = false;
  readonly #tasks = new TrackedTasks(() => { this.#fault = true; });
  constructor(){scopeFaults.set(this,()=>{this.#fault=true;});}
  #limit(condition: boolean): void {
    if(condition){this.#fault=true;throw new Error('HTTP scope resource limit exceeded');}
  }
  async listen(handler: HttpHandler): Promise<LoopbackTarget> {
    if (this.#closing) throw new Error('HTTP scope is closed');
    if (typeof handler !== 'function') throw new TypeError('HTTP handler required');
    this.#limit(this.#servers.size>=limits.servers);
    const sockets = new Set<Socket>();
    const ready = deferred<boolean>();
    let didListen=false;
    const server = createServer((req, res) => {
      res.on('error', () => {});
      req.on('error', () => {});
      if (this.#closing) { res.destroy(); return; }
      const onFailure=()=>{this.#fault=true;res.destroy();};
      try {
        this.#tasks.track(handler(req, res), onFailure);
      } catch { onFailure(); }
    });
    // Local-only harness owns timeouts; never use this as a public server.
    server.requestTimeout = 0;
    server.headersTimeout = 0;
    server.on('connection', socket => {
      sockets.add(socket);
      socket.on('error', () => {});
      socket.once('close', () => sockets.delete(socket));
      if (this.#closing) socket.destroy();
      else if(this.resources().serverSockets>limits.serverSockets){this.#fault=true;socket.destroy();}
    });
    const state: ServerState = { server, sockets, ready: ready.promise };
    this.#servers.add(state);
    server.on('error', () => { if(didListen)this.#fault=true;ready.resolve(false); });
    try { server.listen(0, '127.0.0.1', () => {didListen=true;ready.resolve(true);}); }
    catch { ready.resolve(false); }
    if (!await ready.promise || this.#closing) throw new Error('Loopback listener unavailable');
    const address = server.address();
    if (!address || typeof address === 'string' || address.address !== '127.0.0.1') throw new Error('Invalid loopback address');
    const target: LoopbackTarget = Object.freeze({ [targetBrand]: true as const, url: 'http://127.0.0.1:' + address.port });
    this.#targets.set(target, address.port);
    return target;
  }
  request(target: LoopbackTarget, path = '/', input: ExchangeOptions = {}): HttpExchange {
    validatePath(path);
    if (this.#closing) throw new Error('HTTP scope is closed');
    const port = this.#targets.get(target);
    if (port === undefined) throw new TypeError('Target must be created by this HTTP scope');
    const options=normalizeExchangeOptions(input);
    this.#limit(this.#exchanges.size>=limits.exchanges);
    const exchange = new HttpExchange(port, path, options, () => this.#exchanges.delete(exchange),()=>{this.#fault=true;},
      (task, onFailure) => this.#tasks.track(task, onFailure));
    this.#exchanges.add(exchange);
    return exchange;
  }
  /** Schedule a synchronous driver-owned timer, cleared on scope close. */
  after(ms: number, callback: () => void): () => void {
    if (this.#closing || !Number.isInteger(ms) || ms < 1 || ms > 60_000 || typeof callback!=='function') throw new TypeError('Invalid scope timer');
    this.#limit(this.#timers.size>=limits.timers);
    const timer = setTimeout(() => {
      this.#timers.delete(timer);
      if (this.#closing) return;
      try {
        const result: unknown=callback();
        // void-typed TS callbacks can accidentally return a rejecting promise.
        // The synchronous timer contract does not own arbitrary async tasks.
        if(result!==null&&(typeof result==='object'||typeof result==='function')&&typeof (result as PromiseLike<unknown>).then==='function'){
          this.#fault=true;
          void Promise.resolve(result).catch(()=>{});
        }
      } catch { this.#fault = true; }
    }, ms);
    this.#timers.add(timer);
    return () => { clearTimeout(timer); this.#timers.delete(timer); };
  }
  resources(): HttpResources {
    return Object.freeze({
      servers: this.#servers.size,
      serverSockets: [...this.#servers].reduce((n, s) => n + s.sockets.size, 0),
      exchanges: this.#exchanges.size,
      timers: this.#timers.size,
    });
  }
  #destroySockets(sockets: Set<Socket>): Promise<void[]> {
    return Promise.all([...sockets].map(socket => {
      const done = deferred<void>();
      socket.once('close', () => done.resolve(undefined));
      socket.destroy();
      return done.promise;
    }));
  }
  async #closeServer(state: ServerState): Promise<void> {
    const listening = await state.ready;
    const serverClosed = deferred<void>();
    if (listening && state.server.listening) {
      state.server.close(error => {
        if (error) this.#fault = true;
        serverClosed.resolve(undefined);
      });
    } else serverClosed.resolve(undefined);
    await Promise.all([serverClosed.promise, this.#destroySockets(state.sockets)]);
    // No new accepts after the close callback. Drain any close notifications
    // for sockets accepted during the initial shutdown snapshot.
    if (state.sockets.size) await this.#destroySockets(state.sockets);
    if (state.sockets.size !== 0) throw new Error('Owned socket still open');
    this.#servers.delete(state);
  }
  close(): Promise<void> {
    if (this.#closeTask) return this.#closeTask;
    this.#closing = true;
    this.#closeTask = (async () => {
      for (const timer of this.#timers) clearTimeout(timer);
      this.#timers.clear();
      const exchanges = [...this.#exchanges];
      for (const exchange of exchanges) exchange.destroy();
      await Promise.all([...exchanges.map(e => e.closed), ...[...this.#servers].map(s => this.#closeServer(s))]);
      // A response or socket can close before its async callback settles.
      await this.#tasks.drain();
      if (this.#fault || Object.values(this.resources()).some(n => n !== 0)) throw new Error('HTTP scope cleanup failed');
    })();
    return this.#closeTask;
  }
}
