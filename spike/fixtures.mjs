import http from 'node:http';
import { EventEmitter } from 'node:events';
import { performance } from 'node:perf_hooks';

export function ledger() {
  const emitter = new EventEmitter();
  const origin = performance.now();
  const events = [];
  return {
    add(name, detail = {}) {
      const event = { name, ms: Number((performance.now() - origin).toFixed(3)), ...detail };
      events.push(event);
      emitter.emit('event', event);
      return event;
    },
    now() { return performance.now() - origin; },
    get(name) { return events.find(e => e.name === name); },
    snapshot() { return events.map(e => ({ ...e })); },
    wait(names, timeoutMs) {
      const list = Array.isArray(names) ? names : [names];
      const seen = events.find(e => list.includes(e.name));
      if (seen) return Promise.resolve(seen);
      return new Promise(resolve => {
        const done = event => {
          clearTimeout(timer);
          emitter.removeListener('event', onEvent);
          resolve(event);
        };
        const onEvent = event => { if (list.includes(event.name)) done(event); };
        const timer = setTimeout(() => done(null), timeoutMs);
        emitter.on('event', onEvent);
      });
    },
    listenerCount() { return emitter.listenerCount('event'); },
  };
}

// Only owned loopback sockets; no global process inspection or external URLs.
async function listen(handler) {
  const sockets = new Set();
  let checkClosed = () => {};
  const server = http.createServer(handler);
  server.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => { sockets.delete(socket); checkClosed(); });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  const port = server.address().port;
  let closing;
  return {
    port,
    sockets: () => sockets.size,
    close() {
      if (closing) return closing;
      closing = new Promise((resolve, reject) => {
        let serverClosed = false;
        const timer = setTimeout(() => reject(new Error('fixture server close timed out')), 2000);
        checkClosed = () => {
          if (serverClosed && sockets.size === 0) {
            clearTimeout(timer);
            resolve();
          }
        };
        server.close(error => {
          if (error) {
            clearTimeout(timer);
            reject(error);
          } else {
            serverClosed = true;
            checkClosed();
          }
        });
        // Only connections accepted by this fixture are destroyed.
        for (const socket of sockets) socket.destroy();
      });
      return closing;
    },
  };
}

export async function startUpstream(trace, phase) {
  let active = 0;
  const releases = new Set();
  const server = await listen((_req, res) => {
    active++;
    trace.add('upstream:started');
    let settled = false;
    const release = () => {
      if (!settled && !res.destroyed) {
        trace.add('upstream:release');
        res.end('done');
      }
    };
    releases.add(release);
    const settle = kind => {
      if (settled) return;
      settled = true;
      releases.delete(release);
      active--;
      trace.add('upstream:' + kind, { active });
    };
    res.once('finish', () => settle('completed'));
    res.once('close', () => settle(res.writableFinished ? 'completed' : 'aborted'));
    res.on('error', () => {}); // lifecycle evidence comes from close/finish
    if (phase === 'stream') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.write('chunk');
      trace.add('upstream:chunk');
    }
    // In pre-headers mode we intentionally do not send headers yet.
  });
  return {
    ...server,
    release() { for (const fn of releases) fn(); },
    active: () => active,
    pendingReleases: () => releases.size,
  };
}

export async function startProxy(trace, upstream, { cooperative, behavior, serverDeadlineMs }) {
  let active = 0;
  const hops = new Set();
  const timers = new Set();
  const server = await listen((_req, res) => {
    trace.add('proxy:received');
    res.on('error', () => {});
    if (behavior === 'early-failure') {
      trace.add('proxy:early-failure');
      res.writeHead(503).end('fixture infrastructure failure');
      return;
    }
    if (behavior === 'no-work') {
      trace.add('proxy:no-work');
      return; // barrier intentionally never arrives
    }

    active++;
    const controller = new AbortController();
    let deadline;
    let cancelled = false;
    let hop;
    let hopDone = false;
    const clearDeadline = () => {
      if (deadline) {
        clearTimeout(deadline);
        timers.delete(deadline);
        deadline = undefined;
      }
    };
    const finishHop = () => {
      if (hopDone) return;
      hopDone = true;
      active--;
      hops.delete(hop);
      clearDeadline();
      trace.add('proxy:released', { active });
    };
    const cancel = reason => {
      if (cancelled) return;
      cancelled = true;
      trace.add('proxy:cancel-observed', { reason, cooperative });
      // The only functional mutation is dropping propagation.
      if (cooperative) controller.abort(new Error(reason));
    };
    res.once('close', () => {
      clearDeadline();
      if (!res.writableFinished) cancel('client-disconnect');
    });

    hop = http.request({
      hostname: '127.0.0.1',
      port: upstream.port,
      path: '/work',
      method: 'GET',
      agent: false,
      signal: controller.signal,
    }, upstreamResponse => {
      if (!res.destroyed && !res.writableEnded && !res.headersSent) {
        res.writeHead(upstreamResponse.statusCode || 502);
      }
      upstreamResponse.on('data', chunk => {
        if (!res.destroyed && !res.writableEnded) res.write(chunk);
      });
      upstreamResponse.on('error', error => {
        trace.add('proxy:upstream-response-error', { code: error.code || 'ERROR' });
      });
      upstreamResponse.once('end', () => {
        trace.add('proxy:upstream-ended');
        if (!res.destroyed && !res.writableEnded) res.end();
      });
    });
    hops.add(hop);
    hop.on('error', error => {
      trace.add('proxy:upstream-error', { code: error.code || 'ERROR' });
      if (!res.destroyed && !res.writableEnded && !cancelled) res.writeHead(502).end('upstream error');
    });
    hop.once('close', finishHop);
    hop.end();

    if (serverDeadlineMs !== undefined) {
      deadline = setTimeout(() => {
        timers.delete(deadline);
        deadline = undefined;
        trace.add('proxy:deadline');
        cancel('server-deadline');
        if (!res.destroyed && !res.writableEnded && !res.headersSent) res.writeHead(504).end('deadline');
      }, serverDeadlineMs);
      timers.add(deadline);
    }
  });
  return {
    ...server,
    active: () => active,
    pendingTimers: () => timers.size,
    pendingHops: () => hops.size,
    async close() {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      for (const hop of hops) hop.destroy();
      await server.close();
    },
  };
}

export function startClient(trace, port) {
  let response;
  const req = http.request({ hostname: '127.0.0.1', port, path: '/search', agent: false }, res => {
    response = res;
    trace.add('client:headers', { status: res.statusCode });
    let first = true;
    res.on('data', () => {
      if (first) {
        trace.add('client:chunk');
        first = false;
      }
    });
    res.once('end', () => trace.add('client:completed', { status: res.statusCode }));
    res.once('close', () => trace.add('client:response-closed'));
    res.on('error', error => trace.add('client:response-error', { code: error.code || 'ERROR' }));
  });
  req.on('error', error => trace.add('client:error', { code: error.code || 'ERROR' }));
  req.once('close', () => trace.add('client:closed'));
  req.end();
  return {
    disconnect(reason) {
      trace.add('client:disconnect', { reason });
      if (response && !response.destroyed) response.destroy();
      req.destroy();
    },
    close() {
      if (response && !response.destroyed) response.destroy();
      if (!req.destroyed) req.destroy();
    },
  };
}
