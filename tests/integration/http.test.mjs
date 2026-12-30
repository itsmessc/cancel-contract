import test from 'node:test';
import assert from 'node:assert/strict';
import { defineContract, HttpScope, runHttpContract, stalledUpstream, resultJSON } from '../../dist/index.js';
import { proxyScenario } from '../../fixtures/apps/proxy.mjs';

function assertClean(result,active=0) {
  assert.equal(result.cleanup,'passed',resultJSON(result));
  assert.deepEqual(result.transport.cleanupResources,{servers:0,serverSockets:0,exchanges:0,timers:0});
  assert.equal(active,0);
}
function assertActual(result,expected) {
  assert.equal(result.status,expected,resultJSON(result));
  assert.equal(result.timeline.filter(e=>e.kind==='action').length,1);
  assert.ok(result.actionMs!==null && result.observationClosedMs>=result.deadlineMs);
  const starts=result.timeline.filter(e=>e.kind==='signal'&&e.signal==='started');
  assert.equal(starts.length,3);
  assert.ok(starts.every(e=>e.seq<result.timeline.find(e=>e.kind==='action').seq));
}
for(const phase of ['pre-headers','stream']) {
  for(const action of ['disconnect','client-deadline','connected']) {
    for(const cooperative of [true,false]) {
      test([phase,action,cooperative?'healthy':'broken'].join(' / '),async()=>{
        const {result,active}=await proxyScenario({phase,action,cooperative});
        assertClean(result,active);
        assertActual(result,action==='connected'||cooperative?'PASS':'CONTRACT_VIOLATION');
        if(action==='connected')assert.equal(result.transport.statusCode,200);
        else if(phase==='pre-headers')assert.equal(result.transport.statusCode,null);
        if(phase==='stream')assert.ok(result.transport.chunksSeen>=1);
        if(action!=='connected'&&!cooperative){
          assert.ok(result.assessment.findings.some(f=>f.code==='REQUIRED_MISSING'&&f.operation===1&&f.signal==='cancelled'));
          assert.ok(result.timeline.some(e=>e.phase==='cleanup'&&e.operation===1&&e.signal==='cancelled'));
          assert.ok(!result.timeline.some(e=>e.phase==='observation'&&e.operation===1&&e.signal==='cancelled'));
        }
      });
    }
  }
}
for(const cooperative of [true,false]){
  test('server-owned deadline '+(cooperative?'healthy':'broken'),async()=>{
    const {result,active}=await proxyScenario({action:'server-deadline',cooperative});
    assertClean(result,active); assertActual(result,cooperative?'PASS':'CONTRACT_VIOLATION');
    assert.equal(result.transport.statusCode,504);
    assert.equal(result.timeline.find(e=>e.kind==='action').action,'server-deadline');
  });
}
test('incorrect server deadline status is a real client contradiction',async()=>{
  const {result,active}=await proxyScenario({action:'server-deadline',behavior:'wrong-status'});
  assertClean(result,active); assertActual(result,'CONTRACT_VIOLATION');
  assert.equal(result.transport.statusCode,502);
  assert.ok(result.assessment.findings.some(f=>f.operation===result.transport.clientOperation&&f.signal==='failed'));
});
test('missing actual upstream-start barrier cannot trigger action',async()=>{
  const {result,active}=await proxyScenario({behavior:'no-work'});
  assertClean(result,active); assert.equal(result.status,'INVALID_SCENARIO',resultJSON(result));
  assert.equal(result.actionMs,null);
});
test('unrelated early HTTP failure is not cancellation evidence',async()=>{
  const {result,active}=await proxyScenario({behavior:'early-failure'});
  assertClean(result,active); assert.equal(result.status,'INFRA_FAILURE',resultJSON(result));
  assert.equal(result.actionMs,null); assert.equal(result.transport.statusCode,503);
});
test('parallel good and broken simulations retain independent ledgers and clean resources',async()=>{
  const cases=await Promise.all(Array.from({length:8},(_,i)=>proxyScenario({cooperative:i%2===0,phase:i%3===0?'stream':'pre-headers'})));
  cases.forEach(({result,active},i)=>{assertClean(result,active);assertActual(result,i%2===0?'PASS':'CONTRACT_VIOLATION');});
});
const capabilities=['started','cancelled','completed','released','failed'];
function contract(overrides={}){
  return defineContract({action:'disconnect',withinMs:100,setupTimeoutMs:800,actionTimeoutMs:500,cleanupTimeoutMs:1000,
    barriers:['work'],operations:[{id:'work',policy:'should-cancel',capabilities,required:['released']}],...overrides});
}
test('actual fixture cannot pass without a declared forbidden-signal capability',async()=>{
  const c=contract({operations:[{id:'work',policy:'should-cancel',capabilities:['started','cancelled','released']}]});
  const result=await runHttpContract(c,{phase:'pre-headers',async prepare({scope,probe}){
    const f=await stalledUpstream(scope,probe('work'));
    return {target:f.target,waitForStarted:signal=>f.waitForStarted(signal)};
  }});
  assertClean(result);assert.equal(result.status,'MISSING_CAPABILITY',resultJSON(result));
});
test('partial setup exception cleans listeners and timers',async()=>{
  const result=await runHttpContract(contract(),{phase:'pre-headers',async prepare({scope}){
    await scope.listen((_req,res)=>res.end());scope.after(50000,()=>{});
    throw new Error('secret-token');
  }});
  assertClean(result);assert.equal(result.status,'INFRA_FAILURE');assert.doesNotMatch(resultJSON(result),/secret-token/);
});
test('setup timeout cleans even when driver continues waiting',async()=>{
  let finish,scopeRef;
  const result=await runHttpContract(contract({setupTimeoutMs:80}),{phase:'pre-headers',async prepare({scope}){
    scopeRef=scope;await scope.listen((_req,res)=>res.end());scope.after(50000,()=>{});
    await new Promise(resolve=>{finish=resolve;});throw new Error('late');
  }});
  assertClean(result);assert.equal(result.status,'INFRA_FAILURE');
  await assert.rejects(scopeRef.listen(()=>{}),/closed/);finish();
});
test('wrong pre-headers phase is rejected, no cancellation action',async()=>{
  const result=await runHttpContract(contract(),{phase:'pre-headers',async prepare({scope,probe}){
    const f=await stalledUpstream(scope,probe('work'),'stream');
    // Ensure the readiness callback is delayed until client receives headers.
    return {target:f.target,waitForStarted:async signal=>{await f.waitForStarted(signal);await new Promise(r=>setTimeout(r,40));}};
  }});
  assertClean(result);assert.equal(result.status,'INVALID_SCENARIO',resultJSON(result));assert.equal(result.actionMs,null);
});
test('mid-stream without receiving a chunk is an invalid scenario',async()=>{
  const result=await runHttpContract(contract(),{phase:'stream',barrierTimeoutMs:100,async prepare({scope,probe}){
    const f=await stalledUpstream(scope,probe('work'),'pre-headers');
    return {target:f.target,waitForStarted:signal=>f.waitForStarted(signal)};
  }});
  assertClean(result);assert.equal(result.status,'INVALID_SCENARIO',resultJSON(result));assert.equal(result.actionMs,null);
});
test('server deadline source which never fires times out and cleans scope',async()=>{
  const c=contract({action:'server-deadline',actionTimeoutMs:60});
  const result=await runHttpContract(c,{phase:'pre-headers',async prepare({scope,probe}){
    const f=await stalledUpstream(scope,probe('work'));
    return {target:f.target,waitForStarted:signal=>f.waitForStarted(signal),armServerDeadline(){}};
  }});
  assertClean(result);assert.equal(result.status,'INFRA_FAILURE',resultJSON(result));assert.equal(result.actionMs,null);
});
test('scope rejects forged targets, foreign scopes, and nonorigin-form paths before opening exchanges',async()=>{
  const a=new HttpScope(),b=new HttpScope();
  try{
    const t=await a.listen((_req,res)=>res.end());
    assert.throws(()=>b.request(t),/scope/);
    assert.throws(()=>a.request({url:'http://127.0.0.1:80'}),/scope/);
    for(const p of ['http://example.test','//example.test','/a#b','/a\r\nHost:x','/a\\b'])assert.throws(()=>a.request(t,p),/origin-form/);
    assert.equal(a.resources().exchanges,0);
  }finally{await Promise.all([a.close(),b.close()]);}
  assert.deepEqual(a.resources(),{servers:0,serverSockets:0,exchanges:0,timers:0});
});
test('redirect is not followed; only scoped server receives request',async()=>{
  const scope=new HttpScope();let received=0;
  try{
    const other=await scope.listen((_req,res)=>{received++;res.end();});
    const redirect=await scope.listen((_req,res)=>res.writeHead(302,{location:other.url}).end());
    const exchange=scope.request(redirect,'/',{expectedStatus:302});
    assert.equal(await exchange.terminal,'completed');await exchange.closed;assert.equal(received,0);
  }finally{await scope.close();}
});
test('cleanup hook failure preserves assessment while owned HTTP handles are released',async()=>{
  const {result,active}=await proxyScenario({options:{cleanup(){throw new Error('secret');}}});
  assert.equal(result.status,'CLEANUP_FAILURE');assert.equal(result.assessment.status,'PASS');
  assert.deepEqual(result.transport.cleanupResources,{servers:0,serverSockets:0,exchanges:0,timers:0});assert.equal(active,0);
});
