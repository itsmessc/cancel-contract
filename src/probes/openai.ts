import type { Probe } from '../core/types.js';
import { dataFields } from '../http/config.js';
import { watchOperation } from './poll.js';
import type { OperationObserver, ObservedOperationState } from './poll.js';

/** Adapter for the documented OpenAI Responses API background status object. No SDK dependency. */
export interface OpenAIBackgroundObserverOptions {
  readonly responseId: string;
  /** Retrieve the exact existing background response. This callback must honor the read signal. */
  retrieve(responseId: string, signal: AbortSignal): unknown | Promise<unknown>;
  readonly intervalMs?: number;
  readonly readTimeoutMs?: number;
  readonly maxLifetimeMs?: number;
}

function responseField(response: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(response,key);
  if(!descriptor||!('value' in descriptor))throw new Error('Background response evidence unavailable');
  return descriptor.value;
}
function stateOf(response: unknown, expectedId: string): ObservedOperationState {
  if(!response||typeof response!=='object'||Array.isArray(response))throw new Error('Background response evidence unavailable');
  if(responseField(response,'id')!==expectedId||responseField(response,'background')!==true)throw new Error('Wrong background operation');
  switch(responseField(response,'status')){
    case 'queued': return 'pending';
    case 'in_progress': return 'running';
    case 'cancelled': return 'cancelled';
    case 'completed': return 'completed';
    case 'failed':
    case 'incomplete': return 'failed';
    default: throw new Error('Background response status unavailable');
  }
}

/**
 * Observe provider-confirmed terminal status for an exact OpenAI background
 * response. This never submits/cancels a response or claims release/billing.
 * All network activity is solely the caller's supplied retrieval callback.
 */
export function watchOpenAIBackgroundResponse(probe: Probe, options: OpenAIBackgroundObserverOptions): OperationObserver {
  const o=dataFields(options,['responseId','retrieve','intervalMs','readTimeoutMs','maxLifetimeMs'],'OpenAI background observer options');
  if(typeof o.responseId!=='string'||!/^resp_[A-Za-z0-9_-]{1,256}$/.test(o.responseId))throw new TypeError('A valid background response identifier is required');
  if(typeof o.retrieve!=='function')throw new TypeError('Background response retrieval callback required');
  const responseId=o.responseId;
  const retrieve=o.retrieve as OpenAIBackgroundObserverOptions['retrieve'];
  return watchOperation(probe,{
    intervalMs:o.intervalMs===undefined?1000:o.intervalMs as number,
    readTimeoutMs:o.readTimeoutMs===undefined?5000:o.readTimeoutMs as number,
    ...(o.maxLifetimeMs===undefined?{}:{maxLifetimeMs:o.maxLifetimeMs as number}),
    async read(signal){
      return {state:stateOf(await retrieve(responseId,signal),responseId),released:null};
    }
  });
}
