import { defineContract, stalledUpstream } from 'cancel-contract';

/** Actual GET handler; broken variant differs only in propagation. */
export function createNodeScenario({cooperative=true,phase='pre-headers',withinMs=250}={}) {
  const contract=defineContract({
    action:'disconnect',withinMs,barriers:['upstream'],
    operations:[{id:'upstream',policy:'should-cancel',
      capabilities:['started','cancelled','completed','released','failed'],required:['released']}],
  });
  const options={
    phase,
    async prepare({scope,probe}){
      const upstream=await stalledUpstream(scope,probe('upstream'),phase);
      const target=await scope.listen((_req,res)=>{
        const hop=scope.request(upstream.target,'/work',{
          onResponse(response){
            if(!res.destroyed){res.writeHead(response.statusCode ?? 502);response.pipe(res);}
          },
        });
        res.once('close',()=>{
          if(!res.writableFinished && cooperative)hop.abort();
        });
      });
      return {target,waitForStarted:signal=>upstream.waitForStarted(signal)};
    },
  };
  return {contract,options};
}
