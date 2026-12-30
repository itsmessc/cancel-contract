import { validateHeaderValue } from 'node:http';
import { dataFields } from '../http/config.js';
import type { Probe, Signal } from '../core/types.js';
import type { HttpScope, LoopbackTarget } from '../http/scope.js';
import { recordScopeFault } from '../http/scope.js';
import { abortable, deferred } from '../http/wait.js';

export type HttpPhase = 'pre-headers' | 'stream';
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
  release(): boolean;
  active(): number;
}

/** A controlled, single-occurrence local HTTP operation. */
export async function stalledUpstream(scope: HttpScope, probe: Probe, phase: HttpPhase = 'pre-headers', input?: FixtureResponse): Promise<StalledUpstream> {
  if (phase !== 'pre-headers' && phase !== 'stream') throw new TypeError('Invalid fixture phase');
  if(input!==undefined&&phase==='stream')throw new TypeError('Custom response requires pre-headers phase');
  const response=input===undefined?undefined:normalizeFixtureResponse(input);
  const started = deferred<void>();
  let seen = false;
  let count = 0;
  let release: (() => boolean) | undefined;
  const emit=(signal: Signal)=>{try{probe.emit(signal);}catch{recordScopeFault(scope);}};
  const target = await scope.listen((_req, res) => {
    emit('started');
    if (seen) { res.writeHead(409).end(); return; } // evaluator rejects duplicate occurrence
    seen = true;
    count++;
    let settled = false;
    let failed = false;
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
    release = () => {
      if (settled || res.destroyed || res.writableEnded) return false;
      if(response){
        res.writeHead(200,{'Content-Type':response.contentType??'text/plain'});
        res.end(response.body);
      }else res.end('done');
      return true;
    };
    if (phase === 'stream') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.write('chunk');
    }
    started.resolve(undefined);
  });
  return Object.freeze({
    target, phase,
    waitForStarted: (signal: AbortSignal) => abortable(started.promise, signal),
    release: () => release?.() ?? false,
    active: () => count,
  });
}
