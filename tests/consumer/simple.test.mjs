import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { assertCancellation, createCancellationTester } from 'cancel-contract';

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
