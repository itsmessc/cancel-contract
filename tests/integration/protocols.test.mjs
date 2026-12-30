import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import { WebSocketServer } from 'ws';
import { assertProtocolCancellation, createProtocolCancellationTester, HttpScope, defineContract, runProtocolContract, assertProtocolContract, stalledUpstream, resultJSON } from 'cancel-contract';

const fixture = JSON.parse(readFileSync(new URL('../fixtures/loopback-tls.json',import.meta.url),'utf8'));
const tls={key:Buffer.from(fixture.key,'base64'),cert:Buffer.from(fixture.cert,'base64'),ca:Buffer.from(fixture.cert,'base64')};
const capabilities=['started','cancelled','completed','released','failed'];
function contract(action='disconnect', overrides={}){
  return defineContract({action,withinMs:250,setupTimeoutMs:2000,cleanupTimeoutMs:2000,actionTimeoutMs:1000,
    barriers:['upstream'],operations:[{id:'upstream',policy:action==='connected'?'should-complete':'should-cancel',capabilities,required:['released']}],...overrides});
}
function hop(url,{data,finish,close,cooperative}){
  const upstream=request(url,{agent:false},res=>{
    res.on('data',chunk=>data(chunk));
    res.on('error',()=>{});
    res.on('end',finish);
  });
  upstream.on('error',()=>{});
  close(()=>{if(cooperative)upstream.destroy();});
  upstream.end();
}
async function scenario({protocol,phase,action='disconnect',cooperative=true,secureH2=false,secureWs=false,customTls=tls,initial,webSocketDisconnect,cleanup}){
  let active=()=>0;
  let sessionCloseSeen=false;
  let resetCode;
  let closeCode;
  const testOptions={protocol,phase, ...(cleanup===undefined?{}:{cleanup}), ...(webSocketDisconnect===undefined?{}:{webSocketDisconnect}), ...(initial===undefined?{}:{webSocketMessage:initial}),async prepare(ctx){
    const upstream=await stalledUpstream(ctx.http,ctx.probe('upstream'),phase==='stream'||phase==='message'?'stream':'pre-headers');
    active=upstream.active;
    let target;
    if(protocol==='https'){
      target=await ctx.listenHttps((_req,res)=>{
        hop(upstream.target.url,{data:chunk=>res.write(chunk),finish:()=>res.end(),close:f=>res.once('close',f),cooperative});
      },customTls);
    }else if(protocol==='http2'){
      target=await ctx.listenHttp2(stream=>{
        stream.session.once('close',()=>{sessionCloseSeen=true;});
        stream.once('close',()=>{resetCode=stream.rstCode;});
        hop(upstream.target.url,{data:chunk=>{if(!stream.destroyed)stream.write(chunk);},finish:()=>{if(!stream.destroyed)stream.end();},
          close:f=>stream.once('close',f),cooperative});
      },secureH2?customTls:undefined);
    }else{
      const wsServer=new WebSocketServer({noServer:true});
      target=await ctx.listenWebSocket((req,socket,head)=>wsServer.handleUpgrade(req,socket,head,ws=>{
        ws.on('error',()=>{});
        ws.once('close',code=>{closeCode=code;});
        const start=()=>hop(upstream.target.url,{data:chunk=>{if(ws.readyState===1)ws.send(chunk);},finish:()=>{if(ws.readyState===1)ws.close(1000);},
          close:f=>ws.once('close',f),cooperative});
        if(initial===undefined)start();else ws.once('message',data=>{if(data.toString()===initial)start();});
      }),secureWs?customTls:undefined);
    }
    return {target,waitForStarted:upstream.waitForStarted,complete:()=>{if(!upstream.release())throw new Error('release failed');}};
  }};
  const result=await runProtocolContract(contract(action),testOptions);
  return {result,active:active(),sessionCloseSeen,resetCode,closeCode};
}
for(const [protocol,phase] of [['https','pre-headers'],['https','stream'],['http2','pre-headers'],['http2','stream'],['websocket','open'],['websocket','message']]){
  for(const [action,cooperative,expected] of [['disconnect',true,'PASS'],['disconnect',false,'CONTRACT_VIOLATION'],['connected',false,'PASS']]){
    test(protocol+' '+phase+' '+action+' '+(cooperative?'good':'broken'),async()=>{
      const {result,active,resetCode,closeCode,sessionCloseSeen}=await scenario({protocol,phase,action,cooperative,...(phase==='message'?{initial:'work'}:{})});
      assert.equal(result.status,expected,resultJSON(result));assert.equal(result.cleanup,'passed');assert.equal(active,0);
      assert.ok(result.timeline.some(e=>e.kind==='action'));
      if(protocol==='http2'){
        assert.equal(sessionCloseSeen,true);
        assert.equal(resetCode,action==='connected'?0:8);
      }
      if(protocol==='websocket')assert.equal(closeCode,action==='connected'?1000:4001);
      if(expected==='CONTRACT_VIOLATION'){
        assert.ok(result.assessment.findings.some(f=>f.operation===1&&f.signal==='cancelled'));
        assert.ok(!result.assessment.findings.some(f=>f.operation===2));
      }
    });
  }
}
test('secure HTTP/2 validates real TLS and resets one stream',async()=>{
  const run=await scenario({protocol:'http2',phase:'stream',secureH2:true});
  assert.equal(run.result.status,'PASS',resultJSON(run.result));assert.equal(run.resetCode,8);assert.equal(run.active,0);
});
test('HTTPS rejects an invalid trusted CA rather than disabling verification',async()=>{
  const {result}=await scenario({protocol:'https',phase:'pre-headers',customTls:{...tls,ca:'not a certificate'}});
  assert.notEqual(result.status,'PASS',resultJSON(result));assert.equal(result.actionMs,null);
});
test('parallel protocol scopes cannot cross-contaminate cancellation evidence',async()=>{
  const outcomes=await Promise.all([scenario({protocol:'https',phase:'stream'}),scenario({protocol:'http2',phase:'stream',cooperative:false}),scenario({protocol:'websocket',phase:'message'})]);
  assert.deepEqual(outcomes.map(o=>o.result.status),['PASS','CONTRACT_VIOLATION','PASS'],outcomes.map(o=>resultJSON(o.result)).join('\n'));
  outcomes.forEach(o=>assert.equal(o.active,0));
});
test('protocol transport without independent work cannot prove cancellation',async()=>{
  const result=await runProtocolContract(contract('disconnect',{setupTimeoutMs:250}),{protocol:'https',async prepare(ctx){
    const target=await ctx.listenHttps((_req,_res)=>{},tls);
    return {target,waitForStarted:async()=>{}};
  }});
  assert.notEqual(result.status,'PASS',resultJSON(result));assert.equal(result.actionMs,null);assert.equal(result.cleanup,'passed');
});
test('foreign or forged protocol target rejected, setup cleaned',async()=>{
  const result=await runProtocolContract(contract(),{protocol:'https',async prepare(ctx){
    await ctx.listenHttps(()=>{},tls);
    return {target:{url:'https://127.0.0.1:1'},waitForStarted:async()=>{}};
  }});
  assert.equal(result.status,'INFRA_FAILURE',resultJSON(result));assert.equal(result.cleanup,'passed');
});
test('WebSocket client deadline after actual downstream start',async()=>{
  const out=await scenario({protocol:'websocket',phase:'open',action:'client-deadline'});assert.equal(out.result.status,'PASS',resultJSON(out.result));
});
test('client-only transport success cannot satisfy required downstream probe',async()=>{
  await assert.rejects(assertProtocolContract(contract(),{protocol:'http2',async prepare(ctx){
    const target=await ctx.listenHttp2(()=>{});
    return {target,waitForStarted:async()=>{}};
  }}),error=>error.name==='ContractAssertionError');
});
test('unsupported phase/options and unbounded paths rejected',async()=>{
  const p={protocol:'http2',prepare:()=>{throw new Error('must not call');}};
  for(const input of [{...p,path:'//example.com'},{...p,path:'/a'.repeat(1100)},{...p,phase:'message'},{...p,unknown:true},{...p,webSocketMessage:'bad'}]){
    await assert.rejects(runProtocolContract(contract(),input),TypeError);
  }
});


