import test from 'node:test';
import assert from 'node:assert/strict';
import { defineContract, HttpScope, runHttpContract, stalledUpstream, assertContract, ContractAssertionError, resultJSON } from 'cancel-contract';
import { setTimeout as delay } from 'node:timers/promises';

const zero={servers:0,serverSockets:0,exchanges:0,timers:0};
const capabilities=['started','cancelled','completed','released','failed'];
function fixtureContract(action='disconnect'){
  return defineContract({action,withinMs:200,barriers:['work'],operations:[
    {id:'work',policy:action==='connected'?'should-complete':'should-cancel',capabilities,required:['released']},
  ]});
}
function direct(overrides={}){
  return {phase:'pre-headers',async prepare({scope,probe}){
    const fixture=await stalledUpstream(scope,probe('work'));
    return {target:fixture.target,waitForStarted:s=>fixture.waitForStarted(s),
      complete(){fixture.release();},...overrides};
  }};
}
test('HTTP options reject typos, invalid path and getters before invoking prepare',async()=>{
  let prepared=0,accessed=0;
  const base={phase:'pre-headers',prepare(){prepared++;throw new Error('must not be invoked');}};
  for(const bad of [
    {...base,barrierTimeoutMS:50},
    {...base,path:'http://example.invalid'},
    {...base,clientDeadlineMs:'25'},
    {...base,get phase(){accessed++;return 'pre-headers';}},
    {...base,cleanup:'not-callback'},
  ]){
    await assert.rejects(runHttpContract(fixtureContract(),bad),TypeError);
  }
  assert.equal(prepared,0);assert.equal(accessed,0);
});
test('in-flight HTTP config is snapshotted; caller mutation cannot change trigger phase',async()=>{
  const opts=direct();
  const resultPromise=runHttpContract(fixtureContract(),opts);
  opts.phase='stream';opts.prepare=()=>{throw new Error('unexpected');};
  const result=await resultPromise;
  assert.equal(result.status,'PASS',resultJSON(result));assert.equal(result.transport.phase,'pre-headers');
  assert.deepEqual(result.transport.cleanupResources,zero);
});
test('malformed prepared scenario is rejected and cleans partial setup',async()=>{
  const r=await runHttpContract(fixtureContract(),{phase:'pre-headers',async prepare({scope}){
    const target=await scope.listen((_req,res)=>res.end());
    return {target,waitForStarted:null};
  }});
  assert.equal(r.status,'INFRA_FAILURE');assert.equal(r.actionMs,null);assert.deepEqual(r.transport.cleanupResources,zero);
});
test('actual async completion hook can finish normally',async()=>{
  const r=await runHttpContract(fixtureContract('connected'),{phase:'pre-headers',async prepare({scope,probe}){
    const f=await stalledUpstream(scope,probe('work'));
    return {target:f.target,waitForStarted:s=>f.waitForStarted(s),async complete(){await delay(5);f.release();}};
  }});
  assert.equal(r.status,'PASS',resultJSON(r));assert.equal(r.transport.statusCode,200);assert.deepEqual(r.transport.cleanupResources,zero);
});
test('rejecting async completion hook is infrastructure failure, no unhandled rejection',async()=>{
  const r=await runHttpContract(fixtureContract('connected'),direct({async complete(){await Promise.resolve();throw new Error('RAW_SECRET');}}));
  assert.equal(r.status,'INFRA_FAILURE');assert.equal(r.cleanup,'passed');assert.deepEqual(r.transport.cleanupResources,zero);
  assert.doesNotMatch(resultJSON(r),/RAW_SECRET/);
});
test('rejecting async server deadline hook is infrastructure failure, not a timeout or unhandled rejection',async()=>{
  const r=await runHttpContract(fixtureContract('server-deadline'),direct({async armServerDeadline(){await Promise.resolve();throw new Error('RAW_SECRET');}}));
  assert.equal(r.status,'INFRA_FAILURE');assert.ok(r.assessment.findings.some(f=>f.code==='ACTION_ERROR'));
  assert.deepEqual(r.transport.cleanupResources,zero);assert.doesNotMatch(resultJSON(r),/RAW_SECRET/);
});
test('scope does not accept typoed, accessor or malformed exchange settings',async()=>{
  const scope=new HttpScope();let accessed=0;
  try{
    const t=await scope.listen((_req,res)=>res.end());
    for(const options of [{signal:new AbortController().signal},{expectedStatus:'200'},{onResponse:123},
      {get expectedStatus(){accessed++;return 200;}},{probe:{emit(){}}}]){
      assert.throws(()=>scope.request(t,'/',options),TypeError);
    }
    assert.equal(accessed,0);assert.equal(scope.resources().exchanges,0);
  }finally{await scope.close();}
  assert.deepEqual(scope.resources(),zero);
});
test('unexpected rejected async handler fails scope verification, handles still close',async()=>{
  const scope=new HttpScope();
  const target=await scope.listen(async(_req,res)=>{res.end('ok');throw new Error('RAW_SECRET');});
  const exchange=scope.request(target);
  await exchange.closed;
  await assert.rejects(scope.close(),/HTTP scope cleanup failed/);
  assert.deepEqual(scope.resources(),zero);
});
test('response callback rejection fails scope verification without unhandled rejection',async()=>{
  const scope=new HttpScope(),target=await scope.listen((_req,res)=>res.end('ok'));
  const exchange=scope.request(target,'/',{async onResponse(){await Promise.resolve();throw new Error('RAW_SECRET');}});
  await exchange.closed;
  await assert.rejects(scope.close(),/HTTP scope cleanup failed/);
  assert.deepEqual(scope.resources(),zero);
});
test('throwing custom fixture probe fails closed without crashing lifecycle events',async()=>{
  const scope=new HttpScope();
  const f=await stalledUpstream(scope,{emit(){throw new Error('RAW_SECRET');},unavailable(){return false;}});
  const exchange=scope.request(f.target);
  assert.ok(await exchange.connected);await f.waitForStarted(new AbortController().signal);
  f.release();await exchange.closed;
  await assert.rejects(scope.close(),/HTTP scope cleanup failed/);
  assert.equal(f.active(),0);assert.deepEqual(scope.resources(),zero);
});
test('async scope timer is refused as fault and rejection consumed',async()=>{
  const scope=new HttpScope();
  let invoked;
  const didRun=new Promise(resolve=>{invoked=resolve;});
  scope.after(5,async()=>{invoked();throw new Error('RAW_SECRET');});
  await didRun;await assert.rejects(scope.close(),/HTTP scope cleanup failed/);
  assert.deepEqual(scope.resources(),zero);
});
test('timer capacity fails closed and does not affect another scope',async()=>{
  const a=new HttpScope(),b=new HttpScope();
  try{
    for(let i=0;i<256;i++)a.after(60_000,()=>{});
    assert.throws(()=>a.after(60_000,()=>{}),/resource limit/);
    await assert.rejects(a.close(),/cleanup failed/);assert.deepEqual(a.resources(),zero);
    const target=await b.listen((_req,res)=>res.end('ok'));
    const e=b.request(target);assert.equal(await e.terminal,'completed');await e.closed;
  }finally{await b.close();}
  assert.deepEqual(b.resources(),zero);
});
test('listener limit prevents unbounded fixture creation and closes every owned server',async()=>{
  const scope=new HttpScope();
  for(let i=0;i<64;i++)await scope.listen((_req,res)=>res.end());
  await assert.rejects(scope.listen(()=>{}),/resource limit/);
  await assert.rejects(scope.close(),/cleanup failed/);
  assert.deepEqual(scope.resources(),zero);
});
test('close overlapping pending listener setup drains the listener and is idempotent',async()=>{
  const scope=new HttpScope();
  const listening=scope.listen((_req,res)=>res.end());
  const closing=scope.close();assert.equal(closing,scope.close());
  await assert.rejects(listening,/unavailable/);await closing;
  assert.deepEqual(scope.resources(),zero);
});
test('assertion rejects a malformed PASS without a complete action timeline or boundary',async()=>{
  const r=await runHttpContract(fixtureContract(),direct());
  assert.equal(r.status,'PASS');assert.equal(assertContract(r),r);
  for(const bad of [
    {...r,timeline:r.timeline.filter(e=>e.kind!=='action')},
    {...r,deadlineMs:null},
    {...r,observationClosedMs:r.actionMs},
    {...r,operations:[]},
    {...r,timeline:r.timeline.map((e,i)=>i===1?{...e,seq:1}:e)},
  ])assert.throws(()=>assertContract(bad),ContractAssertionError);
});
