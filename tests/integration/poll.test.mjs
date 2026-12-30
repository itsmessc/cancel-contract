import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {defineContract,runContract,watchOperation} from 'cancel-contract';

function contract(action='disconnect',withinMs=160){
  return defineContract({action,withinMs,setupTimeoutMs:1000,actionTimeoutMs:500,cleanupTimeoutMs:1000,
    barriers:['work'],operations:[{id:'work',policy:action==='connected'?'should-complete':'should-cancel',
      capabilities:['started','cancelled','completed','failed','released'],required:['released']}]});
}
async function scenario({action='disconnect',broken=false,badStatus=false,regress=false}={}){
  // A separately observed synthetic provider status URL; no real provider calls.
  let state='pending',released=false,deny=false,observer,server;
  const result=await runContract(contract(action),{
    async setup({probe,signal}){
      server=createServer((_req,res)=>{
        res.writeHead(deny?503:200,{'content-type':'application/json'});
        res.end(JSON.stringify({state,released}));
      });
      server.listen(0,'127.0.0.1');await once(server,'listening');
      const url='http://127.0.0.1:'+server.address().port;
      observer=watchOperation(probe('work'),{intervalMs:10,readTimeoutMs:200,async read(signal){
        const r=await fetch(url,{signal});if(!r.ok)throw new Error('provider unavailable');return r.json();
      }});
      state='running';await observer.waitForStarted(signal);
    },
    async action({markAction}){
      assert.equal(markAction(action),true);
      if(badStatus){deny=true;return;}
      if(broken)return;
      state=action==='connected'?'completed':'cancelled';released=true;
      if(regress){await delay(35);state='running';released=false;}
    },
    async cleanup(){
      await observer?.close();
      if(server?.listening){server.close();server.closeAllConnections();await once(server,'close');}
    }
  });
  return result;
}
test('poll independently observed work, completion and release',async()=>{
  const result=await scenario();assert.equal(result.status,'PASS');
  assert.ok(result.timeline.some(e=>e.kind==='signal'&&e.signal==='cancelled'));
  assert.equal((await scenario({action:'connected'})).status,'PASS');
});
test('provider still running is not cancelled because client action happened',async()=>{
  const result=await scenario({broken:true});assert.equal(result.status,'CONTRACT_VIOLATION');
  assert.ok(result.assessment.findings.some(f=>f.code==='REQUIRED_MISSING'&&f.signal==='cancelled'));
});
test('status loss and nonmonotonic evidence fail closed',async()=>{
  for(const options of [{badStatus:true},{regress:true}]){
    const result=await scenario(options);
    assert.equal(result.status,'MISSING_CAPABILITY');
  }
});
test('read timeout after start cannot fake success; close consumes late rejection',async()=>{
  let calls=0,observer;
  const result=await runContract(contract(),{
    async setup({probe,signal}){
      observer=watchOperation(probe('work'),{intervalMs:5,readTimeoutMs:30,read(){calls++;return calls===1?{state:'running',released:false}:new Promise((_resolve,reject)=>setTimeout(()=>reject(new Error('late status failure')),80));}});
      await observer.waitForStarted(signal);
    },
    action({markAction}){markAction('disconnect');},
    async cleanup(){await observer.close();}
  });
  assert.equal(result.status,'MISSING_CAPABILITY');
});
test('reject invalid status observer options and stop never-read observer',async()=>{
  const probe={emit(){return true;},unavailable(){return true;}};
  for(const options of [{read:()=>null,unknown:1},{read:()=>null,intervalMs:0},{read:()=>null,readTimeoutMs:60001}]){
    assert.throws(()=>watchOperation(probe,options),TypeError);
  }
  const controller=new AbortController();controller.abort();
  const observer=watchOperation(probe,{read:()=>new Promise(()=>{})});
  await assert.rejects(observer.waitForStarted(controller.signal));
  await observer.close();
});

test('provider terminal cancellation without release evidence is explicit, never a release pass',async()=>{
  for(const mustRelease of [false,true]){
    const contract=defineContract({action:'disconnect',withinMs:160,barriers:['work'],operations:[{
      id:'work',policy:'should-cancel',capabilities:['started','cancelled','completed','failed','released'],
      ...(mustRelease?{required:['released']}:{})
    }]});
    let state='running',observer;
    const result=await runContract(contract,{
      async setup({probe,signal}){
        observer=watchOperation(probe('work'),{intervalMs:5,read:()=>({state,released:null})});
        await observer.waitForStarted(signal);
      },
      action({markAction}){markAction('disconnect');state='cancelled';},
      async cleanup(){await observer.close();}
    });
    assert.equal(result.status,mustRelease?'MISSING_CAPABILITY':'PASS');
    assert.ok(result.timeline.some(e=>e.kind==='unavailable'&&e.signal==='released'));
    assert.ok(!result.timeline.some(e=>e.kind==='signal'&&e.signal==='released'));
  }
});
