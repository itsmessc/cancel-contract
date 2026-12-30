import { defineContract } from './core/contract.js';
import { assertHttpContract } from './assert.js';
import type { HttpHandler } from './http/scope.js';
import { recordScopeFault } from './http/scope.js';
import { dataFields, validatePath } from './http/config.js';
import { normalizeRequestFields, requestKeys } from './http/request.js';
import type { HttpRequestOptions } from './http/request.js';
import { stalledUpstream, normalizeFixtureResponse } from './fixtures/stalled.js';
import type { FixtureResponse, HttpPhase, StalledUpstream } from './fixtures/stalled.js';
import type { CancellationVerification } from './simple.js';

export interface MultiCancellationOptions<K extends string=string> extends HttpRequestOptions {
  /** Every selected dependency must independently start before cancellation. */
  dependencies: readonly K[];
  app(upstreamUrls: Readonly<Record<K,string>>): HttpHandler | Promise<HttpHandler>;
  /** Normal connected responses in pre-headers/upload phases; default {"ok":true}. */
  responses?: Readonly<Partial<Record<K,FixtureResponse>>>;
  withinMs?: number;
  controlWithinMs?: number;
  expectedStatus?: number;
  /** Defaults to pre-headers. Streaming/upload must be observable for the chosen topology. */
  phase?: HttpPhase;
  action?: 'disconnect' | 'client-deadline';
  clientDeadlineMs?: number;
}
export interface MultiCancellationRoute<K extends string=string> {
  readonly path:string;
  /** Explicit, non-empty subset of the configured dependencies for this route. */
  readonly dependencies: readonly K[];
}
export type MultiCancellationTester<K extends string=string> =
  (route:string|MultiCancellationRoute<K>)=>Promise<CancellationVerification>;

const defaultResponse=Object.freeze({body:'{"ok":true}',contentType:'application/json'});
function bound(value: unknown, label='observation time'): number {
  if(typeof value!=='number'||!Number.isInteger(value)||value<1||value>60_000)throw new TypeError('Invalid '+label);
  return value;
}
function dependencyIds(value: unknown, minimum=2): readonly string[] {
  if(!Array.isArray(value)||value.length<minimum||value.length>16)throw new TypeError('Provide '+minimum+' to 16 unique dependency identifiers');
  if(Reflect.ownKeys(value).some(k=>k!=='length'&&(typeof k!=='string'||!/^(0|[1-9][0-9]*)$/.test(k)||Number(k)>=value.length)))throw new TypeError('Invalid dependencies');
  const ids:string[]=[];
  for(let i=0;i<value.length;i++){
    const d=Object.getOwnPropertyDescriptor(value,String(i));
    if(!d||!('value' in d)||typeof d.value!=='string'||!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(d.value)||['httpClient','constructor','prototype'].includes(d.value)||ids.includes(d.value)){
      throw new TypeError('Invalid dependency identifier');
    }
    ids.push(d.value);
  }
  return Object.freeze(ids);
}
function routeSelection(input:unknown,configured:readonly string[]){
  if(typeof input==='string'){
    validatePath(input);
    return Object.freeze({path:input,selected:configured});
  }
  const route=dataFields(input,['path','dependencies'],'multi dependency route');
  validatePath(route.path);
  const selected=dependencyIds(route.dependencies,1);
  if(selected.some(id=>!configured.includes(id)))throw new TypeError('Unknown route dependency');
  return Object.freeze({path:route.path,selected});
}