test('optional ws client actually terminates TCP before upstream cooperative cancellation',async()=>{
  const good=await scenario({protocol:'websocket',phase:'message',webSocketDisconnect:'terminate',initial:'work'});
  assert.equal(good.result.status,'PASS',resultJSON(good.result));assert.equal(good.closeCode,1006);assert.equal(good.active,0);
  const broken=await scenario({protocol:'websocket',phase:'open',webSocketDisconnect:'terminate',cooperative:false});
  assert.equal(broken.result.status,'CONTRACT_VIOLATION',resultJSON(broken.result));assert.equal(broken.closeCode,1006);assert.equal(broken.active,0);
  const control=await scenario({protocol:'websocket',phase:'message',webSocketDisconnect:'terminate',action:'connected'});
  assert.equal(control.result.status,'PASS',resultJSON(control.result));assert.equal(control.closeCode,1000);
});
test('HTTPS and secure H2 do not accept a trusted certificate for the wrong host',async()=>{
  const wrong={key:Buffer.from(fixture.wrongHostKey,'base64'),cert:Buffer.from(fixture.wrongHostCert,'base64'),ca:Buffer.from(fixture.wrongHostCert,'base64')};
  for(const protocol of ['https','http2']){
    const {result}=await scenario({protocol,phase:'pre-headers',customTls:wrong,secureH2:protocol==='http2'});
    assert.notEqual(result.status,'PASS',resultJSON(result));assert.equal(result.actionMs,null);assert.equal(result.cleanup,'passed');
  }
});

