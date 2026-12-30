import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {createMultiCancellationTester,ContractAssertionError} from 'cancel-contract';

function app(urls,broken=false,missing=false){
  return async(_req,res)=>{
    const first=new AbortController(),second=new AbortController();
    res.once('close',()=>{if(!res.writableFinished){first.abort();if(!broken)second.abort();}});
    try{
      const requests=[fetch(urls.search,{signal:first.signal})];
      if(!missing)requests.push(fetch(urls.recommendations,{signal:second.signal}));
      const values=await Promise.all(requests.map(async r=>(await r).json()));
      if(!res.destroyed)res.end(JSON.stringify(values));
    }catch{if(!res.destroyed)res.writeHead(502).end();}
  };
}
const deps=['search','recommendations'];
test('one-time multi dependency setup: real parallel work cancels independently',async()=>{
  const check=createMultiCancellationTester({dependencies:deps,app:urls=>app(urls),
    responses:{search:{body:'{"items":[1]}',contentType:'application/json'},recommendations:{body:'{"items":[2]}',contentType:'application/json'}},withinMs:500});
  const result=await check('/api/search');
  assert.equal(result.connected.status,'PASS');assert.equal(result.cancellation.status,'PASS');
  for(const n of [1,2])assert.ok(result.cancellation.timeline.some(e=>e.kind==='signal'&&e.operation===n&&e.signal==='cancelled'));
});
test('one ignored dependency cannot hide behind the cancelled other one',async()=>{
  const check=createMultiCancellationTester({dependencies:deps,app:urls=>app(urls,true),withinMs:500});
  await assert.rejects(check('/search'),e=>{
    assert.ok(e instanceof ContractAssertionError);assert.equal(e.result.status,'CONTRACT_VIOLATION');
    assert.ok(e.result.assessment.findings.some(f=>f.operation===2&&f.signal==='cancelled'&&f.code==='REQUIRED_MISSING'));
    return true;
  });
});
test('missing dependency fails normal control rather than silently passing',async()=>{
  const check=createMultiCancellationTester({dependencies:deps,app:urls=>app(urls,false,true),withinMs:250});
  await assert.rejects(check('/search'),e=>e instanceof ContractAssertionError&&e.result.status!=='PASS'&&e.result.action==='connected');
});
test('reject duplicate, reserved, malformed and accessor config before app factory',async()=>{
  let calls=0;
  const factory=()=>{calls++;return (_q,r)=>r.end();};
  for(const dependencies of [['one'],['one','one'],['one','httpClient'],['one','constructor'],['one',null],new Array(2)]){
    assert.throws(()=>createMultiCancellationTester({dependencies,app:factory}),TypeError);
  }
  assert.throws(()=>createMultiCancellationTester({dependencies:deps,app:factory,responses:{wrong:{body:'x'}}}),TypeError);
  const check=createMultiCancellationTester({dependencies:deps,app:factory});
  await assert.rejects(check('http://outside.invalid'),TypeError);assert.equal(calls,0);
});

test('multi-dependency POST request delivers bounded body and honors success status',async()=>{
  const check=createMultiCancellationTester({dependencies:deps,method:'POST',headers:{'content-type':'application/json'},body:'{"query":"sample"}',expectedStatus:201,
    app:urls=>async(req,res)=>{
      let input='';for await(const chunk of req)input+=chunk;
      assert.equal(req.method,'POST');assert.equal(input,'{"query":"sample"}');
      const handler=app(urls);
      // Normal application response status can be non-200.
      res.statusCode=201;
      await handler(req,res);
    }});
  const result=await check('/search');
  assert.equal(result.connected.transport.statusCode,201);
  assert.equal(result.cancellation.status,'PASS');
});

