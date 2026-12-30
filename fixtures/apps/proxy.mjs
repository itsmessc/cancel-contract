import { defineContract, runHttpContract, stalledUpstream } from '../../dist/index.js';

const capabilities = ['started','cancelled','completed','released','failed'];
export function proxyContract(action, overrides = {}) {
  const policy = action === 'connected' ? 'should-complete' : 'should-cancel';
  return defineContract({
    action, withinMs: 180, setupTimeoutMs: 1500, actionTimeoutMs: 1000, cleanupTimeoutMs: 1500,
    barriers: ['upstream','proxy'],
    operations: ['upstream','proxy'].map(id => ({ id,policy,capabilities,required:['released'] })),
    ...overrides,
  });
}
/** Only the propagation branch differs between cooperative and broken applications. */
export async function proxyScenario({
  action = 'disconnect', phase = 'pre-headers', cooperative = true,
  behavior = 'normal', options = {}, contractOverrides = {},
} = {}) {
  let fixture;
  const result = await runHttpContract(proxyContract(action, contractOverrides), {
    phase, barrierTimeoutMs: 300,
    ...(action === 'client-deadline' ? {clientDeadlineMs: 15} : {}),
    async prepare({scope,probe}) {
      fixture = await stalledUpstream(scope,probe('upstream'),phase);
      const hopProbe = probe('proxy');
      let triggerDeadline;
      const target = await scope.listen((_req,res) => {
        if (behavior === 'no-work') return;
        if (behavior === 'early-failure') {res.writeHead(503).end();return;}
        let cancelled = false;
        const cancel = () => {
          if (cancelled) return;
          cancelled = true;
          if (cooperative) hop.abort();
        };
        const hop = scope.request(fixture.target,'/work',{
          probe:hopProbe,
          onResponse(upstreamResponse){
            if (!res.destroyed && !res.writableEnded && !res.headersSent) res.writeHead(upstreamResponse.statusCode || 502);
            upstreamResponse.on('data',chunk=>{if(!res.destroyed && !res.writableEnded)res.write(chunk);});
            upstreamResponse.once('end',()=>{if(!res.destroyed&&!res.writableEnded)res.end();});
          },
        });
        res.once('close',()=>{if(!res.writableFinished)cancel();});
        triggerDeadline = mark => {
          scope.after(15,()=>{
            if(!mark())return;
            cancel();
            if(!res.destroyed&&!res.writableEnded&&!res.headersSent)res.writeHead(behavior==='wrong-status'?502:504).end();
          });
        };
      });
      return {
        target,
        waitForStarted:signal=>fixture.waitForStarted(signal),
        complete:()=>{if(!fixture.release())throw new Error('Release did not occur');},
        armServerDeadline(mark){if(!triggerDeadline)throw new Error('App not started');triggerDeadline(mark);},
      };
    },
    ...options,
  });
  return {result,active:fixture?.active() ?? 0};
}
