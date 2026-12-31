import { setTimeout as delay } from 'node:timers/promises';
import type { Server } from 'node:http';
import { assertContract } from '../assert.js';
import type { PassedResult } from '../assert.js';
import { defineContract } from '../core/contract.js';
import { markCompleted } from '../core/completed.js';
import { InvalidScenarioError, runContract } from '../core/run.js';
import type { Contract } from '../core/types.js';
import { stalledUpstream, normalizeFixtureResponse } from '../fixtures/stalled.js';
import type { FixtureResponse, StalledUpstream, HttpPhase } from '../fixtures/stalled.js';
import { dataFields, validatePath } from '../http/config.js';
import { HttpExchange } from '../http/exchange.js';
import { normalizeRequestFields, requestKeys } from '../http/request.js';
import type { HttpRequestOptions } from '../http/request.js';
import { HttpScope } from '../http/scope.js';
import type { HttpContractResult } from '../http/run.js';
import { abortable } from '../http/wait.js';
import { OwnedUrlServer } from './owned-server.js';
import type { OwnedUrlTarget } from './owned-server.js';

export type UrlRoute = string | ((baseUrl: string) => string | URL | Promise<string | URL>);
export interface UrlStartContext {
  readonly signal: AbortSignal;
  /** Wire the real application dependency to this isolated HTTP fixture. */
  readonly upstreamUrl: string;
  /** Start exactly one fresh, unbound, framework-created HTTP server on loopback. */
  listen(server: Server): Promise<OwnedUrlTarget>;
  /** Register owned framework-resource cleanup before allocating those resources. */
  onCleanup(cleanup: (signal: AbortSignal) => void | Promise<void>): void;
}

export interface UrlCancellationOptions extends HttpRequestOptions {
  /** Construct the disposable app each time; return the issued listener target. */
  start(context: UrlStartContext): OwnedUrlTarget | Promise<OwnedUrlTarget>;
  /** Cancellation observation window (default 500ms). */
  withinMs?: number;
  /** Normal control observation window (default max(1000ms, withinMs)). */
  controlWithinMs?: number;
  /** Setup bound includes framework preparation (default 10s). */
  setupTimeoutMs?: number;
  /** Cleanup bound includes framework hooks (default 3s). */
  cleanupTimeoutMs?: number;
  /** Wait for actual dependency evidence after dispatch (default max 1s). */
  barrierTimeoutMs?: number;
  phase?: HttpPhase;
  action?: 'disconnect' | 'client-deadline';
  clientDeadlineMs?: number;
  expectedStatus?: number;
  upstreamResponse?: FixtureResponse;
}

export interface UrlCancellationVerification {
  readonly connected: PassedResult<HttpContractResult>;
  readonly cancellation: PassedResult<HttpContractResult>;
}
export type UrlCancellationTester = (route: UrlRoute) => Promise<UrlCancellationVerification>;

const UPSTREAM_ID = 'upstream';
const CLIENT_ID = 'httpClient';
const DEFAULT_RESPONSE = Object.freeze({body:'{"ok":true}',contentType:'application/json'});
const MAX_CLEANUP_HOOKS=16;
const FIELDS = [
  'start','withinMs','controlWithinMs','setupTimeoutMs','cleanupTimeoutMs','barrierTimeoutMs',
  'phase','action','clientDeadlineMs','expectedStatus','upstreamResponse',...requestKeys,
] as const;

