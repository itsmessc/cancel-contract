import { defineContract } from './core/contract.js';
import { assertHttpContract } from './assert.js';
import type { PassedResult } from './assert.js';
import type { HttpContractResult } from './http/run.js';
import type { HttpHandler } from './http/scope.js';
import { dataFields, validatePath } from './http/config.js';
import { normalizeRequestFields, requestKeys } from './http/request.js';
import type { HttpRequestOptions } from './http/request.js';
import { stalledUpstream, normalizeFixtureResponse } from './fixtures/stalled.js';
import type { HttpPhase, FixtureResponse } from './fixtures/stalled.js';

export interface CancellationOptions extends HttpRequestOptions {
  /** Create a fresh Node or Express handler wired to this fixture URL on each call. */
  app(upstreamUrl: string): HttpHandler | Promise<HttpHandler>;
  /** Local origin-form route to exercise. Defaults to /. */
  path?: string;
  /** Cancellation observation window (default 500ms). */
  withinMs?: number;
  /** Normal completion observation (default max(1000ms, withinMs)). */
  controlWithinMs?: number;
  /** Trigger before headers (default), after a chunk/SSE event, or partial upload. */
  phase?: HttpPhase;
  /** Disconnect immediately after start, or simulate a client deadline. */
  action?: 'disconnect' | 'client-deadline';
  clientDeadlineMs?: number;
  /** Expected successful control response status (default 200). */
  expectedStatus?:number;
  /** Normal control response before headers; default JSON {"ok":true}. */
  upstreamResponse?: FixtureResponse;
}
export interface CancellationVerification {
  readonly connected: PassedResult<HttpContractResult>;
  readonly cancellation: PassedResult<HttpContractResult>;
}
export type CancellationTester = (path: string) => Promise<CancellationVerification>;
const DEFAULT_RESPONSE = Object.freeze({body:'{"ok":true}',contentType:'application/json'});
const COMMON_FIELDS=['app','withinMs','controlWithinMs','phase','action','clientDeadlineMs','upstreamResponse','expectedStatus',...requestKeys] as const;
function bounded(value: unknown, label: string): number {
  if(typeof value!=='number'||!Number.isInteger(value)||value<1||value>60_000)throw new TypeError('Invalid '+label);
  return value;
}
function normalize(input: unknown) {
  const o=dataFields(input,[...COMMON_FIELDS,'path'],'cancellation options');
  if(typeof o.app!=='function')throw new TypeError('App factory required: app: upstreamUrl => createApp(upstreamUrl)');
  const app=o.app as CancellationOptions['app'];
  const path=o.path===undefined?'/':o.path;
  validatePath(path);
  const withinMs=bounded(o.withinMs===undefined?500:o.withinMs,'cancellation window');
  const controlWithinMs=bounded(o.controlWithinMs===undefined?Math.max(1000,withinMs):o.controlWithinMs,'normal completion window');
  const phase=o.phase===undefined?'pre-headers':o.phase;
  if(phase!=='pre-headers'&&phase!=='stream'&&phase!=='sse'&&phase!=='upload')throw new TypeError('Invalid cancellation phase');
  const request=normalizeRequestFields(o);
  if((phase==='upload')!==(request.upload!==undefined))throw new TypeError('Upload phase requires held upload chunks');
  const status=o.expectedStatus;
  if(status!==undefined&&(typeof status!=='number'||!Number.isInteger(status)||status<200||status>299))throw new TypeError('Invalid expected status');
  const action=o.action===undefined?'disconnect':o.action;
  if(action!=='disconnect'&&action!=='client-deadline')throw new TypeError('Invalid cancellation action');
  if(o.clientDeadlineMs!==undefined&&action!=='client-deadline')throw new TypeError('Client deadline requires client-deadline action');
  const deadline=o.clientDeadlineMs===undefined?undefined:bounded(o.clientDeadlineMs,'client deadline');
  if((phase==='stream'||phase==='sse')&&o.upstreamResponse!==undefined)throw new TypeError('Custom response requires pre-headers or upload phase');
  const response=(phase==='pre-headers'||phase==='upload')?normalizeFixtureResponse(o.upstreamResponse===undefined?DEFAULT_RESPONSE:o.upstreamResponse):undefined;
  const spec=(kind:'connected'|'disconnect'|'client-deadline',windowMs:number)=>defineContract({
    action:kind,withinMs:windowMs,barriers:['upstream'],operations:[{
      id:'upstream', policy:kind==='connected'?'should-complete':'should-cancel',
      capabilities:['started','completed','cancelled','failed','released'],required:['released']
    }]
  });
  const cancelContract=spec(action,withinMs);
  if(deadline!==undefined&&deadline>=cancelContract.actionTimeoutMs)throw new TypeError('Client deadline must fit action bound');
  return Object.freeze({app,path,phase,deadline,response,request,status,cancelContract,controlContract:spec('connected',controlWithinMs)} as const);
}
async function verify(o: ReturnType<typeof normalize>,path: string): Promise<CancellationVerification> {
  validatePath(path);
  const {app,phase,deadline,response,request,status,cancelContract,controlContract}=o;
  const run=(connected:boolean)=>assertHttpContract(connected?controlContract:cancelContract,{
    path,phase,...request,...(status===undefined?{}:{expectedStatus:status}),...(!connected&&deadline!==undefined?{clientDeadlineMs:deadline}:{}),
    async prepare({scope,probe}){
      const fixture=await stalledUpstream(scope,probe('upstream'),phase,response);
      const handler=await app(fixture.target.url);
      const target=await scope.listen(handler);
      return {target,waitForStarted:signal=>fixture.waitForStarted(signal),
        ...(phase==='upload'?{waitForUpload:signal=>fixture.waitForUpload(signal)}:{}),
        ...(connected?{complete:()=>{if(!fixture.release())throw new Error('Fixture already settled');}}:{})};
    }
  });
  // The control catches a wrong route or a dependency that cannot complete normally.
  const connected=await run(true);
  const cancellation=await run(false);
  return Object.freeze({connected,cancellation});
}
/** Independently verify normal completion and cancellation of one controlled HTTP dependency. */
export async function assertCancellation(input: CancellationOptions): Promise<CancellationVerification> {
  const o=normalize(input);
  return verify(o,o.path);
}
/** Configure the factory once; each subsequent route assertion creates fresh, isolated scopes. */
export function createCancellationTester(defaults: Omit<CancellationOptions,'path'>): CancellationTester {
  const o=normalize(dataFields(defaults,COMMON_FIELDS,'cancellation tester defaults'));
  return path=>verify(o,path);
}
