// Real local HTTP/2 stream reset, with an independently observed HTTP upstream.
import http from 'node:http';
import { createProtocolCancellationTester, ContractAssertionError, formatResult } from 'cancel-contract';

const broken=process.argv.includes('--broken');
const check=createProtocolCancellationTester({
  protocol:'http2',
  withinMs:500,
  controlWithinMs:1500,
  app:(upstreamUrl,{listenHttp2})=>listenHttp2((stream,headers)=>{
    if(headers[':method']!=='GET'||headers[':path']!=='/api/search'){
      stream.respond({':status':404});stream.end();return;
    }
    const outgoing=http.get(upstreamUrl,{agent:false},response=>{
      if(stream.destroyed){response.resume();return;}
      stream.respond({':status':response.statusCode??502});
      response.pipe(stream);
    });
    outgoing.on('error',()=>{if(!stream.destroyed)stream.destroy();});
    stream.once('close',()=>{
      // A reset can leave writableFinished true. Closing the outgoing request
      // on every stream close is safe after normal completion as well.
      if(!broken)outgoing.destroy();
    });
    stream.resume();
  })
});

try{
  const {connected,cancellation}=await check('/api/search');
  console.log('Connected control: '+connected.status);
  console.log(formatResult(cancellation));
}catch(error){
  console.error(error instanceof ContractAssertionError?formatResult(error.result):error.message);
  process.exitCode=1;
}