/** Configure once, test concurrent independent HTTP dependencies using a path or explicit route subset. */
export function createMultiCancellationTester<const K extends string>(input: MultiCancellationOptions<K>): MultiCancellationTester<K> {
  const o=dataFields(input,['dependencies','app','responses','withinMs','controlWithinMs','phase','action','clientDeadlineMs','expectedStatus',...requestKeys],'multi dependency options');
  const ids=dependencyIds(o.dependencies);
  if(typeof o.app!=='function')throw new TypeError('App factory required');
  const app=o.app as MultiCancellationOptions<K>['app'];
  const withinMs=bound(o.withinMs===undefined?500:o.withinMs);
  const controlWithinMs=bound(o.controlWithinMs===undefined?Math.max(1000,withinMs):o.controlWithinMs);
  const request=normalizeRequestFields(o);
  const phase=o.phase===undefined?'pre-headers':o.phase;
  if(phase!=='pre-headers'&&phase!=='stream'&&phase!=='sse'&&phase!=='upload')throw new TypeError('Invalid cancellation phase');
  if((phase==='upload')!==(request.upload!==undefined))throw new TypeError('Upload phase requires held upload chunks');
  const action=o.action===undefined?'disconnect':o.action;
  if(action!=='disconnect'&&action!=='client-deadline')throw new TypeError('Invalid cancellation action');
  if(o.clientDeadlineMs!==undefined&&action!=='client-deadline')throw new TypeError('Client deadline requires client-deadline action');
  const deadline=o.clientDeadlineMs===undefined?undefined:bound(o.clientDeadlineMs,'client deadline');
  const status=o.expectedStatus;
  if(status!==undefined&&(typeof status!=='number'||!Number.isInteger(status)||status<200||status>299))throw new TypeError('Invalid expected status');
  if((phase==='stream'||phase==='sse')&&o.responses!==undefined)throw new TypeError('Custom responses require pre-headers or upload phase');
  const raw=o.responses===undefined?Object.create(null) as Record<string,unknown>:dataFields(o.responses,ids,'dependency responses');
  const responses=new Map(ids.map(id=>[id,phase==='pre-headers'||phase==='upload'?normalizeFixtureResponse(raw[id]===undefined?defaultResponse:raw[id]):undefined]));
  const contract=(kind:'connected'|'disconnect'|'client-deadline',selected:readonly string[])=>defineContract({
    action:kind,withinMs:kind==='connected'?controlWithinMs:withinMs,barriers:selected,
    operations:selected.map(id=>({id,policy:kind==='connected'?'should-complete':'should-cancel',
      capabilities:['started','cancelled','completed','failed','released'],required:['released']})),
  });
  // Validate deadline at factory creation, not after the connected control.
  if(deadline!==undefined&&deadline>=contract(action,ids).actionTimeoutMs)throw new TypeError('Client deadline must fit action bound');
  return async route=>{
    const {path,selected}=routeSelection(route,ids);
    const connectedContract=contract('connected',selected),cancelContract=contract(action,selected);
    const run=(connected:boolean)=>assertHttpContract(connected?connectedContract:cancelContract,{
      path,phase,...request,...(status===undefined?{}:{expectedStatus:status}),
      ...(!connected&&deadline!==undefined?{clientDeadlineMs:deadline}:{}),
      async prepare({scope,probe}){
        const fixtures=new Map<string,StalledUpstream>();
        const urls=Object.create(null) as Record<K,string>;
        await Promise.all(ids.map(async id=>{
          if(selected.includes(id)){
            const fixture=await stalledUpstream(scope,probe(id),phase,responses.get(id));
            fixtures.set(id,fixture);
            urls[id as K]=fixture.target.url;
          }else{
            // Keep all configured dependency URLs test-owned. Never let an app
            // silently fall back to a real external dependency for an excluded ID.
            const guard=await scope.listen((_req,res)=>{
              recordScopeFault(scope);
              res.writeHead(409).end();
            });
            urls[id as K]=guard.url;
          }
        }));
        const watched=selected.map(id=>fixtures.get(id)!);
        // Stable configured order for factory keys, while report ordinals follow
        // the explicit route's selected dependency list.
        const ordered=Object.create(null) as Record<K,string>;
        for(const id of ids)ordered[id as K]=urls[id as K];
        const target=await scope.listen(await app(Object.freeze(ordered)));
        return {target,async waitForStarted(signal){await Promise.all(watched.map(f=>f.waitForStarted(signal)));},
          ...(phase==='upload'?{async waitForUpload(signal:AbortSignal){await Promise.all(watched.map(f=>f.waitForUpload(signal)));}}:{}),
          ...(connected?{complete(){if(watched.map(f=>f.release()).some(ok=>!ok))throw new Error('Dependency already settled');}}:{})};
      }
    });
    const connected=await run(true),cancellation=await run(false);
    return Object.freeze({connected,cancellation}) satisfies CancellationVerification;
  };
}
