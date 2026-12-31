import { setTimeout as delay } from 'node:timers/promises';
import { performance } from 'node:perf_hooks';
import { SIGNALS } from '../core/types.js';
import type { Probe, Signal } from '../core/types.js';
import { dataFields } from '../http/config.js';
import { abortable, deferred } from '../http/wait.js';

export type ObservedOperationState = 'pending' | 'running' | 'cancelled' | 'completed' | 'failed';
export interface OperationSnapshot {
  /** Authoritative state of this exact operation, not the local request promise. */
  readonly state: ObservedOperationState;
  /** Independently verified release, or null if this source cannot observe it. */
  readonly released: boolean | null;
}
export interface OperationObserverOptions {
  /** Read one operation's independent status; must honor the read signal. */
  read(signal: AbortSignal): OperationSnapshot | Promise<OperationSnapshot>;
  intervalMs?: number;
  readTimeoutMs?: number;
  maxLifetimeMs?: number;
}
export interface OperationObserver {
  waitForStarted(signal: AbortSignal): Promise<void>;
  /** Stops only this observation loop; does not cancel or release the observed work. */
  close(): Promise<void>;
}
const states = ['pending','running','cancelled','completed','failed'] as const;
function positive(value: unknown, limit: number, label: string): number {
  if(typeof value!=='number'||!Number.isInteger(value)||value<1||value>limit)throw new TypeError('Invalid '+label);
  return value;
}
function snapshot(input: unknown): OperationSnapshot {
  const data=dataFields(input,['state','released'],'operation snapshot');
  if(typeof data.state!=='string'||!states.includes(data.state as ObservedOperationState)||(typeof data.released!=='boolean'&&data.released!==null)){
    throw new TypeError('Invalid operation snapshot');
  }
  const state=data.state as ObservedOperationState;
  if(data.released&&(state==='pending'||state==='running'))throw new TypeError('Release without terminal state');
  return Object.freeze({state,released:data.released});
}

/**
 * Poll authoritative, monotonic status from an independently observable operation.
 * Not a provider-specific integration. The caller must declare all five capabilities
 * and supply a source that cannot confuse a transport close with actual cancellation.
 */
export function watchOperation(probe: Probe, input: OperationObserverOptions): OperationObserver {
  if(!probe||typeof probe.emit!=='function'||typeof probe.unavailable!=='function')throw new TypeError('An operation probe is required');
  const o=dataFields(input,['read','intervalMs','readTimeoutMs','maxLifetimeMs'],'operation observer options');
  if(typeof o.read!=='function')throw new TypeError('Operation status reader required');
  const read=o.read as OperationObserverOptions['read'];
  const intervalMs=positive(o.intervalMs===undefined?25:o.intervalMs,1000,'poll interval');
  const readTimeoutMs=positive(o.readTimeoutMs===undefined?500:o.readTimeoutMs,60_000,'read timeout');
  const maxLifetimeMs=positive(o.maxLifetimeMs===undefined?180_000:o.maxLifetimeMs,240_000,'observation lifetime');
  const life=new AbortController();
  const started=deferred<boolean>();
  const startTime=performance.now();
  let previous: OperationSnapshot | undefined;
  let seenStart=false;
  let releaseUnavailable=false;
  const fail=()=>{
    if(life.signal.aborted)return;
    // Unavailable required *and forbidden* signals must fail closed.
    for(const signal of SIGNALS){
      try{probe.unavailable(signal);}catch{/* Observer failure is not a positive signal. */}
    }
    started.resolve(false);
  };
  const emit=(signal:Signal)=>{
    if(!probe.emit(signal))throw new Error('Operation observation unavailable');
  };
  async function readBounded():Promise<OperationSnapshot>{
    const control=new AbortController();
    const remaining=Math.floor(maxLifetimeMs-(performance.now()-startTime));
    if(remaining<=0)throw new Error('Observation lifetime exceeded');
    const readStart=performance.now();
    const budget=Math.min(readTimeoutMs,remaining);
    const timer=setTimeout(()=>control.abort(),budget);
    const signal=AbortSignal.any([life.signal,control.signal]);
    try{
      const value=await abortable(Promise.resolve().then(()=>{if(signal.aborted)throw new Error('Observation read aborted');return read(signal);}),signal);
      // A blocked event loop or microtask chain can delay the timer itself.
      // Check elapsed monotonic time too, before accepting any evidence.
      if(signal.aborted||performance.now()-readStart>=budget||performance.now()-startTime>=maxLifetimeMs)throw new Error('Observation read timeout');
      return snapshot(value);
    }finally{clearTimeout(timer);}
  }
  const worker=(async()=>{
    try{
      while(!life.signal.aborted){
        const current=await readBounded();
        if(life.signal.aborted)break;
        if(current.released===null&&!releaseUnavailable){
          if(!probe.unavailable('released'))throw new Error('Operation observation unavailable');
          releaseUnavailable=true;
        }
        if(previous){
          if(previous.state==='running'&&current.state==='pending')throw new Error('Operation identity regressed');
          if(previous.state!=='pending'&&previous.state!=='running'&&current.state!==previous.state)throw new Error('Terminal state changed');
          if(previous.released===true&&current.released!==true)throw new Error('Release regressed');
        }
        if(current.state==='running'&&!seenStart){
          emit('started');seenStart=true;started.resolve(true);
        }
        if(current.state!=='running'&&current.state!=='pending'){
          if(!seenStart)throw new Error('No observed running state');
          if(previous?.state!==current.state)emit(current.state);
          if(current.released===true&&previous?.released!==true)emit('released');
        }
        previous=current;
        await delay(Math.min(intervalMs,Math.max(1,maxLifetimeMs-(performance.now()-startTime))),undefined,{signal:life.signal});
      }
    }catch{
      if(!life.signal.aborted)fail();
    }finally{started.resolve(false);}
  })();
  return Object.freeze({
    async waitForStarted(signal:AbortSignal){
      if(!await abortable(started.promise,signal))throw new Error('Operation start not independently observed');
    },
    async close(){life.abort();await worker;}
  });
}
