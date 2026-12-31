import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { HttpScope, defineContract, runProtocolContract, stalledUpstream, resultJSON } from 'cancel-contract';

test('HTTP scope waits for an async response callback and reports a late failure',async()=>{
  const scope=new HttpScope();
  const target=await scope.listen((_req,res)=>{res.end('ok');});
  const exchange=scope.request(target,'/',{async onResponse(){await delay(80);throw new Error('private callback error');}});
  await exchange.closed;
  await assert.rejects(scope.close(),/HTTP scope cleanup failed/);
  assert.deepEqual(scope.resources(),{servers:0,serverSockets:0,exchanges:0,timers:0});
});

test('HTTP scope waits for an async server handler even after its response closes',async()=>{
  const scope=new HttpScope();
  const target=await scope.listen(async(_req,res)=>{res.end('ok');await delay(80);throw new Error('private handler error');});
  const exchange=scope.request(target);
  await exchange.closed;
  await assert.rejects(scope.close(),/HTTP scope cleanup failed/);
  assert.deepEqual(scope.resources(),{servers:0,serverSockets:0,exchanges:0,timers:0});
});

test('protocol scope reports a handler rejection after a successful response',async()=>{
  const contract=defineContract({action:'connected',withinMs:500,cleanupTimeoutMs:2000,
    barriers:['upstream'],operations:[{id:'upstream',policy:'should-complete',
      capabilities:['started','completed','cancelled','failed','released'],required:['released']}]});
  const result=await runProtocolContract(contract,{protocol:'http2',async prepare(ctx){
    const upstream=await stalledUpstream(ctx.http,ctx.probe('upstream'));
    const target=await ctx.listenHttp2(async stream=>{
      const exchange=ctx.http.request(upstream.target,'/',{onResponse(res){stream.respond({':status':200});res.pipe(stream);}});
      await exchange.closed;await delay(700);throw new Error('private protocol error');
    });
    return {target,waitForStarted:signal=>upstream.waitForStarted(signal),complete:()=>{upstream.release();}};
  }});
  assert.equal(result.status,'CLEANUP_FAILURE',resultJSON(result));
  assert.equal(result.assessment.status,'PASS');
  assert.doesNotMatch(resultJSON(result),/private protocol error/);
});

test('a never-settling callback causes bounded cleanup failure, not PASS',async()=>{
  let finish,scope;
  const gate=new Promise(resolve=>{finish=resolve;});
  const contract=defineContract({action:'connected',withinMs:600,cleanupTimeoutMs:150,
    barriers:['upstream'],operations:[{id:'upstream',policy:'should-complete',
      capabilities:['started','completed','cancelled','failed','released'],required:['released']}]});
  try{
    const {runHttpContract}=await import('cancel-contract');
    const result=await runHttpContract(contract,{phase:'pre-headers',async prepare(ctx){
      scope=ctx.scope;
      const upstream=await stalledUpstream(scope,ctx.probe('upstream'));
      const target=await scope.listen((_req,res)=>{
        scope.request(upstream.target,'/',{onResponse(response){response.pipe(res);return gate;}});
      });
      return {target,waitForStarted:signal=>upstream.waitForStarted(signal),complete:()=>{upstream.release();}};
    }});
    assert.equal(result.status,'CLEANUP_FAILURE',resultJSON(result));
    assert.equal(result.assessment.status,'PASS');
    assert.equal(result.cleanupFinding?.code,'CLEANUP_TIMEOUT');
  }finally{
    finish();
    await scope?.close();
  }
});

test('a synchronous status read that exceeds its timeout cannot establish a start',async()=>{
  const {performance}=await import('node:perf_hooks');
  const {watchOperation}=await import('cancel-contract');
  const events=[];
  const observer=watchOperation({
    emit(signal){events.push(['signal',signal]);return true;},
    unavailable(signal){events.push(['unavailable',signal]);return true;}
  },{readTimeoutMs:5,intervalMs:5,maxLifetimeMs:1000,read(){
    const until=performance.now()+35;
    while(performance.now()<until){ /* simulate a blocking driver */ }
    return {state:'running',released:false};
  }});
  try{
    await assert.rejects(observer.waitForStarted(new AbortController().signal));
    assert.ok(!events.some(([kind,signal])=>kind==='signal'&&signal==='started'));
    assert.ok(events.some(([kind,signal])=>kind==='unavailable'&&signal==='started'));
  }finally{await observer.close();}
});

test('tracked callback overload fails closed and consumes rejected promises',async()=>{
  const {TrackedTasks}=await import('../../dist/http/tasks.js');
  let fault=0,finish;
  const gate=new Promise(resolve=>{finish=resolve;});
  const tasks=new TrackedTasks(()=>{fault++;});
  for(let i=0;i<512;i++)tasks.track(gate,()=>{});
  assert.throws(()=>tasks.track(Promise.reject(new Error('private overflow')),()=>{}),/task limit/);
  assert.ok(fault>0);
  finish();
  await tasks.drain();
});
