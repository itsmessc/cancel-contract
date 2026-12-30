import { defineContract } from './core/contract.js';
import { assertHttpContract } from './assert.js';
import type { HttpHandler } from './http/scope.js';
import { dataFields, validatePath } from './http/config.js';
import { normalizeRequestFields } from './http/request.js';
import type { HttpRequestOptions } from './http/request.js';
import { stalledUpstream, normalizeFixtureResponse } from './fixtures/stalled.js';
import type { FixtureResponse } from './fixtures/stalled.js';
import type { CancellationVerification, CancellationTester } from './simple.js';

export interface MultiCancellationOptions<K extends string=string> extends Omit<HttpRequestOptions,'upload'> {
  /** Every declared dependency must start before cancellation is triggered. */
  dependencies: readonly K[];
  app(upstreamUrls: Readonly<Record<K,string>>): HttpHandler | Promise<HttpHandler>;
  /** Normal connected responses for individual fixtures; default {"ok":true}. */
  responses?: Readonly<Partial<Record<K,FixtureResponse>>>;
  withinMs?: number;
  controlWithinMs?: number;
  expectedStatus?: number;
}
const defaultResponse=Object.freeze({body:'{"ok":true}',contentType:'application/json'});
function bound(value: unknown): number {
  if(typeof value!=='number'||!Number.isInteger(value)||value<1||value>60_000)throw new TypeError('Invalid observation time');
  return value;
}
function dependencyIds(value: unknown): readonly string[] {
  if(!Array.isArray(value)||value.length<2||value.length>16)throw new TypeError('Provide 2 to 16 unique dependency identifiers');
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

/** Configure once, test concurrent independent HTTP dependencies using just a route. */
export function createMultiCancellationTester<const K extends string>(input: MultiCancellationOptions<K>): CancellationTester {
  const o=dataFields(input,['dependencies','app','responses','withinMs','controlWithinMs','method','headers','body','expectedStatus'],'multi dependency options');
  const ids=dependencyIds(o.dependencies);
  if(typeof o.app!=='function')throw new TypeError('App factory required');
  const app=o.app as MultiCancellationOptions<K>['app'];
  const withinMs=bound(o.withinMs===undefined?500:o.withinMs);
  const controlWithinMs=bound(o.controlWithinMs===undefined?Math.max(1000,withinMs):o.controlWithinMs);
  const request=normalizeRequestFields(o);
  const status=o.expectedStatus;
  if(status!==undefined&&(typeof status!=='number'||!Number.isInteger(status)||status<200||status>299))throw new TypeError('Invalid expected status');
  const raw=o.responses===undefined?Object.create(null) as Record<string,unknown>:dataFields(o.responses,ids,'dependency responses');
  const responses=new Map(ids.map(id=>[id,normalizeFixtureResponse(raw[id]===undefined?defaultResponse:raw[id])]));
  const contract=(action:'connected'|'disconnect')=>defineContract({
    action,withinMs:action==='connected'?controlWithinMs:withinMs,barriers:ids,
    operations:ids.map(id=>({id,policy:action==='connected'?'should-complete':'should-cancel',
      capabilities:['started','cancelled','completed','failed','released'],required:['released']})),
  });
  const connectedContract=contract('connected'),cancelContract=contract('disconnect');
  return async path=>{
    validatePath(path);
    const run=(connected:boolean)=>assertHttpContract(connected?connectedContract:cancelContract,{
      path,phase:'pre-headers',...request,...(status===undefined?{}:{expectedStatus:status}),
      async prepare({scope,probe}){
        const fixtures=await Promise.all(ids.map(id=>stalledUpstream(scope,probe(id),'pre-headers',responses.get(id)!)));
        const urls=Object.create(null) as Record<K,string>;
        ids.forEach((id,index)=>{urls[id as K]=fixtures[index]!.target.url;});
        const target=await scope.listen(await app(Object.freeze(urls)));
        return {target,async waitForStarted(signal){await Promise.all(fixtures.map(f=>f.waitForStarted(signal)));},
          ...(connected?{complete(){if(!fixtures.every(f=>f.release()))throw new Error('Dependency already settled');}}:{})};
      }
    });
    const connected=await run(true),cancellation=await run(false);
    return Object.freeze({connected,cancellation}) satisfies CancellationVerification;
  };
}
