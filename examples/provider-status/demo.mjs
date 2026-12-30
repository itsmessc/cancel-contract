import http from 'node:http';
import { defineContract, runHttpContract, watchOperation, formatResult } from 'cancel-contract';

const broken=process.argv.includes('--broken');
const spec=defineContract({action:'disconnect',withinMs:500,barriers:['providerJob'],operations:[{
  id:'providerJob',policy:'should-cancel',
  capabilities:['started','cancelled','completed','failed','released'],required:['released']
}]});
let observer;
const result=await runHttpContract(spec,{
  phase:'pre-headers',
  async prepare({scope,probe}){
    // Synthetic local provider with a separate status interface.
    let state='pending',released=false;
    const status=await scope.listen((_req,res)=>{
      res.writeHead(200,{'Content-Type':'application/json'});
      res.end(JSON.stringify({state,released}));
    });
    const provider=await scope.listen((_req,res)=>{
      state='running';
      const stop=scope.after(3000,()=>{
        state='completed';released=true;res.end('result');
      });
      res.once('close',()=>{
        stop();
        if(!res.writableFinished&&state==='running'){state='cancelled';released=true;}
      });
    });
    // Actual application route, with only cancellation forwarding different.
    const target=await scope.listen((_req,res)=>{
      const outgoing=http.get(provider.url,{agent:false},upstream=>{
        upstream.on('error',()=>res.destroy());
        if(res.destroyed){upstream.resume();return;}
        upstream.pipe(res);
      });
      outgoing.on('error',()=>{if(!res.destroyed)res.destroy();});
      res.once('close',()=>{if(!res.writableFinished&&!broken)outgoing.destroy();});
    });
    observer=watchOperation(probe('providerJob'),{
      async read(signal){const r=await fetch(status.url,{signal});if(!r.ok)throw new Error('Status unavailable');return r.json();}
    });
    return {target,waitForStarted:signal=>observer.waitForStarted(signal)};
  },
  async cleanup(){await observer?.close();}
});
console.log(formatResult(result));
process.exitCode=result.status==='PASS'?0:1;
