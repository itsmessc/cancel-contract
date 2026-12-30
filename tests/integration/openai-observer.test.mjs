import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {defineContract,runContract,watchOpenAIBackgroundResponse} from 'cancel-contract';

const id='resp_synthetic_test';
async function scenario({final='cancelled',mustRelease=false,wrongIdentity=false,background=true,neverStarts=false}={}){
  let status='queued',observer,retrievals=0;
  const contract=defineContract({action:'disconnect',withinMs:180,setupTimeoutMs:300,cleanupTimeoutMs:1000,barriers:['model'],operations:[{
    id:'model',policy:'should-cancel',capabilities:['started','cancelled','completed','failed','released'],
    ...(mustRelease?{required:['released']}:{})
  }]});
  const result=await runContract(contract,{
    async setup({probe,signal}){
      observer=watchOpenAIBackgroundResponse(probe('model'),{responseId:id,intervalMs:10,readTimeoutMs:100,
        async retrieve(responseId,readSignal){
          assert.equal(responseId,id);assert.equal(readSignal.aborted,false);retrievals++;
          return {id:wrongIdentity?'resp_other':id,background,status,output:['synthetic material never in report']};
        }});
      if(!neverStarts){await delay(20);status='in_progress';}
      await observer.waitForStarted(signal);
    },
    action({markAction}){markAction('disconnect');status=final;},
    async cleanup(){await observer?.close();}
  });
  assert.ok(retrievals>0);
  assert.ok(!JSON.stringify(result).includes(id));
  assert.ok(!JSON.stringify(result).includes('synthetic material'));
  return result;
}
test('OpenAI background observer maps confirmed cancellation; does not claim release',async()=>{
  const result=await scenario();
  assert.equal(result.status,'PASS');
  assert.ok(result.timeline.some(e=>e.kind==='signal'&&e.signal==='cancelled'));
  assert.ok(result.timeline.some(e=>e.kind==='unavailable'&&e.signal==='released'));
  assert.ok(!result.timeline.some(e=>e.kind==='signal'&&e.signal==='released'));
});
test('same provider cancellation cannot satisfy a contract explicitly requiring resource release',async()=>{
  assert.equal((await scenario({mustRelease:true})).status,'MISSING_CAPABILITY');
});
test('incomplete and completed responses are not cancellation',async()=>{
  for(const final of ['incomplete','completed','failed']){
    const result=await scenario({final});
    assert.equal(result.status,'CONTRACT_VIOLATION');
  }
});
test('wrong response ID, non-background response and unobserved running state never pass',async()=>{
  for(const opts of [{wrongIdentity:true},{background:false},{neverStarts:true}]){
    const result=await scenario(opts);
    assert.notEqual(result.status,'PASS');
    assert.equal(result.actionMs,null);
  }
});
test('unknown provider status, accessor status and invalid options fail closed',async()=>{
  const probe={emit(){return true;},unavailable(){return true;}};
  assert.throws(()=>watchOpenAIBackgroundResponse(probe,{responseId:'http://bad.invalid',retrieve:()=>({})}),TypeError);
  assert.throws(()=>watchOpenAIBackgroundResponse(probe,{responseId:id,retrieve:null}),TypeError);
  let accessed=0;
  const observer=watchOpenAIBackgroundResponse(probe,{responseId:id,intervalMs:5,retrieve:()=>({
    id,background:true,get status(){accessed++;return 'cancelled';}
  })});
  try{await assert.rejects(observer.waitForStarted(new AbortController().signal));assert.equal(accessed,0);}finally{await observer.close();}
  assert.notEqual((await scenario({final:'unrecognized'})).status,'PASS');
});
