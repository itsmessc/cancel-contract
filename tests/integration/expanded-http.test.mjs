import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import Ajv2020 from 'ajv/dist/2020.js';
import schema from 'cancel-contract/result.schema.json' with {type:'json'};
const validate=new Ajv2020({strict:true}).compile(schema);
import { assertCancellation, createCancellationTester, ContractAssertionError, defineContract, runHttpContract, stalledUpstream, resultJSON, HttpScope } from 'cancel-contract';

const zero={servers:0,serverSockets:0,exchanges:0,timers:0};
const bounds={withinMs:200,controlWithinMs:350};
function pair(r){
  assert.equal(r.connected.status,'PASS');assert.equal(r.cancellation.status,'PASS');
  for(const x of [r.connected,r.cancellation]){assert.deepEqual(x.transport.cleanupResources,zero);assert.ok(validate(JSON.parse(resultJSON(x))));}
}
// Actual request body forwarded over an independently observed socket. For the
// deliberately broken variant: do not destroy the stalled outgoing request.
function streamingApp(url,{broken=false,upload=false,status=200,mutateResponse}={}){
  return (req,res)=>{
    const out=http.request(url,{agent:false,method:upload?'POST':'GET',
      ...(upload?{headers:{'Content-Length':req.headers['content-length']}}:{})},response=>{
      response.on('error',()=>{if(!res.destroyed)res.destroy();});
      if(res.destroyed){response.resume();return;}
      res.writeHead(status,{'Content-Type':response.headers['content-type']??'text/plain'});
      if(mutateResponse)mutateResponse(response,res);else response.pipe(res);
    });
    out.on('error',()=>{if(!res.destroyed)res.destroy();});
    const cancel=()=>{if(!broken&&!res.writableFinished)out.destroy();};
    res.once('close',cancel);req.once('aborted',cancel);
    if(upload)req.pipe(out);else {req.resume();out.end();}
  };
}
for(const method of ['POST','PUT','PATCH','DELETE']){
  test('actual '+method+' body, headers and path; positive and cancellation controls',async()=>{
    const seen=[];
    const result=await assertCancellation({method,path:'/items?search=safe',headers:{'Content-Type':'application/octet-stream','x-demo-secret':'header-canary'},body:Uint8Array.of(0,1,255),...bounds,
      expectedStatus:method==='POST'?201:200,app:url=>async(req,res)=>{
        const chunks=[];
        for await(const chunk of req) chunks.push(chunk);
        seen.push([req.method,req.url,req.headers['x-demo-secret'],Buffer.concat(chunks)]);
        streamingApp(url,{status:method==='POST'?201:200})(req,res);
      }});
    pair(result);
    assert.deepEqual(seen,Array.from({length:2},()=>[method,'/items?search=safe','header-canary',Buffer.from([0,1,255])]));
    assert.equal(result.connected.transport.statusCode,method==='POST'?201:200);
    assert.doesNotMatch(resultJSON(result.cancellation),/header-canary|search=safe/);
  });
}
test('body and headers snapshot when createCancellationTester is reused',async()=>{
  const bytes=Uint8Array.of(17),headers={'x-demo':'original'},seen=[];
  const check=createCancellationTester({method:'PATCH',body:bytes,headers,...bounds,
    app:url=>async(req,res)=>{
      const chunks=[];for await(const chunk of req)chunks.push(chunk);
      seen.push([req.headers['x-demo'],Buffer.concat(chunks)]);
      streamingApp(url)(req,res);
    }});
  bytes[0]=99;headers['x-demo']='changed';
  pair(await check('/'));
  assert.deepEqual(seen,[['original',Buffer.from([17])],['original',Buffer.from([17])]]);
});
test('request framing and bounds reject before app setup without exposing values',async()=>{
  let calls=0,accesses=0;
  const app=()=>{calls++;throw new Error('wrong');};
  for(const opts of [
    {method:'CONNECT'},{method:'post'},{body:'x'},{method:'POST',body:new Uint8Array(65537)},
    {method:'POST',body:'ä'.repeat(32769)},{method:'POST',headers:{host:'127.0.0.1'}},
    {method:'POST',headers:{'Content-Length':'99999'}},{method:'POST',headers:{'X-a':'x','x-a':'y'}},
    {method:'POST',headers:{'x-test':'secret\r\nheader'}},{method:'POST',headers:{'x-test':'x'.repeat(9000)}},
    {method:'POST',headers:{get x(){accesses++;return 'x';}}},
    {method:'POST',phase:'upload'},{method:'POST',upload:{first:'a',rest:'b'}},
    {method:'POST',phase:'upload',upload:{first:'',rest:'b'}},{method:'POST',phase:'upload',upload:{first:'a',rest:'b'},body:'c'},
  ])await assert.rejects(assertCancellation({app,...opts}),e=>e instanceof TypeError&&!e.message.includes('secret'));
  assert.equal(calls,0);assert.equal(accesses,0);
});
test('SSE requires an actual data event and detects broken propagation',async()=>{
  const r=await assertCancellation({app:url=>streamingApp(url),phase:'sse',...bounds});pair(r);
  assert.equal(r.cancellation.transport.phase,'sse');assert.ok(r.cancellation.transport.chunksSeen>=1);
  await assert.rejects(assertCancellation({app:url=>streamingApp(url,{broken:true}),phase:'sse',...bounds}),e=>{
    assert.ok(e instanceof ContractAssertionError);assert.equal(e.result.status,'CONTRACT_VIOLATION');
    assert.equal(e.result.transport.phase,'sse');assert.deepEqual(e.result.transport.cleanupResources,zero);return true;
  });
});
test('SSE data event split across writes and CRLF works',async()=>{
  const result=await assertCancellation({phase:'sse',...bounds,app:url=>streamingApp(url,{mutateResponse(response,res){
    let sent=false;
    response.on('data',chunk=>{
      if(!sent){sent=true;res.write(': heartbeat\r\n\r\n');res.write('data: hello\r');res.write('\n\r');res.write('\n');}
      else res.write(chunk);
    });response.on('end',()=>res.end());
  }})});
  pair(result);
});
test('SSE comment, partial event or wrong MIME cannot satisfy barrier',async()=>{
  for(const raw of ['partial','wrongMime']){
    await assert.rejects(assertCancellation({phase:'sse',...bounds,app:url=>(req,res)=>{
      if(raw==='wrongMime'){
        // Preserve a live dependency, but change the response MIME type.
        const original=res.writeHead.bind(res);res.writeHead=(status,_headers)=>original(status,{'Content-Type':'text/plain'});
      }
      streamingApp(url,{mutateResponse(response,out){
        response.on('data',()=>out.write(': heartbeat\n\ndata: unfinished\n'));
        response.on('end',()=>out.end());
      }})(req,res);
    }}),e=>e instanceof ContractAssertionError&&e.result.action==='connected'&&e.result.status==='INVALID_SCENARIO'&&e.result.actionMs===null);
  }
});
test('actual partial upload reaches upstream and connected sends rest, cancellation drops it',async()=>{
  const bytes=[];
  const result=await assertCancellation({method:'POST',phase:'upload',upload:{first:'hello',rest:'world'},...bounds,app:url=>(req,res)=>{
    const record=[];bytes.push(record);req.on('data',chunk=>record.push(chunk));streamingApp(url,{upload:true})(req,res);
  }});
  pair(result);assert.equal(result.cancellation.transport.phase,'upload');assert.equal(result.cancellation.transport.statusCode,null);
  assert.deepEqual(bytes.map(chunks=>Buffer.concat(chunks).toString()),['helloworld','hello']);
});
test('broken partial upload that keeps outgoing operation active is a violation',async()=>{
  await assert.rejects(assertCancellation({method:'POST',phase:'upload',upload:{first:'hello',rest:'world'},...bounds,
    app:url=>streamingApp(url,{upload:true,broken:true})}),e=>{
    assert.ok(e instanceof ContractAssertionError);
    assert.equal(e.result.action,'disconnect');assert.equal(e.result.status,'CONTRACT_VIOLATION');
    assert.deepEqual(e.result.transport.cleanupResources,zero);return true;
  });
});
test('buffering upload app that starts upstream only after full request cannot pass partial-upload check',async()=>{
  await assert.rejects(assertCancellation({method:'POST',phase:'upload',upload:{first:'hello',rest:'world'},...bounds,app:url=>async(req,res)=>{
    try{for await(const _chunk of req){/* wait for full body */} streamingApp(url)(req,res);}catch{/* aborted input */}
  }}),e=>e instanceof ContractAssertionError&&e.result.action==='connected'&&e.result.status==='INVALID_SCENARIO');
});
test('advanced upload requires independent actual-body observer',async()=>{
  const c=defineContract({action:'disconnect',withinMs:100,barriers:['work'],operations:[{id:'work',policy:'should-cancel',capabilities:['started','cancelled','completed','released','failed'],required:['released']}]});
  const result=await runHttpContract(c,{phase:'upload',method:'POST',upload:{first:'a',rest:'b'},async prepare({scope,probe}){
    const f=await stalledUpstream(scope,probe('work'),'upload');
    return {target:f.target,waitForStarted:s=>f.waitForStarted(s)}; // no observer
  }});
  assert.equal(result.status,'INFRA_FAILURE');assert.equal(result.actionMs,null);assert.deepEqual(result.transport.cleanupResources,zero);
});
test('scope request rejects unsafe method and framing before creating exchange',async()=>{
  const scope=new HttpScope(),target=await scope.listen((_req,res)=>res.end());
  try{
    assert.throws(()=>scope.request(target,'/',{method:'TRACE'}),TypeError);
    assert.throws(()=>scope.request(target,'/',{method:'POST',headers:{Connection:'upgrade'}}),TypeError);
    assert.equal(scope.resources().exchanges,0);
  }finally{await scope.close();}
});
