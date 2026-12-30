import schema from 'cancel-contract/result.schema.json' with {type:'json'};
import { assertCancellation,createCancellationTester,defineContract, assertHttpContract, stalledUpstream, toReport, ContractAssertionError } from 'cancel-contract';
import type { HttpScenarioOptions, HttpContractResult, PassedResult, ContractReport } from 'cancel-contract';

const contract=defineContract({action:'disconnect',withinMs:300,barriers:['work'],operations:[
  {id:'work',policy:'should-cancel',capabilities:['started','cancelled','completed','released','failed'],required:['released']},
]});
const opts:HttpScenarioOptions={phase:'pre-headers',async prepare({scope,probe}){
  const f=await stalledUpstream(scope,probe('work'));
  const target=await scope.listen((_req,res)=>{res.end();});
  // This compile-only sample proves the public shapes, not scenario behavior.
  return {target,waitForStarted:signal=>f.waitForStarted(signal)};
}};
declare const result: PassedResult<HttpContractResult>;
const narrowed:'PASS'=result.status;
const report:ContractReport=toReport(result);
const code:'ERR_CANCEL_CONTRACT'=new ContractAssertionError(result).code;
const output:Promise<PassedResult<HttpContractResult>>=assertHttpContract(contract,opts);
void narrowed;void report;void code;void output;void schema.title;
// @ts-expect-error arbitrary string target is forbidden
const _bad:HttpScenarioOptions={...opts,prepare(){return{target:'http://127.0.0.1',waitForStarted:async()=>{}};}};
void _bad;
const simple=assertCancellation({app:_url=>(_req,res)=>{res.end();},path:'/search'});
void simple;
const check=createCancellationTester({app:_url=>(_req,res)=>{res.end();}});
void check('/search');

const post=createCancellationTester({app:_url=>(_req,res)=>{res.end();},method:'POST',body:'{}',headers:{'Content-Type':'application/json'},phase:'sse'});
void post('/events');
const upload=assertCancellation({app:_url=>(_req,res)=>{res.end();},method:'PUT',phase:'upload',upload:{first:new Uint8Array([1]),rest:new Uint8Array([2])}});
void upload;

import { createMultiCancellationTester } from 'cancel-contract';
const multi=createMultiCancellationTester({dependencies:['one','two'],phase:'sse',action:'client-deadline',
  app:_urls=>(_req,res)=>{res.end();}});
void multi({path:'/events',dependencies:['one']});
// @ts-expect-error not one of the configured dependency identifiers
void multi({path:'/events',dependencies:['three']});
