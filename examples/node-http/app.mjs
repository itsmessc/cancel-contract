import http from 'node:http';

// Ordinary app code: no dependency on the testing library.
export function createApp(upstreamUrl, {broken=false}={}) {
  return (_req,res)=>{
    const outgoing=http.get(upstreamUrl,{agent:false},upstream=>{
      upstream.on('error',()=>res.destroy());
      if(res.destroyed){upstream.resume();return;}
      res.writeHead(upstream.statusCode??502,{'Content-Type':upstream.headers['content-type']??'text/plain'});
      upstream.pipe(res);
    });
    outgoing.on('error',()=>{if(!res.destroyed)res.destroy();});
    res.once('close',()=>{
      if(!res.writableFinished&&!broken)outgoing.destroy();
    });
  };
}
