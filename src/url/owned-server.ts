import { Server } from 'node:http';
import type { Socket } from 'node:net';
import { deferred } from '../http/wait.js';

const urlTargetBrand: unique symbol = Symbol('OwnedUrlTarget');
/** A capability issued only by the current started-app test scope. */
export interface OwnedUrlTarget {
  readonly [urlTargetBrand]: true;
  readonly baseUrl: string;
}

const claimed = new WeakSet<Server>();
const MAX_SOCKETS = 256;

/** Owns exactly one previously unbound HTTP server; never adopts an address. */
export class OwnedUrlServer {
  #server: Server | undefined;
  #target: OwnedUrlTarget | undefined;
  #sockets = new Set<Socket>();
  #ready: Promise<boolean> | undefined;
  #closed: Promise<void> | undefined;
  #closing = false;
  #fault = false;

  async listen(server: Server, signal: AbortSignal): Promise<OwnedUrlTarget> {
    if (this.#closing || signal.aborted || this.#server || !(server instanceof Server) ||
        server.listening || server.address() !== null || claimed.has(server)) {
      this.#fault = true;
      throw new TypeError('A fresh, unbound HTTP Server is required');
    }
    claimed.add(server);
    this.#server = server;
    const ready = deferred<boolean>();
    this.#ready = ready.promise;
    let listening = false;
    server.on('error', () => { this.#fault = true; if (!listening) ready.resolve(false); });
    server.on('connection', socket => {
      this.#sockets.add(socket);
      socket.on('error', () => {});
      socket.once('close', () => this.#sockets.delete(socket));
      if (this.#closing || this.#sockets.size > MAX_SOCKETS) {
        if (!this.#closing) this.#fault = true;
        socket.destroy();
      }
    });
    server.on('close', () => { if (!this.#closing) this.#fault = true; });
    try {
      server.listen(0, '127.0.0.1', () => { listening = true; ready.resolve(true); });
    } catch {
      this.#fault = true;
      ready.resolve(false);
    }
    if (!await this.#ready || this.#closing || signal.aborted) throw new Error('Owned URL listener unavailable');
    const address = server.address();
    if (!address || typeof address === 'string' || address.address !== '127.0.0.1' ||
        !Number.isInteger(address.port) || address.port < 1 || address.port > 65535) {
      this.#fault = true;
      throw new Error('Invalid owned loopback address');
    }
    this.#target = Object.freeze({ [urlTargetBrand]: true as const, baseUrl: 'http://127.0.0.1:' + address.port });
    return this.#target;
  }

  port(target: OwnedUrlTarget): number {
    const address = this.#server?.address();
    if (!this.#target || target !== this.#target || !address || typeof address === 'string' ||
        address.address !== '127.0.0.1' || this.#target.baseUrl !== 'http://127.0.0.1:' + address.port ||
        this.#fault || this.#closing || !this.#server?.listening) {
      throw new TypeError('Return the URL target issued by this scope');
    }
    return address.port;
  }

  fault(): void { this.#fault = true; }

  get serverCount(): number { return this.#server ? 1 : 0; }
  get socketCount(): number { return this.#sockets.size; }

  async #destroySockets(): Promise<void> {
    await Promise.all([...this.#sockets].map(socket => {
      const closed = deferred<void>();
      socket.once('close', () => closed.resolve(undefined));
      socket.destroy();
      return closed.promise;
    }));
  }

  close(): Promise<void> {
    if (this.#closed) return this.#closed;
    this.#closing = true;
    this.#closed = (async () => {
      const server = this.#server;
      if (server) {
        await this.#ready;
        const serverClosed = deferred<void>();
        if (server.listening) {
          server.close(error => {
            if (error) this.#fault = true;
            serverClosed.resolve(undefined);
          });
        } else serverClosed.resolve(undefined);
        await Promise.all([serverClosed.promise, this.#destroySockets()]);
        if (this.#sockets.size) await this.#destroySockets();
        if (this.#sockets.size) throw new Error('Owned app socket still open');
        this.#server = undefined;
        this.#target = undefined;
      }
      if (this.#fault) throw new Error('Owned URL server failed');
    })();
    return this.#closed;
  }
}