function bounded(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 60_000) {
    throw new TypeError('Invalid ' + label);
  }
  return value;
}
function normalize(input: UrlCancellationOptions) {
  const o=dataFields(input,FIELDS,'owned URL options');
  if(typeof o.start!=='function')throw new TypeError('Owned URL start callback required');
  const start=o.start as UrlCancellationOptions['start'];
  const withinMs=bounded(o.withinMs===undefined?500:o.withinMs,'cancellation window');
  const controlWithinMs=bounded(o.controlWithinMs===undefined?Math.max(1000,withinMs):o.controlWithinMs,'control window');
  const setupTimeoutMs=bounded(o.setupTimeoutMs===undefined?10_000:o.setupTimeoutMs,'setup bound');
  const cleanupTimeoutMs=bounded(o.cleanupTimeoutMs===undefined?3000:o.cleanupTimeoutMs,'cleanup bound');
  const barrierTimeoutMs=bounded(o.barrierTimeoutMs===undefined?Math.min(1000,Math.max(1,Math.floor(setupTimeoutMs/2))):o.barrierTimeoutMs,'dependency start bound');
  if(barrierTimeoutMs>=setupTimeoutMs)throw new TypeError('Dependency start bound must fit setup bound');
  const phase=o.phase===undefined?'pre-headers':o.phase;
  if(phase!=='pre-headers'&&phase!=='stream'&&phase!=='sse'&&phase!=='upload')throw new TypeError('Invalid URL test phase');
  const request=normalizeRequestFields(o);
  if((phase==='upload')!==(request.upload!==undefined))throw new TypeError('Upload phase requires held upload chunks');
  const action=o.action===undefined?'disconnect':o.action;
  if(action!=='disconnect'&&action!=='client-deadline')throw new TypeError('Invalid URL test action');
  if(o.clientDeadlineMs!==undefined&&action!=='client-deadline')throw new TypeError('Client deadline requires client-deadline action');
  const deadline=bounded(o.clientDeadlineMs===undefined?25:o.clientDeadlineMs,'client deadline');
  const expectedStatus=o.expectedStatus===undefined?200:o.expectedStatus;
  if(typeof expectedStatus!=='number'||!Number.isInteger(expectedStatus)||expectedStatus<200||expectedStatus>299)throw new TypeError('Expected status must be 2xx');
  if((phase==='stream'||phase==='sse')&&o.upstreamResponse!==undefined)throw new TypeError('Custom response requires pre-headers or upload phase');
  const response=(phase==='pre-headers'||phase==='upload')?normalizeFixtureResponse(o.upstreamResponse===undefined?DEFAULT_RESPONSE:o.upstreamResponse):undefined;
  const spec=(kind:'connected'|'disconnect'|'client-deadline',windowMs:number)=>defineContract({
    action:kind,withinMs:windowMs,setupTimeoutMs,cleanupTimeoutMs,
    barriers:[UPSTREAM_ID,CLIENT_ID],
    operations:[UPSTREAM_ID,CLIENT_ID].map(id=>({
      id,policy:kind==='connected'?'should-complete':'should-cancel',
      capabilities:['started','cancelled','completed','failed','released'],required:['released'],
    })),
  });
  const cancelContract=spec(action,withinMs);
  if(action==='client-deadline'&&deadline>=cancelContract.actionTimeoutMs)throw new TypeError('Client deadline must fit action bound');
  return Object.freeze({start,barrierTimeoutMs,phase,deadline,response,request,expectedStatus,cancelContract,controlContract:spec('connected',controlWithinMs)} as const);
}

function originPath(value: unknown, baseUrl: string): string {
  // Do not use host aliases, relative resolution, redirect following, or URL
  // normalization as authority. The exact issued origin must be present.
  const raw=value instanceof URL?value.href:value;
  if(typeof raw!=='string')throw new TypeError('Route selector must return a URL or path');
  const path=raw.startsWith('/')?raw:raw.startsWith(baseUrl+'/')?raw.slice(baseUrl.length):null;
  validatePath(path);
  return path;
}

