import test from 'node:test';
import assert from 'node:assert/strict';
import { runContract, defineContract, resultJSON, formatResult } from '../../dist/index.js';
import { setTimeout as wait } from 'node:timers/promises';

const contract = (overrides={}) => defineContract({
  action:'disconnect', withinMs:20, setupTimeoutMs:250,actionTimeoutMs:250,cleanupTimeoutMs:250,
  barriers:['work'], operations:[{ id:'work', policy:'should-cancel', capabilities:['started','cancelled','completed','failed','released'], required:['released'] }], ...overrides,
});
function driver({ broken=false, ...overrides }={}) {
  return {
    setup(ctx){ctx.probe('work').emit('started');},
    action(ctx){ctx.markAction('disconnect'); if(!broken){ctx.probe('work').emit('cancelled');ctx.probe('work').emit('released');}},
    cleanup(){}, ...overrides,
  };
}
test('healthy, broken and concurrent scenarios; always observe entire window', async () => {
  const [a,b] = await Promise.all([runContract(contract(),driver()),runContract(contract(),driver({broken:true}))]);
  assert.equal(a.status,'PASS'); assert.equal(b.status,'CONTRACT_VIOLATION');
  assert.ok(a.observationClosedMs >= a.deadlineMs);
  assert.equal(a.cleanup,'passed');
});
test('forbidden evidence later in full window is not missed by early success', async () => {
  let pending;
  const c=contract({withinMs:100});
  const r=await runContract(c,driver({
    action(ctx){ctx.markAction('disconnect');const p=ctx.probe('work');p.emit('cancelled');p.emit('released');pending=setTimeout(()=>p.emit('completed'),5);},
    cleanup(){clearTimeout(pending);},
  }));
  assert.equal(r.status,'CONTRACT_VIOLATION');
});
test('missing start skips action and still cleans up', async () => {
  let invoked=false,cleaned=false;
  const r=await runContract(contract(),driver({setup(){},action(){invoked=true;},cleanup(){cleaned=true;}}));
  assert.equal(invoked,false);assert.equal(cleaned,true);assert.equal(r.status,'INVALID_SCENARIO');
});
test('missing action is invalid and preserves observed start', async () => {
  const r=await runContract(contract(),driver({action(){}}));
  assert.equal(r.status,'INVALID_SCENARIO');assert.equal(r.timeline[0].signal,'started');
});
test('settled setup/action rejections are infrastructure failure, never leak errors', async () => {
  for(const phase of ['setup','action']){
    let cleaned=false;
    const r=await runContract(contract(),driver({
      [phase](){throw new Error('https://private.invalid/?token=SUPERSECRET');}, cleanup(){cleaned=true;},
    }));
    assert.equal(r.status,'INFRA_FAILURE');assert.equal(cleaned,true);assert.doesNotMatch(resultJSON(r),/SUPERSECRET|private\.invalid/);
    assert.doesNotMatch(formatResult(r),/SUPERSECRET/);
    assert.ok(r.assessment.findings.some(f=>f.code===phase.toUpperCase()+'_ERROR'));
  }
});
test('timeout aborts phase; late rejection is consumed and cleanup runs', async () => {
  for(const phase of ['setup','action']){
    let aborted=false,cleaned=false;
    const r=await runContract(contract({setupTimeoutMs:50,actionTimeoutMs:50}),driver({
      [phase](ctx){return new Promise((_,reject)=>ctx.signal.addEventListener('abort',()=>{aborted=true;reject(new Error('secret'));},{once:true}));},
      cleanup(){cleaned=true;},
    }));
    assert.equal(r.status,'INFRA_FAILURE');assert.equal(aborted,true);assert.equal(cleaned,true);
    assert.ok(r.assessment.findings.some(f=>f.code===phase.toUpperCase()+'_TIMEOUT'));
  }
});
test('noncooperative callback cannot hold up runner; late evidence rejected after closure', async () => {
  let probe,release;
  const r=await runContract(contract({setupTimeoutMs:30}),driver({
    setup(ctx){probe=ctx.probe('work');return new Promise(resolve=>{release=resolve;});},
  }));
  assert.equal(r.status,'INFRA_FAILURE');assert.equal(probe.emit('started'),false); release();
});
test('cleanup cannot change violation; cleanup exception preserves original assessment', async () => {
  const r=await runContract(contract(),driver({broken:true,cleanup(ctx){ctx.probe('work').emit('cancelled');ctx.probe('work').emit('released');throw new Error('private');}}));
  assert.equal(r.status,'CLEANUP_FAILURE');assert.equal(r.assessment.status,'CONTRACT_VIOLATION');assert.equal(r.cleanupFinding.code,'CLEANUP_ERROR');
  assert.ok(r.timeline.some(e=>e.phase==='cleanup')); assert.doesNotMatch(resultJSON(r),/private/);
});
test('cleanup after passing observation is separately bounded and abortable', async () => {
  let aborted=false;
  const r=await runContract(contract({cleanupTimeoutMs:30}),driver({
    cleanup(ctx){return new Promise(resolve=>ctx.signal.addEventListener('abort',()=>{aborted=true;resolve();},{once:true}));},
  }));
  assert.equal(r.status,'CLEANUP_FAILURE');assert.equal(r.assessment.status,'PASS');assert.equal(r.cleanupFinding.code,'CLEANUP_TIMEOUT');assert.equal(aborted,true);
});
test('asynchronous observation during actual window is accepted', async () => {
  let pending;
  const r=await runContract(contract({withinMs:100}),driver({
    async setup(ctx){await wait(5);ctx.probe('work').emit('started');},
    action(ctx){ctx.markAction('disconnect');const p=ctx.probe('work');pending=setTimeout(()=>{p.emit('cancelled');p.emit('released');},5);},
    cleanup(){clearTimeout(pending);},
  }));
  assert.equal(r.status,'PASS');
});
