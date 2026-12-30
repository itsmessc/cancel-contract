import { validateHeaderValue } from 'node:http';
import { dataFields } from '../http/config.js';
import type { Probe, Signal } from '../core/types.js';
import type { HttpScope, LoopbackTarget } from '../http/scope.js';
import { recordScopeFault } from '../http/scope.js';
import { abortable, deferred } from '../http/wait.js';

export type HttpPhase = 'pre-headers' | 'stream' | 'sse' | 'upload';
export interface FixtureResponse { readonly body: string; readonly contentType?: string; }
export function normalizeFixtureResponse(input: unknown): FixtureResponse {
  const o=dataFields(input,['body','contentType'],'fixture response');
  if(typeof o.body!=='string'||Buffer.byteLength(o.body,'utf8')>65536)throw new TypeError('Fixture response body must be a string of no more than 64 KiB');
  if(o.contentType!==undefined&&(typeof o.contentType!=='string'||o.contentType.length<1||o.contentType.length>256))throw new TypeError('Invalid fixture content type');
  if(typeof o.contentType==='string')validateHeaderValue('Content-Type',o.contentType);
  return Object.freeze({body:o.body,...(typeof o.contentType==='string'?{contentType:o.contentType}:{})});
}
export interface StalledUpstream {
  readonly target: LoopbackTarget;
  readonly phase: HttpPhase;
  waitForStarted(signal: AbortSignal): Promise<void>;
  /** Only upload fixtures observe actual partial bytes and the still-incomplete request. */
  waitForUpload(signal:AbortSignal):Promise<void>;
  release(): boolean;
  active(): number;
}

/** A controlled, single-occurrence local HTTP operation. */
export async function stalledUpstream(scope: HttpScope, probe: Probe, phase: HttpPhase = 'pre-headers', input?: FixtureResponse): Promise<StalledUpstream> {
  if (!['pre-headers','stream','sse','upload'].includes(phase))throw new TypeError('Invalid fixture phase');
  if(input!==undefined&&(phase==='stream'||phase==='sse'))throw new TypeError('Custom response requires a pre-headers or upload phase');
  const response=input===undefined?undefined:normalizeFixtureResponse(input);
  const started = deferred<void>();
  let seen = false;
  let count = 0;
  let partial:()=>boolean=()=>false;
  let release: (() => boolean) | undefined;
  const emit=(signal: Signal)=>{try{probe.emit(signal);}catch{recordScopeFault(scope);}};
  const target = await scope.listen((req, res) => {
    if (seen) { emit('started');res.writeHead(409).end(); return; } // evaluator rejects duplicate occurrence
    seen = true;
    count++;
    let settled = false;
    let failed = false;
    let began=false;
    let ending=false;
    let bytes=0;
    const begin=()=>{
      if(began)return;
      began=true;emit('started');started.resolve(undefined);
    };
    const settle = (outcome: 'completed' | 'cancelled' | 'failed') => {
      if (settled) return;
      settled = true;
      count--;
      release = undefined;
      emit(outcome);
      emit('released');
    };
    res.on('error', () => { failed = true; });
    res.once('finish', () => settle(failed ? 'failed' : 'completed'));
    res.once('close', () => settle(failed ? 'failed' : res.writableFinished ? 'completed' : 'cancelled'));
    const finish=()=>{
      if(settled||res.destroyed||res.writableEnded)return;
      if(response){
        res.writeHead(200,{'Content-Type':response.contentType??'text/plain'});
        res.end(response.body);
      }else if(phase==='sse')res.end('event: done\ndata: {}\n\n');
      else res.end('done');
    };
    release = () => {
      if (settled || ending || res.destroyed || res.writableEnded) return false;
      ending=true;
      // The positive upload control must genuinely receive the remaining bytes before responding.
      if(phase==='upload'&&!req.readableEnded)req.once('end',finish);
      else finish();
      return true;
    };
    if(phase==='upload'){
      partial=()=>began&&!settled&&!req.complete&&!req.destroyed;
      req.on('data',(chunk:Buffer)=>{
        bytes+=chunk.length;
        if(bytes>65536){failed=true;res.destroy();return;}
        if(bytes>0&&!req.complete)begin();
      });
      // A complete upload before a partial observation cannot satisfy the barrier.
      return;
    }
    if (phase === 'stream') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.write('chunk');
    }else if(phase==='sse'){
      res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-cache'});
      res.write('id: 1\nevent: message\ndata: {"ok":true}\n\n');
    }
    begin();
  });
  return Object.freeze({
    target, phase,
    waitForStarted: (signal: AbortSignal) => abortable(started.promise, signal),
    async waitForUpload(signal:AbortSignal){
      if(phase!=='upload')throw new Error('Not an upload fixture');
      await abortable(started.promise,signal);
      if(!partial())throw new Error('Partial upload no longer active');
    },
    release: () => release?.() ?? false,
    active: () => count,
  });
}
