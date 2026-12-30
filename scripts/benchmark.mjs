import { performance } from 'node:perf_hooks';
import { assertHttpContract, formatResult, resultJSON } from 'cancel-contract';
import { createNodeScenario } from '../examples/node-http/scenario.mjs';
const zero={servers:0,serverSockets:0,exchanges:0,timers:0};
const withinMs=180;
const measurements=[];
async function once(){
  const {contract,options}=createNodeScenario({withinMs});
  const started=performance.now();
  const result=await assertHttpContract(contract,options);
  const elapsed=performance.now()-started;
  if(JSON.stringify(result.transport.cleanupResources)!==JSON.stringify(zero))throw new Error('Owned resource leak');
  const reportStart=performance.now();
  let bytes=0;
  for(let i=0;i<100;i++){bytes=Buffer.byteLength(resultJSON(result));formatResult(result);}
  const reportMs=(performance.now()-reportStart)/100;
  return {elapsed,overhead:elapsed-withinMs,reportMs,bytes};
}
const round=n=>Number(n.toFixed(3));
const stats=values=>{
  const sorted=[...values].sort((a,b)=>a-b);
  const quantile=p=>sorted[Math.min(sorted.length-1,Math.ceil(sorted.length*p)-1)];
  return {min:round(sorted[0]),median:round(quantile(.5)),p95:round(quantile(.95)),max:round(sorted.at(-1))};
};
for(const [mode,count,batch] of [['serial',12,1],['parallel',24,6]]){
  const cases=[];
  for(let i=0;i<count;i+=batch)cases.push(...await Promise.all(Array.from({length:batch},()=>once())));
  measurements.push({mode,scenarios:count,batch,elapsedMs:stats(cases.map(c=>c.elapsed)),overheadMs:stats(cases.map(c=>c.overhead)),
    formatAndJsonMsPerPair:stats(cases.map(c=>c.reportMs)),jsonBytes:stats(cases.map(c=>c.bytes)),allPassed:true,ownedResourcesReleased:true});
}
console.log(JSON.stringify({node:process.version,platform:process.platform,observationMs:withinMs,measurements},null,2));
