import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { assertCancellation, ContractAssertionError } from 'cancel-contract';
import { createApp } from '../../examples/node-http/app.mjs';

test('parallel healthy and broken routes keep independent evidence and release all owned resources',async()=>{
  const cases=Array.from({length:12},(_,i)=>({broken:i%3===0,phase:i%2===0?'stream':'pre-headers',
    action:i%4===0?'client-deadline':'disconnect'}));
  const results=await Promise.allSettled(cases.map(c=>assertCancellation({
    app:url=>createApp(url,{broken:c.broken}),path:'/search',
    phase:c.phase,action:c.action,withinMs:700,controlWithinMs:1400,
    ...(c.action==='client-deadline'?{clientDeadlineMs:30}:{})
  })));
  const zero={servers:0,serverSockets:0,exchanges:0,timers:0};
  for(const [i,result] of results.entries()){
    if(cases[i].broken){
      assert.equal(result.status,'rejected','broken case '+i+' must fail');
      assert.ok(result.reason instanceof ContractAssertionError);
      assert.equal(result.reason.result.status,'CONTRACT_VIOLATION');
      assert.deepEqual(result.reason.result.transport.cleanupResources,zero);
    }else{
      assert.equal(result.status,'fulfilled','healthy case '+i+' must pass: '+(result.reason?.message??''));
      assert.equal(result.value.connected.status,'PASS');
      assert.equal(result.value.cancellation.status,'PASS');
      for(const run of Object.values(result.value))assert.deepEqual(run.transport.cleanupResources,zero);
    }
  }
});

test('WebSocket peer remains optional and explicitly declared for strict workspace installers',()=>{
  const manifest=JSON.parse(readFileSync(new URL('../../package.json',import.meta.url),'utf8'));
  assert.deepEqual(manifest.peerDependencies,{ws:'^8.18.3'});
  assert.deepEqual(manifest.peerDependenciesMeta,{ws:{optional:true}});
  assert.equal(manifest.dependencies,undefined);
});