async function run(
  config: ReturnType<typeof normalize>,
  contract: Contract,
  route: UrlRoute,
  selected: (path:string)=>void,
): Promise<PassedResult<HttpContractResult>> {
  const scope=new HttpScope();
  const owner=new OwnedUrlServer();
  const hooks: ((signal: AbortSignal)=>void|Promise<void>)[]=[];
  let client: HttpExchange|undefined;
  let fixture: StalledUpstream|undefined;
  let exchangeCount=0;
  let statusCode: number|null=null;
  let chunksSeen=0;
  let accepting=true;
  const checkPhase=()=>{
    if(!client||client.outcome||
      ((config.phase==='pre-headers'||config.phase==='upload')&&client.statusCode!==null)||
      (config.phase==='upload'&&!client.uploadPending)||
      (config.phase==='stream'&&client.chunkCount===0)||
      (config.phase==='sse'&&!client.hasSseEvent))throw new InvalidScenarioError('URL trigger phase not established');
    if((config.phase==='stream'||config.phase==='sse')&&client.statusCode!==config.expectedStatus)throw new Error('Unexpected streaming response');
  };
  const result=await runContract(contract,{
    async setup(ctx){
      fixture=await stalledUpstream(scope,ctx.probe(UPSTREAM_ID),config.phase,config.response);
      const target=await config.start(Object.freeze({
        upstreamUrl:fixture.target.url,signal:ctx.signal,
        listen:(server:Server)=>owner.listen(server,ctx.signal),
        onCleanup:(hook:(signal:AbortSignal)=>void|Promise<void>)=>{
          if(!accepting||ctx.signal.aborted||typeof hook!=='function'||hooks.length>=MAX_CLEANUP_HOOKS){
            owner.fault();throw new TypeError('Invalid owned resource cleanup registration');
          }
          hooks.push(hook);
        },
      }));
      accepting=false;
      if(ctx.signal.aborted)throw new Error('Setup aborted');
      const port=owner.port(target);
      const path=originPath(typeof route==='function'?await route(target.baseUrl):route,target.baseUrl);
      if(ctx.signal.aborted)throw new Error('Setup aborted');
      // A fixture started by app startup is not evidence for a route.
      if(fixture.active()!==0)throw new InvalidScenarioError('Upstream started before client dispatch');
      selected(path);
      client=new HttpExchange(port,path,{...config.request,probe:ctx.probe(CLIENT_ID),expectedStatus:config.expectedStatus},
        ()=>{exchangeCount=0;},()=>owner.fault());
      exchangeCount=client.isReleased?0:1;
      const wait=new AbortController();
      const signal=AbortSignal.any([ctx.signal,wait.signal]);
      let timedOut=false;
      const cancel=scope.after(config.barrierTimeoutMs,()=>{timedOut=true;wait.abort();});
      try{
        const readiness=(async()=>{
          if(!await abortable(client!.connected,signal))throw new Error('Client connection failed');
          await fixture!.waitForStarted(signal);
          if(config.phase==='upload')await fixture!.waitForUpload(signal);
          if(config.phase==='sse'&&!await abortable(client!.firstEvent,signal))throw new InvalidScenarioError('SSE ended before complete event');
          if(config.phase==='stream'&&!await abortable(client!.firstChunk,signal))throw new InvalidScenarioError('Stream ended before chunk');
        })();
        const early=client.terminal.then(outcome=>{
          if(outcome==='failed')throw new Error('Unexpected HTTP failure before trigger');
          throw new InvalidScenarioError('Client ended before trigger');
        });
        await abortable(Promise.race([readiness,early]),signal);
        checkPhase();
      }catch(error){
        if(timedOut)throw new InvalidScenarioError('Dependency start barrier timeout');
        throw error;
      }finally{cancel();wait.abort();}
    },
    async action(ctx){
      if(!client||!fixture)throw new Error('Owned URL setup incomplete');
      if(contract.action==='client-deadline')await delay(config.deadline,undefined,{signal:ctx.signal});
      if(config.phase==='upload')await fixture.waitForUpload(ctx.signal);
      checkPhase();
      if(!ctx.markAction(contract.action))throw new Error('Action marker rejected');
      if(contract.action==='connected'){
        if(config.phase==='upload'&&!client.finishUpload())throw new InvalidScenarioError('Upload did not remain pending');
        if(!fixture.release())throw new InvalidScenarioError('Controlled dependency already settled');
      }else if(!client.abort())throw new InvalidScenarioError('Client disconnect did not occur');
    },
    async cleanup(ctx){
      accepting=false;
      statusCode=client?.statusCode??null;
      chunksSeen=client?.chunkCount??0;
      client?.destroy();
      const settled=await Promise.allSettled([scope.close(),owner.close(),client?.closed??Promise.resolve()]);
      const callbacks=await Promise.allSettled(hooks.reverse().map(hook=>Promise.resolve().then(()=>hook(ctx.signal))));
      if([...settled,...callbacks].some(s=>s.status==='rejected'))throw new Error('Owned URL cleanup failed');
    },
  });
  const resources=scope.resources();
  return assertContract(markCompleted(Object.freeze({...result,transport:Object.freeze({
    phase:config.phase,clientOperation:2,statusCode,chunksSeen,
    cleanupResources:Object.freeze({
      servers:resources.servers+owner.serverCount,
      serverSockets:resources.serverSockets+owner.socketCount,
      exchanges:resources.exchanges+exchangeCount,
      timers:resources.timers,
    }),
  })})));
}

/**
 * A URL-driven, fresh disposable server test; directly exercises the actual
 * framework listener rather than a proxy. An arbitrary deployed URL is not
 * accepted. Absolute URL selection is bound to the issued test origin.
 */
export function createUrlCancellationTester(input: UrlCancellationOptions): UrlCancellationTester {
  const config=normalize(input);
  return async route=>{
    if(typeof route!=='function')validatePath(route);
    let path: string|undefined;
    const connected=await run(config,config.controlContract,route,p=>{path=p;});
    if(path===undefined)throw new Error('URL route not established');
    const cancellation=await run(config,config.cancelContract,path,()=>{});
    return Object.freeze({connected,cancellation});
  };
}
