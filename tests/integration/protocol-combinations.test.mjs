import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import { defineContract, runProtocolContract, assertProtocolCancellation, stalledUpstream, resultJSON } from 'cancel-contract';

const identity=JSON.parse(readFileSync(new URL('../fixtures/loopback-tls.json',import.meta.url),'utf8'));
const tls={key:Buffer.from(identity.key,'base64'),cert:Buffer.from(identity.cert,'base64'),ca:Buffer.from(identity.cert,'base64')};
const targets=[
  {name:'HTTPS',protocol:'https',secure:true},
  {name:'h2c',protocol:'http2',secure:false},
  {name:'secure H2',protocol:'http2',secure:true},
];
const capabilities=['started','cancelled','completed','released','failed'];
function contract(action='disconnect',overrides={}){
  return defineContract({action,withinMs:180,setupTimeoutMs:1500,actionTimeoutMs:800,cleanupTimeoutMs:1800,
    barriers:['upstream'],operations:[{id:'upstream',policy:action==='connected'?'should-complete':'should-cancel',capabilities,required:['released']}],...overrides});
}
function listen(listeners,target,handler){
  return target.protocol==='https'?listeners.listenHttps((req,res)=>handler(req,res,req.headers),tls):
    listeners.listenHttp2((stream,headers)=>handler(stream,stream,headers),target.secure?tls:undefined);
}
function sendHeaders(target,res,contentType,status=200){
  const headers={'content-type':contentType};
  if(target.protocol==='https')res.writeHead(status,headers);
  else res.respond({':status':status,...headers});
}
// A real streaming proxy to an independent, stalled HTTP/1.1 fixture. On a
// broken client disconnect, do not terminate the outgoing request. The
// test scope will close it in cleanup, which cannot satisfy observations.
function proxy(url,target,{broken=false,upload=false,sse='normal',records}={}){
  return (req,res,headers)=>{
    const record={bytes:[],completeEventSent:false,completeBeforeClose:false,reset:undefined,sessionAliveAtReset:undefined};
    records?.push(record);
    const contentLength=upload?Number(headers['content-length']??9):0;
    let received=0;
    let timer;
    let first=true;
    const save=()=>{record.completeBeforeClose=record.completeEventSent;if(target.protocol==='http2'){
      record.reset=res.rstCode;
      record.sessionAliveAtReset=!!session&&!session.closed&&!session.destroyed;
    }};
    const session=target.protocol==='http2'?res.session:undefined;
    const out=request(url,{agent:false,method:upload?'POST':'GET',...(upload?{headers:{'Content-Length':String(contentLength)}}:{})},upstream=>{
      upstream.on('error',()=>{});
      if(res.destroyed){upstream.resume();return;}
      sendHeaders(target,res,sse==='wrongMime'?'text/plain':upstream.headers['content-type']??'text/plain',sse==='wrongStatus'?503:200);
      upstream.on('data',chunk=>{
        if(res.destroyed)return;
        if(sse==='normal'||sse==='wrongMime'||sse==='wrongStatus'||upload){res.write(chunk);record.completeEventSent=true;return;}
        if(!first){if(sse==='split')res.write(chunk);return;}
        first=false;
        res.write(': heartbeat\r\n\r\n');
        if(sse==='heartbeat')return;
        // A data line alone, including its CRLF, is not a complete SSE event.
        res.write('data: split-event\r\n');
        if(sse==='split'){
          timer=setTimeout(()=>{if(!res.destroyed){record.completeEventSent=true;res.write('\r\n');}},30);
        }
      });
      upstream.on('end',()=>{if(!res.destroyed)res.end();});
    });
    out.on('error',()=>{});
    const stop=()=>{if(!broken&&!out.writableFinished)out.destroy();else if(!broken&&!res.writableFinished)out.destroy();};
    req.once('aborted',stop);
    res.once('close',()=>{save();if(timer!==undefined)clearTimeout(timer);stop();});
    if(upload){
      req.on('data',chunk=>{received+=chunk.length;record.bytes.push(chunk);out.write(chunk);});
      // HTTP/2 may emit a readable end on reset; ending an incomplete outbound
      // body would obscure the deliberately broken variant. End only on full bytes.
      req.once('end',()=>{if(received===contentLength)out.end();});
    }else{req.resume();out.end();}
  };
}
async function advanced(target,phase,{action='disconnect',broken=false,sse='normal',missingObserver=false,missingWork=false}={}){
  let fixture;
  const records=[];
  const result=await runProtocolContract(contract(action),{
    protocol:target.protocol,phase,
    ...(phase==='upload'?{method:'POST',upload:{first:'first',rest:'rest'}}:{}),
    async prepare(ctx){
      fixture=await stalledUpstream(ctx.http,ctx.probe('upstream'),phase);
      const handler=missingWork?(_req,res)=>{
        if(phase==='sse'){sendHeaders(target,res,'text/event-stream');res.write('data: event\n\n');}
      }:proxy(fixture.target.url,target,{upload:phase==='upload',sse,broken,records});
      const targetUrl=await listen(ctx,target,handler);
      return {target:targetUrl,waitForStarted:signal=>fixture.waitForStarted(signal),
        ...(phase==='upload'&&!missingObserver?{waitForUpload:signal=>fixture.waitForUpload(signal)}:{}),
        complete:()=>{if(!fixture.release())throw new Error('fixture release failed');}};
    },
  });
  return {result,records,active:fixture.active()};
}
function clean(result,expected){
  assert.equal(result.status,expected,resultJSON(result));
  assert.equal(result.cleanup,'passed',resultJSON(result));
}
for(const target of targets){
  test(target.name+' SSE: connected, split data-event cancellation, broken propagation',async()=>{
    const control=await advanced(target,'sse',{action:'connected',sse:'split'});
    clean(control.result,'PASS');assert.equal(control.active,0);assert.equal(control.records[0].completeBeforeClose,true);
    const good=await advanced(target,'sse',{sse:'split'});
    clean(good.result,'PASS');assert.equal(good.active,0);assert.equal(good.records[0].completeBeforeClose,true);
    const broken=await advanced(target,'sse',{sse:'split',broken:true});
    clean(broken.result,'CONTRACT_VIOLATION');assert.equal(broken.active,0);
    assert.ok(broken.result.assessment.findings.some(f=>f.operation===1&&f.signal==='cancelled'));
    if(target.protocol==='http2'){
      assert.equal(good.records[0].reset,8);assert.equal(good.records[0].sessionAliveAtReset,true);
      assert.equal(broken.records[0].reset,8);assert.equal(broken.records[0].sessionAliveAtReset,true);
    }
  });
  test(target.name+' SSE negatives: heartbeat, incomplete data, invalid MIME/status, missing upstream',async()=>{
    for(const sse of ['heartbeat','partial','wrongMime','wrongStatus']){
      const out=await advanced(target,'sse',{sse});
      clean(out.result,'INVALID_SCENARIO');assert.equal(out.result.actionMs,null);assert.equal(out.active,0);
    }
    const missing=await advanced(target,'sse',{missingWork:true});
    clean(missing.result,'INVALID_SCENARIO');assert.equal(missing.result.actionMs,null);assert.equal(missing.active,0);
  });
  test(target.name+' staged upload convenience: send remaining bytes only in normal control',async()=>{
    const records=[];
    const out=await assertProtocolCancellation({
      protocol:target.protocol,phase:'upload',method:'POST',upload:{first:'first',rest:'rest'},
      withinMs:180,controlWithinMs:300,
      app:(url,listeners)=>listen(listeners,target,proxy(url,target,{upload:true,records})),
    });
    clean(out.connected,'PASS');clean(out.cancellation,'PASS');
    assert.deepEqual(records.map(r=>Buffer.concat(r.bytes).toString()),['firstrest','first']);
    if(target.protocol==='http2'){
      assert.equal(records[1].reset,8);assert.equal(records[1].sessionAliveAtReset,true);
    }
  });
  test(target.name+' staged upload rejects broken propagation and missing independent evidence',async()=>{
    const broken=await advanced(target,'upload',{broken:true});
    clean(broken.result,'CONTRACT_VIOLATION');assert.equal(broken.active,0);
    assert.deepEqual(broken.records.map(r=>Buffer.concat(r.bytes).toString()),['first']);
    assert.ok(broken.result.assessment.findings.some(f=>f.operation===1&&f.signal==='cancelled'));
    if(target.protocol==='http2'){assert.equal(broken.records[0].reset,8);assert.equal(broken.records[0].sessionAliveAtReset,true);}
    const missingObserver=await advanced(target,'upload',{missingObserver:true});
    clean(missingObserver.result,'INFRA_FAILURE');assert.equal(missingObserver.result.actionMs,null);
    const missingWork=await advanced(target,'upload',{missingWork:true});
    clean(missingWork.result,'INVALID_SCENARIO');assert.equal(missingWork.result.actionMs,null);assert.equal(missingWork.active,0);
  });
}
test('staged upload and SSE reject invalid options and do not alter WebSocket phases',async()=>{
  let called=0;
  const prepare=()=>{called++;throw new Error('must not run');};
  for(const bad of [
    {protocol:'https',phase:'upload',method:'POST'},
    {protocol:'http2',phase:'pre-headers',method:'POST',upload:{first:'a',rest:'b'}},
    {protocol:'http2',phase:'upload',method:'GET',upload:{first:'a',rest:'b'}},
    {protocol:'https',phase:'upload',method:'POST',upload:{first:'',rest:'b'}},
    {protocol:'websocket',phase:'sse'},{protocol:'websocket',phase:'upload',method:'POST',upload:{first:'a',rest:'b'}},
  ])await assert.rejects(runProtocolContract(contract(),{...bad,prepare}),TypeError);
  assert.equal(called,0);
});

test('SSE convenience and staged client deadlines use real protocol barriers',async()=>{
  for(const target of targets){
    const records=[];
    const sse=await assertProtocolCancellation({
      protocol:target.protocol,phase:'sse',withinMs:180,controlWithinMs:250,
      app:(url,listeners)=>listen(listeners,target,proxy(url,target,{sse:'split',records})),
    });
    clean(sse.connected,'PASS');clean(sse.cancellation,'PASS');
    assert.ok(records.every(r=>r.completeBeforeClose));
    const upload=await advanced(target,'upload',{action:'client-deadline'});
    clean(upload.result,'PASS');assert.equal(upload.result.action,'client-deadline');
    assert.deepEqual(upload.records.map(r=>Buffer.concat(r.bytes).toString()),['first']);
  }
});
