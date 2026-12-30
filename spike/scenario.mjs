import { ledger, startUpstream, startProxy, startClient } from './fixtures.mjs';

const DEFAULTS = {
  cooperative: true,
  action: 'disconnect',
  phase: 'pre-headers',
  behavior: 'normal',
  observationMs: 400,
  startTimeoutMs: 1500,
  serverDeadlineMs: 400,
};

export async function runScenario(options = {}) {
  const config = { ...DEFAULTS, ...options };
  const trace = ledger();
  let upstream;
  let proxy;
  let client;
  let status = 'INFRA_FAILURE';
  let reason = 'scenario did not complete';
  let observation;
  let evidence;

  const set = (next, why) => { status = next; reason = why; };

  try {
    upstream = await startUpstream(trace, config.phase);
    proxy = await startProxy(trace, upstream, {
      cooperative: config.cooperative,
      behavior: config.behavior,
      serverDeadlineMs: config.action === 'server-deadline' ? config.serverDeadlineMs : undefined,
    });
    client = startClient(trace, proxy.port);

    const barrier = await trace.wait(
      ['upstream:started', 'proxy:early-failure', 'client:error', 'client:completed'],
      config.startTimeoutMs,
    );
    if (!barrier) {
      set('INVALID_SCENARIO', 'downstream-start barrier absent');
    } else if (barrier.name !== 'upstream:started') {
      set('INFRA_FAILURE', 'operation failed before dependency began: ' + barrier.name);
    } else {
      const streamReady = config.phase !== 'stream' ||
        await trace.wait('client:chunk', config.startTimeoutMs);
      if (!streamReady) {
        set('INVALID_SCENARIO', 'stream chunk barrier absent');
      } else if (config.action === 'complete') {
        upstream.release();
        const done = await trace.wait('client:completed', config.startTimeoutMs);
        const closed = await trace.wait('proxy:released', config.startTimeoutMs);
        if (done?.status === 200 && trace.get('upstream:completed') && closed &&
            upstream.active() === 0 && proxy.active() === 0 && !trace.get('proxy:cancel-observed')) {
          set('PASS', 'connected control completed normally');
        } else {
          set('CONTRACT_VIOLATION', 'connected control did not finish/release normally');
        }
      } else {
        let actionEvent;
        if (config.action === 'disconnect') {
          client.disconnect('intentional-disconnect');
          actionEvent = trace.get('client:disconnect');
        } else if (config.action === 'client-deadline') {
          // Timer intentionally drives the action, never guesses when work started.
          await new Promise(resolve => setTimeout(resolve, 25));
          trace.add('client:deadline');
          client.disconnect('client-deadline');
          actionEvent = trace.get('client:disconnect');
        } else if (config.action === 'server-deadline') {
          actionEvent = await trace.wait('proxy:deadline', config.startTimeoutMs);
        }
        if (!actionEvent || actionEvent.ms < barrier.ms || (streamReady !== true && streamReady.ms > actionEvent.ms)) {
          set('INVALID_SCENARIO', 'requested cancellation action did not occur');
        } else {
          const remaining = () => Math.max(0, config.observationMs -
            Math.ceil(trace.now() - actionEvent.ms));
          // Required events must BOTH occur in the bounded observation.
          const stopped = await trace.wait(['upstream:aborted', 'upstream:completed'], remaining());
          const released = stopped ? await trace.wait('proxy:released', remaining()) : trace.get('proxy:released');
          const cause = trace.get('proxy:cancel-observed');
          const status504 = config.action !== 'server-deadline' ||
            (await trace.wait('client:completed', config.observationMs))?.status === 504;

          observation = {
            boundMs: config.observationMs,
            actionMs: actionEvent.ms,
            upstreamActive: upstream.active(),
            proxyActive: proxy.active(),
            abortLatencyMs: stopped?.name === 'upstream:aborted'
              ? Number((stopped.ms - actionEvent.ms).toFixed(3)) : null,
          };
          const expectedCause = config.action === 'server-deadline' ? 'server-deadline' : 'client-disconnect';
          const inBound = e => e && e.ms >= actionEvent.ms && e.ms - actionEvent.ms <= config.observationMs;
          if (stopped?.name === 'upstream:aborted' &&
              inBound(stopped) && inBound(released) &&
              cause?.reason === expectedCause && inBound(cause) && status504 &&
              upstream.active() === 0 && proxy.active() === 0 &&
              !trace.get('upstream:completed')) {
            set('PASS', 'downstream independently observed abort and request-owned release');
          } else {
            set('CONTRACT_VIOLATION', 'downstream cancellation/release not evidenced within the bound');
          }
        }
      }
    }
    // Capture assertions BEFORE teardown. Forced cleanup must never satisfy the contract.
    evidence = trace.snapshot();
  } catch (error) {
    set('INFRA_FAILURE', error.message);
    evidence = trace.snapshot();
  } finally {
    trace.add('cleanup:started');
    client?.close();
    const settled = await Promise.allSettled([proxy?.close(), upstream?.close()]);
    for (const outcome of settled) {
      if (outcome.status === 'rejected') set('CLEANUP_FAILURE', outcome.reason.message);
    }
    // Close events from outgoing client hop can trail server callback. Wait for a
    // concrete release barrier when a hop was started, never a speculative sleep.
    if (proxy?.active() && !(await trace.wait('proxy:released', 1500))) {
      set('CLEANUP_FAILURE', 'proxy outgoing hop did not release');
    }
    if (upstream?.active() && !(await trace.wait(['upstream:aborted','upstream:completed'], 1500))) {
      set('CLEANUP_FAILURE', 'upstream request did not release');
    }
    if (client && !(await trace.wait('client:closed', 1500))) {
      set('CLEANUP_FAILURE', 'owned client did not close');
    }
    trace.add('cleanup:finished', {
      upstreamActive: upstream?.active() ?? 0,
      proxyActive: proxy?.active() ?? 0,
      upstreamSockets: upstream?.sockets() ?? 0,
      proxySockets: proxy?.sockets() ?? 0,
      releases: upstream?.pendingReleases() ?? 0,
      timers: proxy?.pendingTimers() ?? 0,
      hops: proxy?.pendingHops() ?? 0,
      waiters: trace.listenerCount(),
      clientPending: client && !trace.get('client:closed') ? 1 : 0,
    });
    const cleanup = trace.get('cleanup:finished');
    if (['upstreamActive','proxyActive','upstreamSockets','proxySockets','releases','timers','hops','waiters','clientPending']
        .some(key => cleanup[key] !== 0)) {
      set('CLEANUP_FAILURE', 'owned fixture counters were not zero after teardown');
    }
  }

  return {
    config,
    status,
    reason,
    observation,
    evidence,
    cleanup: trace.get('cleanup:finished'),
    timeline: trace.snapshot(),
  };
}
