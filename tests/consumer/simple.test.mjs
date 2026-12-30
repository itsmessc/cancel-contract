import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { assertCancellation, createCancellationTester, createUrlCancellationTester } from 'cancel-contract';

function createApp(url,broken=false){
  return (_req,res)=>{
    const outgoing=http.get(url,{agent:false},upstream=>{
      upstream.on('error',()=>res.destroy());
      if(res.destroyed){upstream.resume();return;}
      res.writeHead(upstream.statusCode??502);upstream.pipe(res);
    });
    outgoing.on('error',()=>{if(!res.destroyed)res.destroy();});
    res.once('close',()=>{if(!res.writableFinished&&!broken)outgoing.destroy();});
  };
}
test('minimal installed API verifies ordinary handler and normal control',async()=>{
  const result=await assertCancellation({app:url=>createApp(url),path:'/search'});
  assert.equal(result.connected.status,'PASS');
  assert.equal(result.cancellation.status,'PASS');
});
test('minimal installed API fails genuine cancellation regression',async()=>{
  await assert.rejects(assertCancellation({app:url=>createApp(url,true),path:'/search'}),e=>{
    assert.equal(e.code,'ERR_CANCEL_CONTRACT');
    assert.equal(e.result.status,'CONTRACT_VIOLATION');
    assert.equal(e.result.action,'disconnect');return true;
  });
});

test('one-time setup, then just pass the route',async()=>{
  const check=createCancellationTester({app:url=>createApp(url),withinMs:300});
  const result=await check('/search');
  assert.equal(result.cancellation.status,'PASS');
});

test('installed tester supports POST JSON and SSE over local HTTP',async()=>{
  const seen=[];
  const result=await assertCancellation({method:'POST',path:'/events',phase:'sse',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'synthetic'}),withinMs:300,controlWithinMs:500,
    app:url=>async(req,res)=>{
      const chunks=[];for await(const chunk of req)chunks.push(chunk);
      seen.push([req.method,JSON.parse(Buffer.concat(chunks).toString())]);
      const outgoing=http.get(url,{agent:false},upstream=>{
        upstream.on('error',()=>res.destroy());
        if(res.destroyed){upstream.resume();return;}
        res.writeHead(200,{'Content-Type':upstream.headers['content-type']});upstream.pipe(res);
      });
      outgoing.on('error',()=>{if(!res.destroyed)res.destroy();});
      res.once('close',()=>{if(!res.writableFinished)outgoing.destroy();});
    }});
  assert.deepEqual(seen,[['POST',{name:'synthetic'}],['POST',{name:'synthetic'}]]);
  assert.equal(result.cancellation.status,'PASS');assert.equal(result.cancellation.transport.phase,'sse');
});
test('installed tester observes incomplete uploads, connected receives rest, cancellation does not',async()=>{
  const bodies=[];
  const result=await assertCancellation({method:'POST',phase:'upload',upload:{first:'begin',rest:'end'},withinMs:300,controlWithinMs:500,
    app:url=>(req,res)=>{
      const chunks=[];bodies.push(chunks);req.on('data',chunk=>chunks.push(chunk));
      const outgoing=http.request(url,{agent:false,method:'POST',headers:{'Content-Length':req.headers['content-length']}},upstream=>{
        upstream.on('error',()=>res.destroy());if(res.destroyed){upstream.resume();return;}upstream.pipe(res);
      });
      outgoing.on('error',()=>{if(!res.destroyed)res.destroy();});
      res.once('close',()=>{if(!res.writableFinished)outgoing.destroy();});req.pipe(outgoing);
    }});
  assert.equal(result.connected.status,'PASS');assert.equal(result.cancellation.status,'PASS');
  assert.deepEqual(bodies.map(chunks=>Buffer.concat(chunks).toString()),['beginend','begin']);
});
test('installed URL tester directly starts a fresh owned framework server',async()=>{
  const check=createUrlCancellationTester({start:({upstreamUrl,listen})=>listen(http.createServer(createApp(upstreamUrl))),withinMs:300});
  const result=await check(base=>new URL('/search',base));
  assert.equal(result.connected.status,'PASS');
  assert.equal(result.cancellation.status,'PASS');
});

test('installed URL tester proves a real partial upload stops',async()=>{
  const receipts=[];
  const check=createUrlCancellationTester({method:'POST',phase:'upload',upload:{first:'begin',rest:'end'},withinMs:300,controlWithinMs:500,
    start:({upstreamUrl,listen})=>listen(http.createServer((req,res)=>{
      const bytes=[];receipts.push(bytes);req.on('data',chunk=>bytes.push(chunk));
      req.on('error',()=>{});res.on('error',()=>{});
      const outgoing=http.request(upstreamUrl,{agent:false,method:'POST',headers:{'Content-Length':req.headers['content-length']}},response=>{
        response.on('error',()=>{if(!res.destroyed)res.destroy();});if(res.destroyed){response.resume();return;}response.pipe(res);
      });
      outgoing.on('error',()=>{if(!res.destroyed)res.destroy();});
      const cancel=()=>{if(!res.writableFinished)outgoing.destroy();};
      req.once('aborted',cancel);res.once('close',cancel);req.pipe(outgoing);
    }))});
  const result=await check(base=>base+'/upload');
  assert.equal(result.connected.status,'PASS');assert.equal(result.cancellation.status,'PASS');
  assert.deepEqual(receipts.map(parts=>Buffer.concat(parts).toString()),['beginend','begin']);
});
