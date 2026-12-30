import test from 'node:test';
import assert from 'node:assert/strict';
import { defineContract, runHttpContract, stalledUpstream, resultJSON } from '../../dist/index.js';
import { proxyScenario } from '../../fixtures/apps/proxy.mjs';

const signals=['started','cancelled','completed','released','failed'];
const zero={servers:0,serverSockets:0,exchanges:0,timers:0};
for(const cancelDurable of [false,true]){
  test('durable operation '+(cancelDurable?'incorrectly cancelled':'completes despite disconnect'),async()=>{
    const contract=defineContract({
      action:'disconnect',withinMs:250,barriers:['requestWork','durableWork'],
      operations:[
        {id:'requestWork',policy:'should-cancel',capabilities:signals,required:['released']},
        {id:'durableWork',policy:'should-complete',capabilities:signals,required:['released']},
      ],
    });
    const result=await runHttpContract(contract,{phase:'pre-headers',async prepare({scope,probe}){
      const work=await stalledUpstream(scope,probe('requestWork'));
      const durable=await stalledUpstream(scope,probe('durableWork'));
      const target=await scope.listen((_req,res)=>{
        const a=scope.request(work.target);
        const b=scope.request(durable.target);
        res.once('close',()=>{
          if(!res.writableFinished){a.abort();if(cancelDurable)b.abort();else durable.release();}
        });
      });
      return {target,waitForStarted:async signal=>{await Promise.all([work.waitForStarted(signal),durable.waitForStarted(signal)]);}};
    }});
    assert.equal(result.status,cancelDurable?'CONTRACT_VIOLATION':'PASS',resultJSON(result));
    assert.deepEqual(result.transport.cleanupResources,zero);
    assert.ok(result.timeline.some(e=>e.phase==='observation'&&e.operation===2&&e.signal===(cancelDurable?'cancelled':'completed')));
  });
}
test('server deadline marked twice is invalid even if downstream response succeeds',async()=>{
  let trigger;
  const contract=defineContract({
    action:'server-deadline',withinMs:120,barriers:['work'],
    operations:[{id:'work',policy:'should-cancel',capabilities:signals,required:['released']}],
  });
  const result=await runHttpContract(contract,{phase:'pre-headers',async prepare({scope,probe}){
    const f=await stalledUpstream(scope,probe('work'));
    const target=await scope.listen((_req,res)=>{
      const hop=scope.request(f.target);
      trigger=mark=>scope.after(10,()=>{mark();mark();hop.abort();res.writeHead(504).end();});
    });
    return {target,waitForStarted:s=>f.waitForStarted(s),armServerDeadline:mark=>trigger(mark)};
  }});
  assert.equal(result.status,'INVALID_SCENARIO',resultJSON(result));
  assert.ok(result.assessment.findings.some(f=>f.code==='ACTION_DUPLICATE'));
  assert.deepEqual(result.transport.cleanupResources,zero);
});
test('streamed non-200 error is not a successful cancellation scenario',async()=>{
  const contract=defineContract({action:'disconnect',withinMs:100,barriers:['work'],
    operations:[{id:'work',policy:'should-cancel',capabilities:signals,required:['released']}]});
  const result=await runHttpContract(contract,{phase:'stream',async prepare({scope,probe}){
    const f=await stalledUpstream(scope,probe('work'));
    const target=await scope.listen((_req,res)=>{
      const hop=scope.request(f.target);
      res.writeHead(503);res.write('unrelated failure');
      res.once('close',()=>hop.abort());
    });
    return {target,waitForStarted:s=>f.waitForStarted(s)};
  }});
  assert.equal(result.status,'INFRA_FAILURE',resultJSON(result));assert.equal(result.actionMs,null);
  assert.deepEqual(result.transport.cleanupResources,zero);
});
test('seeded regression: 40 actual HTTP scenarios, no misclassifications or owned-resource leaks',async()=>{
  let seed=20261230;
  function next(){seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed;}
  const actions=['disconnect','client-deadline','server-deadline','connected'];
  const cases=Array.from({length:40},(_,i)=>{
    const action=actions[i%actions.length],random=next();
    return {action,phase:action==='server-deadline'||(random&8)===0?'pre-headers':'stream',cooperative:(random&16)===0};
  });
  for(let i=0;i<cases.length;i+=5){
    const batch=cases.slice(i,i+5);
    const results=await Promise.all(batch.map(params=>proxyScenario({...params,contractOverrides:{withinMs:250}})));
    results.forEach(({result,active},j)=>{
      const item=batch[j];
      assert.equal(result.status,item.cooperative||item.action==='connected'?'PASS':'CONTRACT_VIOLATION',resultJSON(result));
      assert.deepEqual(result.transport.cleanupResources,zero);
      assert.equal(active,0);
    });
  }
});
