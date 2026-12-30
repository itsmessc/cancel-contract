import test from 'node:test';
import assert from 'node:assert/strict';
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