test('WebSocket redirects cannot contact a different listener',async()=>{
  const redirectScope=new HttpScope();
  let reached=0;
  const endpoint=await redirectScope.listen((_req,res)=>{reached++;res.end();});
  try{
    for(const webSocketDisconnect of ['close','terminate']){
      const result=await runProtocolContract(contract(),{protocol:'websocket',webSocketDisconnect,async prepare(ctx){
        const target=await ctx.listenWebSocket((_req,socket)=>socket.end('HTTP/1.1 302 Found\r\nLocation: '+endpoint.url+'\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'));
        return {target,waitForStarted:async()=>{}};
      }});
      assert.notEqual(result.status,'PASS',resultJSON(result));assert.equal(result.actionMs,null);assert.equal(result.cleanup,'passed');
    }
    assert.equal(reached,0);
  }finally{await redirectScope.close();}
});

test('caller cleanup failure cannot hide successful observation and owned upstream is still released',async()=>{
  const {result,active}=await scenario({protocol:'http2',phase:'stream',cleanup:()=>{throw new Error('private error');}});
  assert.equal(result.status,'CLEANUP_FAILURE',resultJSON(result));
  assert.equal(result.assessment.status,'PASS');assert.equal(active,0);
  assert.ok(!resultJSON(result).includes('private error'));
});

