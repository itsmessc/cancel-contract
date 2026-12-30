import { defineContract, runProtocolContract, assertProtocolContract, stalledUpstream } from 'cancel-contract';
import type { ContractResult, ProtocolScenarioOptions, ProtocolTarget, PassedResult } from 'cancel-contract';
const contract = defineContract({action:'disconnect',withinMs:100,barriers:['work'],operations:[{
  id:'work',policy:'should-cancel',capabilities:['started','cancelled','completed','released','failed'],required:['released'],
}]});
const options: ProtocolScenarioOptions = {
  protocol:'http2',
  phase:'stream',
  async prepare(ctx){
    const fixture=await stalledUpstream(ctx.http,ctx.probe('work'),'stream');
    const target: ProtocolTarget=await ctx.listenHttp2(stream=>{stream.end();});
    return {target,waitForStarted:signal=>fixture.waitForStarted(signal)};
  },
};
const run: Promise<ContractResult> = runProtocolContract(contract,options);
const asserted: Promise<PassedResult> = assertProtocolContract(contract,options);
void run;void asserted;
// @ts-expect-error a plain string/URL cannot be a scoped target
const forged: ProtocolTarget = {url:'http://127.0.0.1:8080'};
void forged;
// @ts-expect-error only declared supported protocols accepted
void runProtocolContract(contract,{...options,protocol:'ftp'});
const sse: ProtocolScenarioOptions={...options,phase:'sse'};
const upload: ProtocolScenarioOptions={
  protocol:'https',phase:'upload',method:'POST',upload:{first:new Uint8Array([1]),rest:'two'},
  async prepare(ctx){
    const fixture=await stalledUpstream(ctx.http,ctx.probe('work'),'upload');
    const target=await ctx.listenHttps((_req,res)=>{res.end();},{key:'test',cert:'test',ca:'test'});
    return {target,waitForStarted:signal=>fixture.waitForStarted(signal),waitForUpload:signal=>fixture.waitForUpload(signal)};
  },
};
void sse;void upload;
