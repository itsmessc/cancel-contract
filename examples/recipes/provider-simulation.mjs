// Entirely local simulation of a provider's durable status API. No API key,
// network provider, billing, or real AI calls are involved.
import { randomBytes } from 'node:crypto';
import { createOpenAIBackgroundCancellationTester, ContractAssertionError, formatResult } from 'cancel-contract';

const statuses=new Map();
const broken=process.argv.includes('--broken');
const check=createOpenAIBackgroundCancellationTester({
  withinMs:600,
  controlWithinMs:1500,
  setupTimeoutMs:2500,
  barrierTimeoutMs:1500,
  intervalMs:10,
  readTimeoutMs:300,
  async retrieve(id,signal){
    if(signal.aborted)throw new Error('Observation aborted');
    const status=statuses.get(id);
    if(!status)throw new Error('Unknown synthetic response');
    return {id,background:true,status};
  },
  app({reportResponseId,onCleanup}){
    const owned=new Set();
    const timers=new Set();
    onCleanup(()=>{
      for(const timer of timers)clearTimeout(timer);
      for(const id of owned)statuses.delete(id);
    });
    return (_req,res)=>{
      const id='resp_'+randomBytes(12).toString('hex');
      owned.add(id);statuses.set(id,'in_progress');
      reportResponseId(id);
      const timer=setTimeout(()=>{
        timers.delete(timer);
        if(statuses.get(id)!=='in_progress')return;
        statuses.set(id,'completed');
        if(!res.destroyed)res.writeHead(200).end('done');
      },250);
      timers.add(timer);
      res.once('close',()=>{
        if(!res.writableFinished&&!broken&&statuses.get(id)==='in_progress'){
          clearTimeout(timer);timers.delete(timer);statuses.set(id,'cancelled');
        }
      });
    };
  }
});

try{
  const {connected,cancellation}=await check('/api/generate');
  console.log('Connected control: '+connected.status);
  console.log(formatResult(cancellation));
}catch(error){
  console.error(error instanceof ContractAssertionError?formatResult(error.result):error.message);
  process.exitCode=1;
}
