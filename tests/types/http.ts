import { defineContract, HttpScope, runHttpContract, stalledUpstream } from 'cancel-contract';
import type { HttpContractResult, HttpScenarioOptions, LoopbackTarget } from 'cancel-contract';
const c=defineContract({action:'disconnect',withinMs:100,barriers:['work'],operations:[
  {id:'work',policy:'should-cancel',capabilities:['started','cancelled','completed','failed','released'],required:['released']},
]});
const options: HttpScenarioOptions = {
  phase:'pre-headers',
  async prepare({scope,probe}){
    const fixture=await stalledUpstream(scope,probe('work'));
    const target: LoopbackTarget=fixture.target;
    return {target,waitForStarted:signal=>fixture.waitForStarted(signal)};
  },
};
const result: Promise<HttpContractResult>=runHttpContract(c,options);
void result;
const scope=new HttpScope();
// @ts-expect-error arbitrary URL is not a scoped target
scope.request('http://127.0.0.1:8080');
// @ts-expect-error structural target cannot be forged
const forged: LoopbackTarget={url:'http://127.0.0.1:8080'};
void forged;
// @ts-expect-error unsupported phase
void runHttpContract(c,{...options,phase:'websocket'});

const uploadOptions:HttpScenarioOptions={
  phase:'upload',method:'POST',headers:{'content-type':'application/octet-stream'},upload:{first:new Uint8Array([1]),rest:new Uint8Array([2])},
  async prepare({scope,probe}){
    const f=await stalledUpstream(scope,probe('work'),'upload');
    return {target:f.target,waitForStarted:s=>f.waitForStarted(s),waitForUpload:s=>f.waitForUpload(s)};
  }
};
void runHttpContract(c,uploadOptions);
// @ts-expect-error CONNECT not supported
void runHttpContract(c,{...options,method:'CONNECT'});
// @ts-expect-error request body accepts text or bytes, not arbitrary object
void runHttpContract(c,{...options,method:'POST',body:{unsafe:true}});
