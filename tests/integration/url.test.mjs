import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { once } from 'node:events';
import { createUrlCancellationTester, ContractAssertionError, toReport } from 'cancel-contract';
import { createApp } from '../../examples/node-http/app.mjs';

const zero={servers:0,serverSockets:0,exchanges:0,timers:0};
const fast={withinMs:250,controlWithinMs:500};
function pair(result){
  assert.equal(result.connected.status,'PASS');
  assert.equal(result.connected.transport.statusCode,200);
  assert.equal(result.cancellation.status,'PASS');
  for(const r of [result.connected,result.cancellation])assert.deepEqual(r.transport.cleanupResources,zero);
}
function failure(action, check=()=>{}){
  return e=>{
    assert.ok(e instanceof ContractAssertionError);
    assert.equal(e.result.action,action);
    assert.notEqual(e.result.status,'PASS');
    assert.deepEqual(e.result.transport.cleanupResources,zero);
    check(e);return true;
  };
}

test('actual framework-created listener, full URL selection, fresh scopes',async()=>{
  const instances=[],urls=[],paths=[],cleaned=[];
  const check=createUrlCancellationTester({...fast,async start({upstreamUrl,listen,onCleanup}){
    if(instances.length)assert.equal(instances.at(-1).listening,false);
    const app=express();
    app.get('/search',(req,res)=>{
      const address=server.address();
      assert.equal(req.headers.host,'127.0.0.1:'+address.port); // no proxy/facade
      paths.push(req.originalUrl);
      createApp(upstreamUrl)(req,res);
    });
    const server=http.createServer(app);
    instances.push(server);urls.push(upstreamUrl);
    onCleanup(()=>{assert.equal(server.listening,false);cleaned.push(server);});
    const target=await listen(server);
    assert.match(target.baseUrl,/^http:\/\/127\.0\.0\.1:\d+$/);
    return target;
  }});
  const result=await check(base=>new URL('/search?q=one',base));
  pair(result);
  assert.deepEqual(paths,['/search?q=one','/search?q=one']);
  assert.equal(instances.length,2);
  assert.notEqual(instances[0],instances[1]);
  assert.equal(urls.length,2);
  assert.deepEqual(cleaned,instances);
  for(const server of instances)assert.equal(server.address(),null);
  assert.equal(toReport(result.cancellation).status,'PASS');
});

test('broken app fails on missing upstream cancellation despite direct client disconnect',async()=>{
  const check=createUrlCancellationTester({...fast,start:({upstreamUrl,listen})=>listen(http.createServer(createApp(upstreamUrl,{broken:true})))});
  await assert.rejects(check('/search'),failure('disconnect',e=>{
    assert.equal(e.result.status,'CONTRACT_VIOLATION');
    assert.ok(e.result.assessment.findings.some(f=>f.operation===1&&f.code==='REQUIRED_MISSING'&&f.signal==='cancelled'));
    assert.ok(e.result.timeline.some(f=>f.operation===2&&f.signal==='cancelled'));
  }));
});

test('missing dependency start is never interpreted as cancelled work',async()=>{
  const check=createUrlCancellationTester({...fast,barrierTimeoutMs:100,start:({listen})=>listen(http.createServer((_req,res)=>res.end('no work')))});
  await assert.rejects(check('/search'),failure('connected'));
});

test('stream and client deadline variants',async()=>{
  const start=({upstreamUrl,listen})=>listen(http.createServer(createApp(upstreamUrl)));
  const [stream,deadline]=await Promise.all([
    createUrlCancellationTester({...fast,start,phase:'stream'})(base=>base+'/stream'),
    createUrlCancellationTester({...fast,start,action:'client-deadline',clientDeadlineMs:40})('/search'),
  ]);
  pair(stream);pair(deadline);
  assert.ok(stream.cancellation.transport.chunksSeen>0);
  assert.equal(deadline.cancellation.action,'client-deadline');
});

test('same configured tester supports multiple concurrent paths with separate evidence',async()=>{
  const paths=[];
  const check=createUrlCancellationTester({...fast,start:({upstreamUrl,listen})=>listen(http.createServer((req,res)=>{
    paths.push(req.url);createApp(upstreamUrl)(req,res);
  }))});
  const results=await Promise.all([check('/a'),check(base=>base+'/b')]);
  results.forEach(pair);
  assert.deepEqual(paths.sort(),['/a','/a','/b','/b']);
});

