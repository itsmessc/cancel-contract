import test from 'node:test';
import assert from 'node:assert/strict';
import { createOpenAIBackgroundCancellationTester, assertOpenAIBackgroundCancellation, ContractAssertionError } from 'cancel-contract';

function setup({broken=false,reuse=false,duplicate=false}={}){
  const states=new Map();let count=0;
  const retrieve=(id)=>({id,background:true,status:states.get(id)});
  const app=({reportResponseId,onCleanup})=>{
    let timer;
    onCleanup(()=>{clearTimeout(timer);});
    return (_req,res)=>{
      const id=reuse?'resp_same':'resp_synthetic_'+(++count);
      states.set(id,'in_progress');
      reportResponseId(id);
      if(duplicate){try{reportResponseId('resp_wrong');}catch{/* Must not hide violation. */}}
      timer=setTimeout(()=>{states.set(id,'completed');if(!res.destroyed)res.end('done');},260);
      res.once('close',()=>{
        if(!res.writableFinished&&!broken){clearTimeout(timer);states.set(id,'cancelled');}
      });
    };
  };
  return {app,retrieve,withinMs:120,controlWithinMs:450,intervalMs:5,readTimeoutMs:150,setupTimeoutMs:1000};
}
test('actual app request + independent provider terminal status: simple route helper',async()=>{
  const check=createOpenAIBackgroundCancellationTester(setup());
  const result=await check('/generate');
  assert.equal(result.connected.status,'PASS');assert.equal(result.cancellation.status,'PASS');
  assert.ok(result.cancellation.timeline.some(e=>e.kind==='signal'&&e.operation===1&&e.signal==='cancelled'));
  assert.ok(result.cancellation.timeline.some(e=>e.kind==='unavailable'&&e.operation===1&&e.signal==='released'));
});
test('uncooperative app in provider status test does not pass client timeout',async()=>{
  await assert.rejects(assertOpenAIBackgroundCancellation({...setup({broken:true}),path:'/generate'}),
    e=>e instanceof ContractAssertionError&&e.result.status==='CONTRACT_VIOLATION'&&e.result.action==='disconnect');
});
test('duplicate or reused response ID fails closed',async()=>{
  for(const options of [{reuse:true},{duplicate:true}]){
    const check=createOpenAIBackgroundCancellationTester(setup(options));
    await assert.rejects(check('/generate'),e=>e instanceof ContractAssertionError&&e.result.status!=='PASS');
  }
});
test('wrong route options and unsupported request fields reject before app',async()=>{
  let calls=0;
  const options={app(){calls++;return (_req,res)=>res.end();},retrieve:()=>null};
  assert.throws(()=>createOpenAIBackgroundCancellationTester({...options,intervalMs:1001}),TypeError);
  assert.throws(()=>createOpenAIBackgroundCancellationTester({...options,upload:{first:'x',rest:'y'}}),TypeError);
  const check=createOpenAIBackgroundCancellationTester(options);
  await assert.rejects(check('https://remote.invalid'),TypeError);assert.equal(calls,0);
});

test('a reusable tester rejects an old response identity on later route checks',async()=>{
  let requests=0;
  const statuses=new Map();
  const check=createOpenAIBackgroundCancellationTester({withinMs:120,controlWithinMs:350,intervalMs:5,
    retrieve:id=>({id,background:true,status:statuses.get(id)}),
    app:({reportResponseId,onCleanup})=>{
      let timer;onCleanup(()=>clearTimeout(timer));
      return (_req,res)=>{
        const id='resp_old_'+(++requests<=2?requests:1);
        statuses.set(id,'in_progress');reportResponseId(id);
        timer=setTimeout(()=>{statuses.set(id,'completed');if(!res.destroyed)res.end();},200);
        res.once('close',()=>{if(!res.writableFinished){clearTimeout(timer);statuses.set(id,'cancelled');}});
      };
    }});
  assert.equal((await check('/one')).cancellation.status,'PASS');
  await assert.rejects(check('/two'),e=>e instanceof ContractAssertionError&&e.result.status!=='PASS');
});