test('simple protocol helper automatically performs connected and cancellation controls',async()=>{
  const check=createProtocolCancellationTester({protocol:'http2',phase:'stream',withinMs:180,controlWithinMs:200,
    app:(url,{listenHttp2})=>listenHttp2(stream=>hop(url,{data:chunk=>{if(!stream.destroyed)stream.write(chunk);},finish:()=>{if(!stream.destroyed)stream.end();},close:f=>stream.once('close',f),cooperative:true}))});
  const first=await check('/search');assert.equal(first.connected.status,'PASS');assert.equal(first.cancellation.status,'PASS');
  const second=await check('/other');assert.equal(second.cancellation.status,'PASS');
  await assert.rejects(assertProtocolCancellation({protocol:'https',withinMs:180,controlWithinMs:200,path:'/search',
    app:(url,{listenHttps})=>listenHttps((_req,res)=>hop(url,{data:chunk=>res.write(chunk),finish:()=>res.end(),close:f=>res.once('close',f),cooperative:false}),tls)}),error=>error.result.status==='CONTRACT_VIOLATION');
});
test('secure WebSocket verifies TLS and uses actual clean and abrupt disconnects',async()=>{
  for(const webSocketDisconnect of ['close','terminate']){
    const good=await scenario({protocol:'websocket',phase:'message',webSocketDisconnect,secureWs:true,initial:'work'});
    assert.equal(good.result.status,'PASS',resultJSON(good.result));assert.equal(good.closeCode,webSocketDisconnect==='terminate'?1006:4001);assert.equal(good.active,0);
    const broken=await scenario({protocol:'websocket',phase:'open',webSocketDisconnect,secureWs:true,cooperative:false});
    assert.equal(broken.result.status,'CONTRACT_VIOLATION',resultJSON(broken.result));assert.equal(broken.closeCode,webSocketDisconnect==='terminate'?1006:4001);
  }
  const control=await scenario({protocol:'websocket',phase:'message',secureWs:true,action:'connected'});
  assert.equal(control.result.status,'PASS',resultJSON(control.result));assert.equal(control.closeCode,1000);
});
test('secure WebSocket rejects trusted certificate for wrong host',async()=>{
  const wrong={key:Buffer.from(fixture.wrongHostKey,'base64'),cert:Buffer.from(fixture.wrongHostCert,'base64'),ca:Buffer.from(fixture.wrongHostCert,'base64')};
  const {result}=await scenario({protocol:'websocket',phase:'open',secureWs:true,customTls:wrong});
  assert.notEqual(result.status,'PASS',resultJSON(result));assert.equal(result.actionMs,null);assert.equal(result.cleanup,'passed');
});
test('HTTPS and TLS HTTP/2 carry bounded methods, headers and request bodies into actual app',async()=>{
  for(const protocol of ['https','http2']){
    for(const method of ['POST','PUT','PATCH','DELETE']){
      const payload=Buffer.from('hello '+method);
      let incoming=0;
      const check=createProtocolCancellationTester({
        protocol,method,headers:{'x-test-only':'test-header'},body:payload,expectedStatus:method==='POST'?201:200,withinMs:250,controlWithinMs:300,
        app:(url,listeners)=>{
          const start=async (req,res,headers,actualMethod)=>{
            const chunks=[];for await(const chunk of req)chunks.push(chunk);
            assert.equal(headers['x-test-only'],'test-header');
            assert.equal(actualMethod,method);
            assert.deepEqual(Buffer.concat(chunks),payload);
            incoming++;
            hop(url,{data:chunk=>{if(!res.destroyed){
              if(method==='POST'&&!res.headersSent){if(protocol==='https')res.statusCode=201;else res.respond({':status':201});}
              res.write(chunk);
            }},finish:()=>{if(!res.destroyed)res.end();},close:f=>res.once('close',f),cooperative:true});
          };
          return protocol==='https'?listeners.listenHttps((req,res)=>start(req,res,req.headers,req.method),tls):
            listeners.listenHttp2((stream,headers)=>start(stream,stream,headers,headers[':method']),tls);
        },
      });
      const result=await check('/work');
      assert.equal(result.connected.status,'PASS');
      assert.equal(result.cancellation.status,'PASS');
      assert.equal(incoming,2);
      assert.ok(!resultJSON(result.cancellation).includes('test-header'));
    }
  }
});
test('protocol HTTP option validation rejects unsafe headers and staged uploads before prepare',async()=>{
  const opt={protocol:'https',prepare:()=>{throw new Error('must not run');}};
  for(const bad of [{method:'CONNECT'},{headers:{host:'example.com'}},{body:'GET cannot carry body'},{method:'POST',body:'a'.repeat(65537)},{method:'POST',upload:{first:'a',rest:'b'}},{protocol:'websocket',method:'POST'},{expectedStatus:404},{protocol:'websocket',expectedStatus:200}]){
    await assert.rejects(runProtocolContract(contract(),{...opt,...bad}),TypeError);
  }
});