test('reject arbitrary URLs, wrong origins and pre-existing listener; never touch it',async()=>{
  let hits=0;
  const other=http.createServer((_req,res)=>{hits++;res.end('untouched');});
  other.listen(0,'127.0.0.1');
  await once(other,'listening');
  const external='http://127.0.0.1:'+other.address().port;
  try{
    const check=createUrlCancellationTester({...fast,start:({upstreamUrl,listen})=>listen(http.createServer(createApp(upstreamUrl)))});
    await assert.rejects(check(external+'/secret'),TypeError);
    for(const selector of [
      ()=>external+'/secret',
      ()=>new URL('/secret',external),
      base=>base.replace('127.0.0.1','localhost')+'/secret',
      base=>base+'/secret#fragment',
      base=>base+'//remote.example/path',
      base=>base+'/path\\secret',
      base=>base+'@example.invalid/secret',
    ])await assert.rejects(check(selector),failure('connected',e=>assert.doesNotMatch(e.message,/secret|remote\.example/)));
    const already=createUrlCancellationTester({...fast,start:({listen})=>listen(other)});
    await assert.rejects(already('/secret'),failure('connected'));
    assert.equal(other.listening,true);
    assert.equal(hits,0);
    assert.equal(await (await fetch(external)).text(),'untouched');
    assert.equal(hits,1);
  }finally{
    other.closeAllConnections();await new Promise(resolve=>other.close(resolve));
  }
});

test('forged or reused target is rejected; owned sockets and framework resources cleaned',async()=>{
  let server,cleaned=0;
  const check=createUrlCancellationTester({...fast,async start({upstreamUrl,listen,onCleanup}){
    server=http.createServer(createApp(upstreamUrl));
    onCleanup(()=>{cleaned++;});
    const actual=await listen(server);
    return {...actual};
  }});
  await assert.rejects(check('/search'),failure('connected'));
  assert.equal(cleaned,1);assert.equal(server.listening,false);
  let saved;
  const reuse=createUrlCancellationTester({...fast,async start({upstreamUrl,listen}){
    const target=await listen(http.createServer(createApp(upstreamUrl)));
    if(saved)return saved;
    saved=target;return target;
  }});
  await assert.rejects(reuse('/search'),failure('disconnect'));
});

test('startup errors and timeouts clean a partially started listener and hooks',async()=>{
  for(const hang of [false,true]){
    let server,cleaned=0;
    const check=createUrlCancellationTester({...fast,setupTimeoutMs:500,barrierTimeoutMs:100,async start({upstreamUrl,listen,onCleanup}){
      server=http.createServer(createApp(upstreamUrl));
      onCleanup(()=>{cleaned++;assert.equal(server.listening,false);});
      await listen(server);
      if(hang)await new Promise(()=>{});
      throw new Error('private setup error');
    }});
    await assert.rejects(check('/search'),failure('connected',e=>{
      assert.doesNotMatch(e.message,/private setup error/);
      assert.ok(e.result.assessment.findings.some(f=>f.code===(hang?'SETUP_TIMEOUT':'SETUP_ERROR')));
    }));
    assert.equal(cleaned,1);assert.equal(server.listening,false);
  }
});

test('startup fixture traffic is not attributed to the route',async()=>{
  let routeHits=0;
  const check=createUrlCancellationTester({...fast,phase:'stream',async start({upstreamUrl,listen}){
    const target=await listen(http.createServer((_req,res)=>{routeHits++;res.end();}));
    await new Promise((resolve,reject)=>{
      const req=http.get(upstreamUrl,{agent:false},response=>{
        response.on('error',()=>{});response.once('data',resolve);
      });
      req.on('error',reject);
    });
    return target;
  }});
  await assert.rejects(check('/search'),failure('connected',e=>assert.equal(e.result.status,'INVALID_SCENARIO')));
  assert.equal(routeHits,0);
});

test('strict options and paths before creating listeners',async()=>{
  let calls=0;
  const start=()=>{calls++;throw new Error();};
  for(const input of [
    {start,unknown:true},{start,withinMs:0},{start,phase:'other'},{start,action:'server-deadline'},
    {start,clientDeadlineMs:25},{start,setupTimeoutMs:1},{start,expectedStatus:500},
    {start,phase:'stream',upstreamResponse:{body:'x'}},{start,barrierTimeoutMs:200,setupTimeoutMs:100},
  ])assert.throws(()=>createUrlCancellationTester(input),TypeError);
  assert.throws(()=>createUrlCancellationTester({start,get withinMs(){calls++;throw new Error();}}),TypeError);
  await assert.rejects(createUrlCancellationTester({start})('//other.example/path'),TypeError);
  assert.equal(calls,0);
});
test('cleanup hook failure cannot be a pass even with valid observation',async()=>{
  const check=createUrlCancellationTester({...fast,start:({upstreamUrl,listen,onCleanup})=>{
    onCleanup(()=>{throw new Error('private cleanup matter');});
    return listen(http.createServer(createApp(upstreamUrl)));
  }});
  await assert.rejects(check('/search'),failure('connected',e=>{
    assert.equal(e.result.status,'CLEANUP_FAILURE');
    assert.equal(e.result.assessment.status,'PASS');
    assert.doesNotMatch(e.message,/private cleanup matter/);
  }));
});
