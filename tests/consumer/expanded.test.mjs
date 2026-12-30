import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  createMultiCancellationTester, createProtocolCancellationTester,
  createPostgresCancellationTester, watchOperation, defineContract, runContract, createOpenAIBackgroundCancellationTester
} from 'cancel-contract';

test('installed multi-upstream route test independently cancels both requests',async()=>{
  const check=createMultiCancellationTester({dependencies:['search','suggestions'],withinMs:500,app:urls=>async(_req,res)=>{
    const ctrl=new AbortController();
    res.once('close',()=>{if(!res.writableFinished)ctrl.abort();});
    try{const results=await Promise.all(Object.values(urls).map(async url=>(await fetch(url,{signal:ctrl.signal})).json()));if(!res.destroyed)res.end(JSON.stringify(results));}
    catch{if(!res.destroyed)res.writeHead(502).end();}
  }});
  const {connected,cancellation}=await check('/search');
  assert.equal(connected.status,'PASS');assert.equal(cancellation.status,'PASS');
  for(const id of [1,2])assert.ok(cancellation.timeline.some(e=>e.kind==='signal'&&e.operation===id&&e.signal==='cancelled'));
});

test('installed HTTP2 protocol helper works and detects failed propagation',async()=>{
  const make=broken=>createProtocolCancellationTester({protocol:'http2',withinMs:500,app:(url,{listenHttp2})=>listenHttp2(stream=>{
    const outgoing=http.get(url,{agent:false},upstream=>{
      upstream.on('error',()=>stream.destroy());
      if(stream.destroyed){upstream.resume();return;}
      stream.respond({':status':200});
      upstream.pipe(stream);
    });
    outgoing.on('error',()=>{if(!stream.destroyed)stream.destroy();});
    stream.once('close',()=>{if(!broken)outgoing.destroy();});
  })});
  assert.equal((await make(false)('/search')).cancellation.status,'PASS');
  await assert.rejects(make(true)('/search'),error=>error.code==='ERR_CANCEL_CONTRACT'&&error.result.status==='CONTRACT_VIOLATION');
});

test('installed status watcher supports cancellation-only without fake release',async()=>{
  const contract=defineContract({action:'disconnect',withinMs:250,barriers:['job'],operations:[{id:'job',policy:'should-cancel',
    capabilities:['started','cancelled','completed','failed','released']}]});
  let state='running',observer;
  const result=await runContract(contract,{
    async setup({probe,signal}){observer=watchOperation(probe('job'),{read:()=>({state,released:null})});await observer.waitForStarted(signal);},
    action({markAction}){markAction('disconnect');state='cancelled';},
    async cleanup(){await observer.close();}
  });
  assert.equal(result.status,'PASS');
  assert.ok(result.timeline.some(e=>e.kind==='unavailable'&&e.signal==='released'));
  assert.ok(!result.timeline.some(e=>e.kind==='signal'&&e.signal==='released'));
  // Import works without installing pg. Invalid config is rejected before any DB calls.
  assert.throws(()=>createPostgresCancellationTester({database:null,app(){}}),TypeError);
});

test('installed background provider route helper observes exact cancellation without a provider SDK',async()=>{
  let next=0;const states=new Map();
  const check=createOpenAIBackgroundCancellationTester({
    withinMs:150,controlWithinMs:350,intervalMs:10,
    retrieve:id=>({id,background:true,status:states.get(id)}),
    app:({reportResponseId,onCleanup})=>{
      let timer;onCleanup(()=>clearTimeout(timer));
      return (_req,res)=>{
        const id='resp_installed_test_'+(++next);states.set(id,'in_progress');reportResponseId(id);
        timer=setTimeout(()=>{states.set(id,'completed');if(!res.destroyed)res.end();},230);
        res.once('close',()=>{if(!res.writableFinished){clearTimeout(timer);states.set(id,'cancelled');}});
      };
    }
  });
  const result=await check('/generate');assert.equal(result.cancellation.status,'PASS');
  assert.ok(result.cancellation.timeline.some(e=>e.kind==='unavailable'&&e.operation===1&&e.signal==='released'));
});

test('installed multi route subset supports SSE deadline while guard stays unused',async()=>{
  const check=createMultiCancellationTester({dependencies:['search','suggestions'],phase:'sse',action:'client-deadline',clientDeadlineMs:40,
    withinMs:300,controlWithinMs:500,app:urls=>(_req,res)=>{
      const upstream=http.get(urls.search,{agent:false},incoming=>{
        incoming.on('error',()=>res.destroy());
        if(res.destroyed){incoming.resume();return;}
        res.writeHead(200,{'Content-Type':incoming.headers['content-type']});incoming.pipe(res);
      });
      upstream.on('error',()=>{if(!res.destroyed)res.destroy();});
      res.once('close',()=>{if(!res.writableFinished)upstream.destroy();});
    }});
  const {connected,cancellation}=await check({path:'/events',dependencies:['search']});
  assert.equal(connected.status,'PASS');assert.equal(cancellation.status,'PASS');
  assert.equal(cancellation.action,'client-deadline');assert.equal(cancellation.transport.phase,'sse');
  assert.equal(cancellation.operations.length,2);
});
