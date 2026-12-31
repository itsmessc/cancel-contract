// Two independent HTTP dependencies. --broken leaves one running on disconnect.
import { createMultiCancellationTester, ContractAssertionError, formatResult } from 'cancel-contract';

const broken=process.argv.includes('--broken');
const check=createMultiCancellationTester({
  dependencies:['search','recommendations'],
  withinMs:500,
  controlWithinMs:1500,
  app:urls=>async(req,res)=>{
    if(req.method!=='GET'||new URL(req.url??'/','http://localhost').pathname!=='/api/search'){
      res.writeHead(404).end();return;
    }
    const controller=new AbortController();
    const close=()=>{if(!res.writableFinished)controller.abort();};
    res.once('close',close);
    try{
      const [search,recommendations]=await Promise.all([
        fetch(urls.search,{signal:controller.signal}).then(r=>r.json()),
        fetch(urls.recommendations,broken?{}:{signal:controller.signal}).then(r=>r.json())
      ]);
      if(!res.destroyed)res.writeHead(200,{'content-type':'application/json'})
        .end(JSON.stringify({search,recommendations}));
    }catch{
      if(!res.destroyed&&!res.headersSent)res.writeHead(502).end();
    }finally{res.off('close',close);}
  }
});

try{
  const {connected,cancellation}=await check('/api/search');
  console.log('Connected control: '+connected.status);
  console.log(formatResult(cancellation));
}catch(error){
  console.error(error instanceof ContractAssertionError?formatResult(error.result):error.message);
  process.exitCode=1;
}
