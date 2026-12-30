import { defineContract } from './core/contract.js';
import type { Signal } from './core/types.js';
import { assertHttpContract } from './assert.js';
import type { HttpHandler } from './http/scope.js';
import { dataFields, validatePath } from './http/config.js';
import { normalizeRequestFields } from './http/request.js';
import type { HttpRequestOptions } from './http/request.js';
import { abortable, deferred } from './http/wait.js';
import { watchOpenAIBackgroundResponse } from './probes/openai.js';
import type { OpenAIBackgroundObserverOptions } from './probes/openai.js';
import type { OperationObserver } from './probes/poll.js';
import type { CancellationTester, CancellationVerification } from './simple.js';

export interface OpenAIBackgroundAppContext {
  /** Report the exact background response ID created for this actual client request. */
  reportResponseId(id:string):void;
  /** Register cleanup for resources this scenario owns. */
  onCleanup(cleanup:(signal:AbortSignal)=>void|Promise<void>):void;
}
export interface OpenAIBackgroundCancellationOptions extends Omit<HttpRequestOptions,'upload'> {
  app(context:OpenAIBackgroundAppContext): HttpHandler|Promise<HttpHandler>;
  retrieve:OpenAIBackgroundObserverOptions['retrieve'];
  path?:string;
  phase?:'pre-headers'|'stream'|'sse';
  action?:'disconnect'|'client-deadline';
  clientDeadlineMs?:number;
  expectedStatus?:number;
  withinMs?:number;
  controlWithinMs?:number;
  setupTimeoutMs?:number;
  barrierTimeoutMs?:number;
  cleanupTimeoutMs?:number;
  intervalMs?:number;
  readTimeoutMs?:number;
}
const FIELDS=['app','retrieve','phase','action','clientDeadlineMs','expectedStatus','withinMs','controlWithinMs','setupTimeoutMs','barrierTimeoutMs','cleanupTimeoutMs','intervalMs','readTimeoutMs','method','headers','body'] as const;
const CAPABILITIES:readonly Signal[]=['started','cancelled','completed','failed','released'];
function bounded(value:unknown,max:number):number {
  if(typeof value!=='number'||!Number.isInteger(value)||value<1||value>max)throw new TypeError('Invalid background cancellation timing');
  return value;
}
function normalize(input:unknown) {
  const o=dataFields(input,[...FIELDS,'path'],'background cancellation options');
  if(typeof o.app!=='function'||typeof o.retrieve!=='function')throw new TypeError('Actual app factory and independent background retrieval required');
  const app=o.app as OpenAIBackgroundCancellationOptions['app'];
  const retrieve=o.retrieve as OpenAIBackgroundCancellationOptions['retrieve'];
  const path=o.path===undefined?'/':o.path;validatePath(path);
  const phase=o.phase===undefined?'pre-headers':o.phase;
  if(phase!=='pre-headers'&&phase!=='stream'&&phase!=='sse')throw new TypeError('Invalid background cancellation phase');
  const action=o.action===undefined?'disconnect':o.action;
  if(action!=='disconnect'&&action!=='client-deadline')throw new TypeError('Invalid background cancellation action');
  if(o.clientDeadlineMs!==undefined&&action!=='client-deadline')throw new TypeError('Unexpected client deadline');
  const deadline=o.clientDeadlineMs===undefined?undefined:bounded(o.clientDeadlineMs,1499);
  const status=o.expectedStatus===undefined?200:o.expectedStatus;
  if(typeof status!=='number'||!Number.isInteger(status)||status<200||status>299)throw new TypeError('Expected status must be 2xx');
  const withinMs=bounded(o.withinMs===undefined?5000:o.withinMs,60000);
  const controlWithinMs=bounded(o.controlWithinMs===undefined?Math.max(15000,withinMs):o.controlWithinMs,60000);
  const setupTimeoutMs=bounded(o.setupTimeoutMs===undefined?15000:o.setupTimeoutMs,60000);
  const barrierTimeoutMs=bounded(o.barrierTimeoutMs===undefined?Math.min(10000,Math.floor(setupTimeoutMs/2)):o.barrierTimeoutMs,60000);
  if(barrierTimeoutMs>=setupTimeoutMs)throw new TypeError('Barrier timeout must fit setup bound');
  const cleanupTimeoutMs=bounded(o.cleanupTimeoutMs===undefined?3000:o.cleanupTimeoutMs,60000);
  const intervalMs=bounded(o.intervalMs===undefined?1000:o.intervalMs,1000);
  const readTimeoutMs=bounded(o.readTimeoutMs===undefined?5000:o.readTimeoutMs,60000);
  const request=normalizeRequestFields(o);
  const spec=(kind:'connected'|'disconnect'|'client-deadline',windowMs:number)=>defineContract({
    action:kind,withinMs:windowMs,setupTimeoutMs,cleanupTimeoutMs,barriers:['response'],
    operations:[{id:'response',policy:kind==='connected'?'should-complete':'should-cancel',capabilities:CAPABILITIES}]
  });
  return Object.freeze({app,retrieve,path,phase,request,deadline,status,intervalMs,readTimeoutMs,barrierTimeoutMs,
    controlContract:spec('connected',controlWithinMs),cancelContract:spec(action,withinMs)} as const);
}
async function verify(o:ReturnType<typeof normalize>,path:string,usedIds:Set<string>):Promise<CancellationVerification> {
  validatePath(path);
  if(usedIds.size>4094)throw new TypeError('Use a new background tester after 4096 distinct response IDs');
  const run=async(connected:boolean)=>{
    let monitor:OperationObserver|undefined;
    let dispatched=false,accepting=true,reported=false;
    const observed=deferred<string|null>();
    const hooks:((signal:AbortSignal)=>void|Promise<void>)[]=[];
    return assertHttpContract(connected?o.controlContract:o.cancelContract,{
      path,phase:o.phase,...o.request,expectedStatus:o.status,barrierTimeoutMs:o.barrierTimeoutMs,
      ...(!connected&&o.deadline!==undefined?{clientDeadlineMs:o.deadline}:{}),
      async prepare({scope,probe}){
        const p=probe('response');
        const invalid=()=>{
          for(const signal of CAPABILITIES)p.unavailable(signal);
          observed.resolve(null);
          throw new Error('Background response identity unavailable or duplicated');
        };
        const handler=await o.app(Object.freeze({
          reportResponseId(id:string){
            if(!accepting)return; // Evidence after observation/cleanup cannot affect the sealed result.
            if(!dispatched||reported||typeof id!=='string'||!/^resp_[A-Za-z0-9_-]{1,256}$/.test(id)||usedIds.has(id)||usedIds.size>=4096)return invalid();
            reported=true;usedIds.add(id);observed.resolve(id);
          },
          onCleanup(hook:(signal:AbortSignal)=>void|Promise<void>){
            if(!accepting||typeof hook!=='function'||hooks.length>=16)return invalid();
            hooks.push(hook);
          },
        }));
        if(typeof handler!=='function')throw new TypeError('App handler required');
        const target=await scope.listen((req,res)=>{dispatched=true;return handler(req,res);});
        return {target,
          async waitForStarted(signal){
            const id=await abortable(observed.promise,signal);
            if(id===null)throw new Error('Background response not observed');
            monitor=watchOpenAIBackgroundResponse(p,{responseId:id,retrieve:o.retrieve,intervalMs:o.intervalMs,readTimeoutMs:o.readTimeoutMs});
            await monitor.waitForStarted(signal);
          },
          ...(connected?{complete(){/* Real provider/app completes normally without harness intervention. */}}:{})};
      },
      async cleanup(signal){
        accepting=false;observed.resolve(null);
        const settled=await Promise.allSettled([monitor?.close()??Promise.resolve(),...hooks.reverse().map(hook=>Promise.resolve().then(()=>hook(signal)))]);
        if(settled.some(r=>r.status==='rejected'))throw new Error('Background cancellation cleanup failed');
      }
    });
  };
  const connected=await run(true),cancellation=await run(false);
  return Object.freeze({connected,cancellation});
}

/** Existing app and independent retrieval, configured once; each route runs fresh control + cancellation. */
export function createOpenAIBackgroundCancellationTester(defaults:Omit<OpenAIBackgroundCancellationOptions,'path'>):CancellationTester {
  const o=normalize(dataFields(defaults,FIELDS,'background cancellation tester defaults'));
  const usedIds=new Set<string>();
  return path=>verify(o,path,usedIds);
}
export async function assertOpenAIBackgroundCancellation(input:OpenAIBackgroundCancellationOptions):Promise<CancellationVerification> {
  const o=normalize(input);
  return verify(o,o.path,new Set());
}
