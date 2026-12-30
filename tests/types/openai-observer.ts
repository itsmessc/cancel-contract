import { watchOpenAIBackgroundResponse } from 'cancel-contract';
import type { Probe, OperationObserver } from 'cancel-contract';
declare const probe: Probe;
const observer:OperationObserver=watchOpenAIBackgroundResponse(probe,{
  responseId:'resp_example',
  retrieve: (id,_signal) => ({id,background:true,status:'in_progress'})
});
void observer;
// @ts-expect-error retrieval callback required
watchOpenAIBackgroundResponse(probe,{responseId:'resp_example'});
import { createOpenAIBackgroundCancellationTester } from 'cancel-contract';
const check=createOpenAIBackgroundCancellationTester({
  app:({reportResponseId})=>(_req,res)=>{reportResponseId('resp_example');res.end();},
  retrieve:(id,_signal)=>({id,background:true,status:'in_progress'})
});
void check('/generate');
