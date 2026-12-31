import test from 'node:test';
import assert from 'node:assert/strict';
import { createCancellationTester, assertCancellation } from 'cancel-contract';

test('seeded invalid paths and options never start the application',async()=>{
  let calls=0;
  const app=()=>{calls++;throw new Error('must not start');};
  const check=createCancellationTester({app});
  const badPaths=['','https://example.invalid/','//example.invalid/','/x#fragment',
    '/x\\y','/x\r\nInjected: yes','/x\0','/'+ 'a'.repeat(2048),null,42,{},[]];
  let seed=1717;
  const next=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed;};
  for(let i=0;i<400;i++){
    const base=badPaths[next()%badPaths.length];
    const path=typeof base==='string'&&base.startsWith('/x')?base+String(next()):base;
    await assert.rejects(check(path),TypeError);
  }
  const invalidTimes=[0,-1,1.1,NaN,Infinity,60001,'10',null];
  for(const value of invalidTimes)for(const key of ['withinMs','controlWithinMs','clientDeadlineMs']){
    const options={app,[key]:value,...(key==='clientDeadlineMs'?{action:'client-deadline'}:{})};
    await assert.rejects(assertCancellation(options),TypeError);
  }
  for(const options of [
    {app,method:'GET',body:'x'},
    {app,method:'POST',phase:'upload',upload:{first:'',rest:'x'}},
    {app,method:'POST',body:'x',upload:{first:'a',rest:'b'}},
    {app,headers:{Host:'other.invalid'}},
    {app,headers:{'X-Test':'one','x-test':'two'}},
    {app,headers:{x:'bad\r\nheader'}},
    {app,body:'x'.repeat(65537),method:'POST'},
    {app,phase:'sse',upstreamResponse:{body:'invalid'}},
    {app,action:'disconnect',clientDeadlineMs:10},
    {app,unexpected:true}
  ])await assert.rejects(assertCancellation(options),TypeError);
  let getterCalls=0;
  const options={app,get path(){getterCalls++;return '/';}};
  await assert.rejects(assertCancellation(options),TypeError);
  assert.equal(getterCalls,0);
  assert.equal(calls,0);
});
