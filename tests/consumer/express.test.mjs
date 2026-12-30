import express from 'express';
import { describe,it,expect } from 'vitest';
import Ajv2020 from 'ajv/dist/2020.js';
import schema from 'cancel-contract/result.schema.json' with {type:'json'};
import { assertCancellation,assertHttpContract,defineContract,stalledUpstream,toReport,ContractAssertionError } from 'cancel-contract';

const validate=new Ajv2020({strict:true}).compile(schema);
function expressScenario(cooperative,phase){
  const contract=defineContract({action:'disconnect',withinMs:300,barriers:['upstream'],operations:[
    {id:'upstream',policy:'should-cancel',capabilities:['started','cancelled','completed','released','failed'],required:['released']},
  ]});
  return {contract,options:{phase,path:'/search',async prepare({scope,probe}){
    const f=await stalledUpstream(scope,probe('upstream'),phase);
    const app=express();
    app.get('/search',(_req,res)=>{
      const hop=scope.request(f.target,'/',{onResponse(response){
        if(!res.destroyed){res.status(response.statusCode??502);response.pipe(res);}
      }});
      res.once('close',()=>{if(!res.writableFinished&&cooperative)hop.abort();});
    });
    const target=await scope.listen((req,res)=>{app(req,res);});
    return {target,waitForStarted:s=>f.waitForStarted(s)};
  }}};
}
describe('independent packed Express consumer in Vitest',()=>{
  it.each(['pre-headers','stream'])('healthy %s',async phase=>{
    const {contract,options}=expressScenario(true,phase);
    const result=await assertHttpContract(contract,options);
    expect(result.status).toBe('PASS');expect(validate(toReport(result))).toBe(true);
    expect(result.transport.cleanupResources).toEqual({servers:0,serverSockets:0,exchanges:0,timers:0});
  });
  it.each(['pre-headers','stream'])('broken %s',async phase=>{
    const {contract,options}=expressScenario(false,phase);
    const pending=assertHttpContract(contract,options);
    await expect(pending).rejects.toBeInstanceOf(ContractAssertionError);
    await expect(pending).rejects.toMatchObject({result:{status:'CONTRACT_VIOLATION',cleanup:'passed'}});
  });
});

function makeExpressApp(upstreamUrl, broken=false){
  const app=express();
  app.get('/search',async(_req,res)=>{
    const controller=new AbortController();
    res.once('close',()=>{if(!res.writableFinished&&!broken)controller.abort();});
    try{const response=await fetch(upstreamUrl,{signal:controller.signal});const data=await response.json();if(!res.destroyed)res.json(data);}
    catch{if(!res.destroyed)res.status(502).end();}
  });
  return app;
}
it('minimal installed API with a standard Express factory',async()=>{
  const result=await assertCancellation({app:makeExpressApp,path:'/search'});
  expect(result.connected.status).toBe('PASS');expect(result.cancellation.status).toBe('PASS');
});
it('minimal installed API finds a missing Express abort',async()=>{
  await expect(assertCancellation({app:url=>makeExpressApp(url,true),path:'/search'}))
    .rejects.toMatchObject({code:'ERR_CANCEL_CONTRACT',result:{status:'CONTRACT_VIOLATION',action:'disconnect'}});
});
