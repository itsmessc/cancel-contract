import test from 'node:test';
import assert from 'node:assert/strict';
import { assertCancellation, createCancellationTester, ContractAssertionError } from 'cancel-contract';
import { createApp } from '../../examples/node-http/app.mjs';

const zero={servers:0,serverSockets:0,exchanges:0,timers:0};
function verifyPair(result){
  assert.equal(result.connected.status,'PASS');
  assert.equal(result.connected.transport.statusCode,200);
  assert.equal(result.cancellation.status,'PASS');
  for(const c of [result.connected,result.cancellation])assert.deepEqual(c.transport.cleanupResources,zero);
}

test('zero contract and probe boilerplate: ordinary Node handler',async()=>{
  verifyPair(await assertCancellation({app:createApp,path:'/search'}));
});
test('negative control fails after connected control completes',async()=>{
  await assert.rejects(assertCancellation({app:url=>createApp(url,{broken:true}),path:'/search',withinMs:250}),e=>{
    assert.ok(e instanceof ContractAssertionError);
    assert.equal(e.result.action,'disconnect');
    assert.equal(e.result.status,'CONTRACT_VIOLATION');
    assert.ok(e.result.assessment.findings.some(f=>f.operation===1&&f.code==='REQUIRED_MISSING'&&f.signal==='cancelled'));
    assert.deepEqual(e.result.transport.cleanupResources,zero);
    return true;
  });
});
test('streaming and deadline presets work on the same app',async()=>{
  const results=await Promise.all([
    assertCancellation({app:createApp,phase:'stream',withinMs:250}),
    assertCancellation({app:createApp,action:'client-deadline',clientDeadlineMs:40,withinMs:250})
  ]);
  results.forEach(verifyPair);
  assert.ok(results[0].cancellation.transport.chunksSeen>0);
  assert.equal(results[1].cancellation.action,'client-deadline');
});
test('response can be shaped for a normal app that parses JSON',async()=>{
  let observed=false;
  const app=url=>async(_req,res)=>{
    const ctrl=new AbortController();
    res.once('close',()=>{if(!res.writableFinished)ctrl.abort();});
    try{
      const response=await fetch(url,{signal:ctrl.signal});
      assert.match(response.headers.get('content-type'),/application\/json/);
      const body=await response.json();
      assert.deepEqual(body,{items:[1,2,3]});observed=true;
      res.end('ok');
    }catch{if(!res.destroyed)res.writeHead(502).end();}
  };
  verifyPair(await assertCancellation({app,upstreamResponse:{body:'{"items":[1,2,3]}',contentType:'application/json'}}));
  assert.equal(observed,true);
});
test('normal completion is mandatory: bad app cannot pass by cancelling',async()=>{
  let factories=0;
  await assert.rejects(assertCancellation({app:url=>{
    factories++;const app=createApp(url);
    return (req,res)=>{const write=res.writeHead.bind(res);res.writeHead=(_status,...args)=>write(500,...args);app(req,res);};
  },withinMs:250}),e=>{
    assert.ok(e instanceof ContractAssertionError);assert.equal(e.result.action,'connected');
    assert.notEqual(e.result.status,'PASS');assert.deepEqual(e.result.transport.cleanupResources,zero);return true;
  });
  assert.equal(factories,1);
});
test('missing dependency cannot turn into cancellation success',async()=>{
  await assert.rejects(assertCancellation({app:()=> (_req,res)=>res.end('not a search'),withinMs:250}),e=>{
    assert.ok(e instanceof ContractAssertionError);
    assert.notEqual(e.result.status,'PASS');assert.equal(e.result.action,'connected');return true;
  });
});
test('fresh app and fresh fixture per test, no remote base URL',async()=>{
  const urls=[];
  verifyPair(await assertCancellation({app:async url=>{assert.match(url,/^http:\/\/127\.0\.0\.1:\d+$/);urls.push(url);return createApp(url);},withinMs:250}));
  assert.equal(urls.length,2);
});
test('invalid config rejected before calling factory',async()=>{
  let calls=0;
  const app=()=>{calls++;return createApp('http://127.0.0.1:1');};
  const invalid=[
    {app,path:'http://example.invalid'},{app,withinMs:0},{app,action:'nope'},
    {app,clientDeadlineMs:40},{app,phase:'stream',upstreamResponse:{body:'x'}},
    {app,upstreamResponse:{body:42}},{app,upstreamResponse:{body:'x',contentType:'bad\r\nheader'}},
    {app,unknown:true},{app,action:'client-deadline',clientDeadlineMs:60000},
    {app,upstreamResponse:{body:'x'.repeat(65537)}}
  ];
  for(const input of invalid)await assert.rejects(assertCancellation(input),TypeError);
  const accessor={app,get path(){calls++;throw new Error('unexpected getter');}};
  await assert.rejects(assertCancellation(accessor),TypeError);
  assert.equal(calls,0);
});
test('simple option snapshot is not mutated between control and disconnect',async()=>{
  let seen=0;
  const options={app:url=>{seen++;options.path='http://bad.invalid';return createApp(url);},withinMs:250,path:'/search'};
  verifyPair(await assertCancellation(options));assert.equal(seen,2);
});

test('configure once and test several API paths without sharing evidence',async()=>{
  const routes=[];const checked=createCancellationTester({
    app:url=>(req,res)=>{routes.push(req.url);createApp(url)(req,res);},
    withinMs:250,controlWithinMs:500
  });
  const results=await Promise.all([checked('/search'),checked('/recommendations')]);
  results.forEach(verifyPair);
  assert.deepEqual(routes.sort(),['/recommendations','/recommendations','/search','/search']);
  await assert.rejects(checked('http://bad.invalid'),TypeError);
  assert.equal(routes.length,4);
});
test('normal completion has a separate default timing allowance',async()=>{
  const result=await assertCancellation({app:createApp,withinMs:300});
  assert.equal(result.connected.withinMs,1000);
  assert.equal(result.cancellation.withinMs,300);
});