function streamApp(urls,{broken=false,upload=false,bufferSecond=false,bodyCapture}={}){
  return (req,res)=>{
    const targets=[urls.search,urls.recommendations],all=[];
    let completed=0;
    targets.forEach((url,index)=>{
      const hop=http.request(url,{agent:false,method:upload?'POST':'GET',
        ...(upload?{headers:{'Content-Length':req.headers['content-length']}}:{})},upstream=>{
        upstream.on('error',()=>{if(!res.destroyed)res.destroy();});
        upstream.on('data',chunk=>{
          if(res.destroyed)return;
          if(!res.headersSent)res.writeHead(upstream.statusCode??502,{'Content-Type':upstream.headers['content-type']??'text/plain'});
          res.write(chunk);
        });
        upstream.on('end',()=>{if(++completed===targets.length&&!res.destroyed)res.end();});
      });
      hop.on('error',()=>{if(!res.destroyed)res.destroy();});
      all.push(hop);
      if(!upload)hop.end();
      else if(bufferSecond&&index===1){
        const body=[];req.on('data',c=>body.push(c));req.once('end',()=>hop.end(Buffer.concat(body)));
      }else req.pipe(hop);
    });
    if(bodyCapture){const chunks=[];bodyCapture.push(chunks);req.on('data',c=>chunks.push(c));}
    if(!upload)req.resume();
    const cancel=()=>{if(!res.writableFinished)all.forEach((hop,i)=>{if(!broken||i!==1)hop.destroy();});};
    res.once('close',cancel);req.once('aborted',cancel);
  };
}
const zero={servers:0,serverSockets:0,exchanges:0,timers:0};
const short={withinMs:300,controlWithinMs:500};
function verifyBoth(r,phase,action='disconnect'){
  assert.equal(r.connected.status,'PASS');assert.equal(r.cancellation.status,'PASS');
  assert.equal(r.cancellation.transport.phase,phase);assert.equal(r.cancellation.action,action);
  for(const result of [r.connected,r.cancellation])assert.deepEqual(result.transport.cleanupResources,zero);
  for(const operation of [1,2]){
    assert.ok(r.connected.timeline.some(e=>e.phase==='observation'&&e.operation===operation&&e.signal==='completed'));
    assert.ok(r.cancellation.timeline.some(e=>e.phase==='observation'&&e.operation===operation&&e.signal==='cancelled'));
    assert.ok(r.cancellation.timeline.some(e=>e.phase==='observation'&&e.operation===operation&&e.signal==='released'));
  }
}
for(const phase of ['stream','sse']){
  test('multi '+phase+' requires actual client delivery and all upstream starts',async()=>{
    const check=createMultiCancellationTester({dependencies:deps,phase,app:urls=>streamApp(urls),...short});
    const r=await check('/events');verifyBoth(r,phase);
    assert.ok(r.cancellation.transport.chunksSeen>=1);
    const action=r.cancellation.timeline.find(e=>e.kind==='action');
    for(const n of [1,2])assert.ok(r.cancellation.timeline.some(e=>e.operation===n&&e.signal==='started'&&e.seq<action.seq));
  });
  test('multi '+phase+' detects one ignored downstream despite other cancellation',async()=>{
    const check=createMultiCancellationTester({dependencies:deps,phase,app:urls=>streamApp(urls,{broken:true}),...short});
    await assert.rejects(check('/events'),e=>{
      assert.ok(e instanceof ContractAssertionError);assert.equal(e.result.status,'CONTRACT_VIOLATION');
      assert.ok(e.result.assessment.findings.some(f=>f.operation===2&&f.signal==='cancelled'&&f.code==='REQUIRED_MISSING'));
      return true;
    });
  });
}
test('multi client deadline labels actual timeout while preserving connected control',async()=>{
  const check=createMultiCancellationTester({dependencies:deps,phase:'sse',action:'client-deadline',clientDeadlineMs:40,
    app:urls=>streamApp(urls),...short});
  verifyBoth(await check('/events'),'sse','client-deadline');
});
test('multi upload observes partial bytes at every upstream before action, then controls finish or abort',async()=>{
  const bodies=[];
  const check=createMultiCancellationTester({dependencies:deps,method:'POST',phase:'upload',upload:{first:'start',rest:'end'},
    app:urls=>streamApp(urls,{upload:true,bodyCapture:bodies}),...short});
  const result=await check('/upload');verifyBoth(result,'upload');
  assert.deepEqual(bodies.map(chunks=>Buffer.concat(chunks).toString()),['startend','start']);
  assert.equal(result.cancellation.transport.statusCode,null);
});
test('multi upload deadline uses independent partial receipt for all selected dependencies',async()=>{
  const check=createMultiCancellationTester({dependencies:deps,method:'PUT',phase:'upload',action:'client-deadline',clientDeadlineMs:40,
    upload:{first:Uint8Array.of(1),rest:Uint8Array.of(2)},app:urls=>streamApp(urls,{upload:true}),...short});
  verifyBoth(await check('/upload'),'upload','client-deadline');
});
test('multi upload fails when one outgoing request ignores client abort',async()=>{
  const check=createMultiCancellationTester({dependencies:deps,method:'POST',phase:'upload',upload:{first:'one',rest:'two'},
    app:urls=>streamApp(urls,{upload:true,broken:true}),...short});
  await assert.rejects(check('/upload'),e=>{
    assert.ok(e instanceof ContractAssertionError);assert.equal(e.result.status,'CONTRACT_VIOLATION');
    assert.ok(e.result.assessment.findings.some(f=>f.operation===2&&f.signal==='cancelled'&&f.code==='REQUIRED_MISSING'));
    assert.deepEqual(e.result.transport.cleanupResources,zero);return true;
  });
});
test('multi upload buffers one selected dependency until full body: invalid setup, no false pass',async()=>{
  const check=createMultiCancellationTester({dependencies:deps,method:'POST',phase:'upload',upload:{first:'one',rest:'two'},
    app:urls=>streamApp(urls,{upload:true,bufferSecond:true}),...short});
  await assert.rejects(check('/upload'),e=>{
    assert.ok(e instanceof ContractAssertionError);assert.equal(e.result.action,'connected');
    assert.notEqual(e.result.status,'PASS');assert.equal(e.result.actionMs,null);assert.deepEqual(e.result.transport.cleanupResources,zero);return true;
  });
});
test('explicit route subsets reuse one app factory; every unselected URL stays local and distinct',async()=>{
  const maps=[];
  const check=createMultiCancellationTester({dependencies:deps,...short,app:urls=>{
    maps.push(urls);
    return async(req,res)=>{
      const ctrl=new AbortController();res.once('close',()=>{if(!res.writableFinished)ctrl.abort();});
      try{
        const targets=req.url==='/only-search'?[urls.search]:req.url==='/only-recommendations'?[urls.recommendations]:Object.values(urls);
        await Promise.all(targets.map(async url=>(await fetch(url,{signal:ctrl.signal})).text()));
        if(!res.destroyed)res.end('ok');
      }catch{if(!res.destroyed)res.destroy();}
    };
  }});
  for(const [path,dependency] of [['/only-search','search'],['/only-recommendations','recommendations']]){
    const r=await check({path,dependencies:[dependency]});
    assert.equal(r.connected.status,'PASS');assert.equal(r.cancellation.status,'PASS');
    assert.equal(r.cancellation.operations.length,2);
    assert.ok(r.cancellation.timeline.some(e=>e.phase==='observation'&&e.operation===1&&e.signal==='cancelled'));
  }
  verifyBoth(await check('/both'),'pre-headers');
  assert.equal(maps.length,6);
  for(const urls of maps){
    assert.ok(Object.isFrozen(urls));assert.deepEqual(Object.keys(urls),deps);
    assert.notEqual(urls.search,urls.recommendations);
    for(const url of Object.values(urls))assert.match(url,/^http:\/\/127\.0\.0\.1:\d+$/);
  }
});
test('unexpected request to unselected guard fails even if app ignores rejection and selected work cancels',async()=>{
  const check=createMultiCancellationTester({dependencies:deps,...short,app:urls=>async(_req,res)=>{
    const ctrl=new AbortController();res.once('close',()=>{if(!res.writableFinished)ctrl.abort();});
    try{
      // The selected work can complete normally; guard is deliberately ignored.
      const selected=fetch(urls.search,{signal:ctrl.signal});
      const denied=await fetch(urls.recommendations);
      assert.equal(denied.status,409);await denied.text();
      await (await selected).text();if(!res.destroyed)res.end('ok');
    }catch{if(!res.destroyed)res.destroy();}
  }});
  await assert.rejects(check({path:'/search',dependencies:['search']}),e=>{
    assert.ok(e instanceof ContractAssertionError);assert.equal(e.result.status,'CLEANUP_FAILURE');
    assert.equal(e.result.action,'connected');assert.deepEqual(e.result.transport.cleanupResources,zero);return true;
  });
});
test('unexpected guard request only during cancellation trial is still fail-closed',async()=>{
  let trials=0;
  const check=createMultiCancellationTester({dependencies:deps,...short,app:urls=>{
    const trial=++trials;
    return async(_req,res)=>{
      const ctrl=new AbortController();res.once('close',()=>{if(!res.writableFinished)ctrl.abort();});
      try{
        if(trial===2){const denied=await fetch(urls.recommendations);assert.equal(denied.status,409);await denied.text();}
        await (await fetch(urls.search,{signal:ctrl.signal})).text();if(!res.destroyed)res.end('ok');
      }catch{if(!res.destroyed)res.destroy();}
    };
  }});
  await assert.rejects(check({path:'/search',dependencies:['search']}),e=>{
    assert.ok(e instanceof ContractAssertionError);assert.equal(e.result.status,'CLEANUP_FAILURE');
    assert.equal(e.result.action,'disconnect');assert.deepEqual(e.result.transport.cleanupResources,zero);return true;
  });
});
test('missing selected dependency with subset cannot hide behind unselected dependency',async()=>{
  const check=createMultiCancellationTester({dependencies:deps,app:()=> (_q,res)=>res.end('no work'),...short});
  await assert.rejects(check({path:'/search',dependencies:['search']}),e=>e instanceof ContractAssertionError&&e.result.action==='connected'&&e.result.status!=='PASS');
});
test('route subset membership and phase options reject before app factory',async()=>{
  let calls=0,accessed=0;
  const factory=()=>{calls++;return (_q,r)=>r.end();};
  for(const options of [
    {phase:'upload'},{method:'POST',upload:{first:'a',rest:'b'}},
    {method:'POST',phase:'upload',upload:{first:'',rest:'b'}},
    {phase:'sse',responses:{search:{body:'x'}}},{phase:'bad'},
    {action:'disconnect',clientDeadlineMs:100},{action:'client-deadline',clientDeadlineMs:1500},{action:'server-deadline'}
  ])assert.throws(()=>createMultiCancellationTester({dependencies:deps,app:factory,...options}),TypeError);
  const check=createMultiCancellationTester({dependencies:deps,app:factory});
  for(const route of [{path:'/only',dependencies:[]},{path:'/only',dependencies:['third']},
    {path:'/only',dependencies:['search','search']},{path:'http://outside.invalid',dependencies:['search']},
    {path:'/only',get dependencies(){accessed++;return ['search'];}}, {path:'/only',dependencies:['search'],extra:true}
  ])await assert.rejects(check(route),TypeError);
  assert.equal(calls,0);assert.equal(accessed,0);
});
