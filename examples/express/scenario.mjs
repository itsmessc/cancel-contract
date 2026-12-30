import express from 'express';
import { defineContract, stalledUpstream } from 'cancel-contract';

/** Express runs on a scope-owned real listener instead of app.listen on a fixed port. */
export function createExpressScenario({cooperative=true,phase='pre-headers'}={}) {
  const contract=defineContract({
    action:'disconnect',withinMs:250,barriers:['upstream'],
    operations:[{id:'upstream',policy:'should-cancel',
      capabilities:['started','cancelled','completed','released','failed'],required:['released']}],
  });
  const options={
    phase,path:'/search',
    async prepare({scope,probe}){
      const upstream=await stalledUpstream(scope,probe('upstream'),phase);
      const app=express();
      app.disable('x-powered-by');
      app.get('/search',(_req,res)=>{
        const hop=scope.request(upstream.target,'/search-backend',{
          onResponse(response){
            if(!res.destroyed){res.status(response.statusCode ?? 502);response.pipe(res);}
          },
        });
        res.once('close',()=>{
          if(!res.writableFinished && cooperative)hop.abort();
        });
      });
      const target=await scope.listen((req,res)=>{app(req,res);});
      return {target,waitForStarted:signal=>upstream.waitForStarted(signal)};
    },
  };
  return {contract,options};
}
