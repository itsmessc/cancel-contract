import { createServer as createHttps, request as requestHttps } from 'node:https';
import { createServer as createHttp } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer as createH2, createSecureServer as createSecureH2, connect as connectH2, constants as h2 } from 'node:http2';
import type { ServerHttp2Stream, IncomingHttpHeaders } from 'node:http2';
import type { Server, Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { defineContract, requireContract } from '../core/contract.js';
import { InvalidScenarioError, runContract } from '../core/run.js';
import type { Contract, ContractResult, Probe, Signal } from '../core/types.js';
import { assertContract } from '../assert.js';
import type { PassedResult } from '../assert.js';
import { HttpScope } from '../http/scope.js';
import { TrackedTasks } from '../http/tasks.js';
import { stalledUpstream, normalizeFixtureResponse } from '../fixtures/stalled.js';
import type { FixtureResponse } from '../fixtures/stalled.js';
import { abortable, deferred } from '../http/wait.js';
import { normalizeRequestFields, byteLength } from '../http/request.js';
import type { HttpRequestOptions } from '../http/request.js';
import { FirstSseEvent } from '../http/sse.js';

export type Protocol = 'https' | 'http2' | 'websocket';
export type ProtocolPhase = 'pre-headers' | 'stream' | 'sse' | 'upload' | 'open' | 'message';
export interface LocalTls {
  /** Test-only PEM key/cert and trusted CA. Hostname/IP verification is enforced. */
  readonly key: string | Buffer;
  readonly cert: string | Buffer;
  readonly ca: string | Buffer;
}
const token: unique symbol = Symbol('ProtocolTarget');
export interface ProtocolTarget {
  readonly [token]: true;
  readonly url: string;
}
export interface ProtocolSetupContext {
  /** Owns downstream HTTP/1.1 fixtures separately from the incoming protocol. */
  readonly http: HttpScope;
  readonly signal: AbortSignal;
  probe(id: string): Probe;
  listenHttps(handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>, tls: LocalTls): Promise<ProtocolTarget>;
  listenHttp2(handler: (stream: ServerHttp2Stream, headers: IncomingHttpHeaders) => void | Promise<void>, tls?: LocalTls): Promise<ProtocolTarget>;
  /** Attach a caller-owned WebSocket implementation (e.g. ws noServer handleUpgrade). */
  listenWebSocket(upgrade: (req: IncomingMessage, socket: Duplex, head: Buffer) => void | Promise<void>, tls?: LocalTls): Promise<ProtocolTarget>;
}
export interface PreparedProtocolScenario {
  readonly target: ProtocolTarget;
  waitForStarted(signal: AbortSignal): Promise<void>;
  /** Upload only: independently observe that actual partial body bytes arrived and work remains active. */
  waitForUpload?(signal: AbortSignal): Promise<void>;
  complete?(): void | Promise<void>;
}
export interface ProtocolScenarioOptions extends HttpRequestOptions {
  readonly protocol: Protocol;
  readonly phase?: ProtocolPhase;
  readonly path?: string;
  readonly clientDeadlineMs?: number;
  /** Expected successful HTTP response status; defaults to 200. */
  readonly expectedStatus?: number;
  /** Optional initial string sent upon actual WebSocket open. */
  readonly webSocketMessage?: string;
  /** Optional abrupt TCP termination; requires consumer-installed ws. */
  readonly webSocketDisconnect?: 'close' | 'terminate';
  prepare(context: ProtocolSetupContext): PreparedProtocolScenario | Promise<PreparedProtocolScenario>;
  cleanup?(signal: AbortSignal): void | Promise<void>;
}

function protocolExpectedStatus(value:unknown,protocol:Protocol):number {
  if(value===undefined)return 200;
  if(protocol==='websocket'||typeof value!=='number'||!Number.isInteger(value)||value<200||value>299)throw new TypeError('Invalid expected HTTP status');
  return value;
}
function protocolRequest(fields:Record<string,unknown>, protocol:Protocol, phase:unknown):HttpRequestOptions {
  if(protocol==='websocket'&&(fields.method!==undefined||fields.headers!==undefined||fields.body!==undefined||fields.upload!==undefined))throw new TypeError('HTTP request options do not apply to WebSocket');
  const request=normalizeRequestFields(fields);
  if((phase==='upload')!==(request.upload!==undefined))throw new TypeError('Upload phase requires held upload chunks');
  return request;
}
const CLIENT_ID = 'protocolClient';
const LIMIT = 128;
type Outcome = 'completed'|'cancelled'|'failed';
function object(value: unknown, keys: readonly string[], name: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype,null].includes(Object.getPrototypeOf(value))) throw new TypeError('Invalid '+name);
  const out: Record<string, unknown> = Object.create(null);
  for (const k of Reflect.ownKeys(value)) {
    const d = Object.getOwnPropertyDescriptor(value,k);
    if (typeof k !== 'string' || !keys.includes(k) || !d || !('value' in d)) throw new TypeError('Invalid '+name+' property');
    out[k] = d.value;
  }
  return out;
}
function localPath(value: unknown): string {
  if (typeof value !== 'string' || value.length > 2048 || !/^\/(?!\/)[\x21-\x7e]*$/.test(value) || /[\\#]/.test(value)) throw new TypeError('Invalid protocol path');
  return value;
}
function tlsOptions(input: unknown): {key: Buffer; cert: Buffer; ca: Buffer} {
  const t = object(input,['key','cert','ca'],'TLS options');
  const bytes = (value: unknown): Buffer => {
    if (!(typeof value === 'string' || Buffer.isBuffer(value)) || Buffer.byteLength(value) === 0 || Buffer.byteLength(value) > 65536) throw new TypeError('Invalid TLS material');
    return Buffer.from(value as string | Buffer);
  };
  return {key:bytes(t.key),cert:bytes(t.cert),ca:bytes(t.ca)};
}
function prepared(input: unknown): PreparedProtocolScenario {
  const p=object(input,['target','waitForStarted','waitForUpload','complete'],'prepared protocol scenario');
  if (!p.target || typeof p.target!=='object' || typeof p.waitForStarted!=='function' || (p.complete!==undefined&&typeof p.complete!=='function') || (p.waitForUpload!==undefined&&typeof p.waitForUpload!=='function')) throw new TypeError('Invalid prepared protocol scenario');
  return Object.freeze({target:p.target as ProtocolTarget,waitForStarted:p.waitForStarted as PreparedProtocolScenario['waitForStarted'],
    ...(p.waitForUpload===undefined?{}:{waitForUpload:p.waitForUpload as NonNullable<PreparedProtocolScenario['waitForUpload']>}),
    ...(p.complete===undefined?{}:{complete:p.complete as NonNullable<PreparedProtocolScenario['complete']>})});
}

class OwnedScope {
  readonly http = new HttpScope();
  readonly #protocol: Protocol;
  readonly #sockets = new Set<Socket>();
  #server: Server | undefined;
  #ready: Promise<boolean> | undefined;
  #target: ProtocolTarget | undefined;
  #ca: Buffer | undefined;
  #closing = false;
  #fault = false;
  readonly #tasks = new TrackedTasks(() => this.fault());
  constructor(protocol: Protocol) { this.#protocol=protocol; }
  fault(): void { this.#fault=true; }
  #guard(protocol: Protocol): void {
    if(this.#closing||this.#server||this.#protocol!==protocol)throw new Error('Unexpected protocol listener');
  }
  #run<T extends {destroy(error?:Error): void}>(resource: T, fn: ()=>void|Promise<void>): void {
    if(this.#closing){resource.destroy();return;}
    const fail=()=>{this.fault();resource.destroy();};
    try{this.#tasks.track(fn(),fail);}catch{fail();}
  }
  async #listen(server: Server, scheme: string, ca?: Buffer): Promise<ProtocolTarget> {
    this.#server=server;
    this.#ca=ca;
    server.on('connection',socket=>{
      this.#sockets.add(socket);
      socket.on('error',()=>{});
      socket.once('close',()=>this.#sockets.delete(socket));
      if(this.#closing||this.#sockets.size>LIMIT){if(!this.#closing)this.fault();socket.destroy();}
    });
    const ready=deferred<boolean>();this.#ready=ready.promise;
    server.on('error',()=>{this.fault();ready.resolve(false);});
    try{server.listen(0,'127.0.0.1',()=>ready.resolve(true));}catch{ready.resolve(false);}
    if(!await ready.promise||this.#closing)throw new Error('Protocol listener unavailable');
    const address=server.address();
    if(!address||typeof address==='string'||address.address!=='127.0.0.1')throw new Error('Invalid protocol listener');
    this.#target=Object.freeze({[token]:true as const,url:scheme+'://127.0.0.1:'+address.port});
    return this.#target;
  }
  listenHttps: ProtocolSetupContext['listenHttps'] = async (handler, tls) => {
    this.#guard('https');
    if(typeof handler!=='function')throw new TypeError('HTTPS handler required');
    const material=tlsOptions(tls);
    const server=createHttps({key:material.key,cert:material.cert,minVersion:'TLSv1.2'},(req,res)=>{
      req.on('error',()=>{});res.on('error',()=>{});this.#run(res,()=>handler(req,res));
    });
    return this.#listen(server,'https',material.ca);
  };
  listenHttp2: ProtocolSetupContext['listenHttp2'] = async (handler, tls) => {
    this.#guard('http2');
    if(typeof handler!=='function')throw new TypeError('HTTP/2 handler required');
    const material=tls===undefined?undefined:tlsOptions(tls);
    const server=material?createSecureH2({key:material.key,cert:material.cert,allowHTTP1:false,minVersion:'TLSv1.2'}):createH2();
    server.on('session',session=>session.on('error',()=>{}));
    server.on('stream',(stream,headers)=>{stream.on('error',()=>{});this.#run(stream,()=>handler(stream,headers));});
    return this.#listen(server,material?'https':'http',material?.ca);
  };
  listenWebSocket: ProtocolSetupContext['listenWebSocket'] = async (upgrade, tls) => {
    this.#guard('websocket');
    if(typeof upgrade!=='function')throw new TypeError('WebSocket upgrade handler required');
    const material=tls===undefined?undefined:tlsOptions(tls);
    const refusal=(_req:IncomingMessage,res:ServerResponse)=>{res.writeHead(426);res.end();};
    const server=material?createHttps({key:material.key,cert:material.cert,minVersion:'TLSv1.2'},refusal):createHttp(refusal);
    server.on('upgrade',(req,socket,head)=>{socket.on('error',()=>{});this.#run(socket,()=>upgrade(req,socket,head));});
    return this.#listen(server,material?'wss':'ws',material?.ca);
  };
  verifyTarget(target: ProtocolTarget): {url:string; ca:Buffer|undefined} {
    if(this.#closing||this.#target!==target)throw new TypeError('Target must be created by this protocol scope');
    return {url:this.#target.url,ca:this.#ca};
  }
  async close(): Promise<void> {
    this.#closing=true;
    const protocol=(async()=>{
      if(!this.#server)return;
      const listening=await this.#ready;
      const done=deferred<void>();
      if(listening&&this.#server.listening)this.#server.close(error=>{if(error)this.fault();done.resolve(undefined);});
      else done.resolve(undefined);
      const sockets=[...this.#sockets].map(socket=>{
        const closed=deferred<void>();socket.once('close',()=>closed.resolve(undefined));socket.destroy();return closed.promise;
      });
      await Promise.all([done.promise,...sockets]);
      while(this.#sockets.size){const pending=[...this.#sockets].map(socket=>{const closed=deferred<void>();socket.once('close',()=>closed.resolve(undefined));socket.destroy();return closed.promise;});await Promise.all(pending);}
    })();
    const settled=await Promise.allSettled([protocol,this.http.close()]);
    await this.#tasks.drain();
    if(this.#fault||settled.some(s=>s.status==='rejected'))throw new Error('Protocol scope cleanup failed');
  }
}

class Evidence {
  readonly connected=deferred<boolean>();
  readonly first=deferred<boolean>();
  readonly firstEvent=deferred<boolean>();
  readonly terminal=deferred<Outcome>();
  readonly released=deferred<void>();
  started=false;
  ended: Outcome|undefined;
  sawHeaders=false;
  sawFirst=false;
  statusCode:number|undefined;
  #sse:FirstSseEvent|undefined;
  intentional=false;
  #isReleased=false;
  readonly #probe: Probe;
  readonly #fault: ()=>void;
  constructor(probe: Probe,fault:()=>void){this.#probe=probe;this.#fault=fault;}
  emit(signal: Signal): void{try{this.#probe.emit(signal);}catch{this.#fault();}}
  start():void{if(!this.started&&!this.ended){this.started=true;this.emit('started');this.connected.resolve(true);}}
  data():void{if(!this.sawFirst){this.sawFirst=true;this.first.resolve(true);}}
  headers(status:number|undefined, contentType:unknown):void {
    this.sawHeaders=true;this.statusCode=status;
    if(typeof contentType==='string'&&/^text\/event-stream(?:\s*;|$)/i.test(contentType.trim()))this.#sse=new FirstSseEvent();
    else this.firstEvent.resolve(false);
  }
  httpData(chunk:Buffer|string):void {
    this.data();
    if(this.#sse?.push(chunk))this.firstEvent.resolve(true);
    else if(this.#sse?.exhausted)this.firstEvent.resolve(false);
  }
  get sawSseEvent():boolean{return this.#sse?.seen===true;}
  settle(outcome: Outcome):void{if(!this.ended){this.ended=outcome;this.emit(outcome);this.terminal.resolve(outcome);this.connected.resolve(false);this.first.resolve(false);this.firstEvent.resolve(false);}}
  release():void{if(!this.#isReleased){this.#isReleased=true;if(!this.ended)this.settle('failed');this.emit('released');this.released.resolve(undefined);}}
}
interface Client {
  readonly evidence: Evidence;
  abort(): boolean;
  readonly uploadPending?: boolean;
  finishUpload?(): boolean;
  cleanup(): Promise<void>;
}
function httpsClient(url:string,path:string,ca:Buffer|undefined,request:HttpRequestOptions,expectedStatus:number,probe:Probe,fault:()=>void):Client {
  if(!ca)throw new TypeError('Trusted TLS CA required');
  const state=new Evidence(probe,fault);
  let socket: Socket|undefined;
  let res: IncomingMessage|undefined;
  let requestClosed=false,socketClosed=true,responseClosed=true,failed=false;
  let uploadRest=request.upload?.rest;
  const release=()=>{if(requestClosed&&socketClosed&&responseClosed)state.release();};
  const headers:Record<string,string>={...request.headers,Connection:'close'};
  if(request.upload)headers['Content-Length']=String(byteLength(request.upload.first)+byteLength(request.upload.rest));
  else if(request.body!==undefined)headers['Content-Length']=String(byteLength(request.body));
  const req=requestHttps(new URL(path,url),{method:request.method??'GET',agent:false,headers,ca,rejectUnauthorized:true,minVersion:'TLSv1.2'},response=>{
    res=response;responseClosed=false;state.headers(response.statusCode,response.headers['content-type']);
    response.on('data',(chunk:Buffer|string)=>state.httpData(chunk));
    response.once('end',()=>state.settle(response.complete&&response.statusCode===expectedStatus?'completed':'failed'));
    response.on('error',()=>{});
    response.once('close',()=>{responseClosed=true;if(!state.ended)state.settle(state.intentional&&!response.complete&&response.statusCode===expectedStatus&&!failed?'cancelled':'failed');release();});
  });
  req.once('socket',s=>{
    socket=s;socketClosed=false;
    s.once('secureConnect',()=>state.start());
    s.once('close',()=>{socketClosed=true;release();});
  });
  req.on('error',()=>{if(!state.intentional)failed=true;});
  req.once('close',()=>{requestClosed=true;if(!res&&!state.ended)state.settle(state.intentional&&state.started&&!failed?'cancelled':'failed');release();});
  if(request.upload)req.write(request.upload.first);else req.end(request.body);
  const destroy=()=>{uploadRest=undefined;res?.destroy();req.destroy();socket?.destroy();};
  return {evidence:state,get uploadPending(){return uploadRest!==undefined&&!state.ended&&!requestClosed&&!req.writableEnded;},
    finishUpload(){if(uploadRest===undefined||state.ended||requestClosed||req.writableEnded)return false;const rest=uploadRest;uploadRest=undefined;req.end(rest);return true;},
    abort(){if(!state.started||state.ended||state.intentional)return false;state.intentional=true;destroy();return true;},async cleanup(){destroy();await state.released.promise;}};
}
function http2Client(url:string,path:string,ca:Buffer|undefined,request:HttpRequestOptions,expectedStatus:number,probe:Probe,fault:()=>void):Client {
  const state=new Evidence(probe,fault);
  const session=connectH2(url,ca?{ca,rejectUnauthorized:true,minVersion:'TLSv1.2'}:{});
  const sessionClosed=deferred<void>();
  let sessionFailed=false,status=0,sawEnd=false;
  let uploadRest=request.upload?.rest;
  session.on('error',()=>{sessionFailed=true;});
  session.once('close',()=>{sessionClosed.resolve(undefined);});
  let stream;
  const headers:Record<string,string>={...request.headers,':method':request.method??'GET',':path':path};
  // HTTP/2 DATA frames provide their own length. Node's close() closes the
  // writable side immediately before emitting RST_STREAM. Declaring a full
  // Content-Length for a deliberately truncated upload can make a peer
  // classify that END_STREAM as PROTOCOL_ERROR instead of CANCEL.
  // Omit Content-Length for the staged case; finishUpload still sends the rest.
  if(request.body!==undefined)headers['content-length']=String(byteLength(request.body));
  try{stream=session.request(headers,{endStream:false});}catch(error){session.destroy();throw error;}
  const started=()=>{if(!session.connecting&&!stream.pending&&!sessionFailed)state.start();};
  session.on('connect',started);stream.on('ready',started);
  stream.on('response',h=>{status=Number(h[':status']);state.headers(status,h['content-type']);});
  stream.on('data',(chunk:Buffer|string)=>state.httpData(chunk));
  stream.on('error',()=>{}); // closure/reset code, not error text, is evidence
  stream.once('end',()=>{sawEnd=true;});
  stream.once('close',()=>{
    const code=stream.rstCode;
    state.settle(state.intentional&&code===h2.NGHTTP2_CANCEL&&!sessionFailed&&!session.destroyed&&!session.closed&&(!state.sawHeaders||status===expectedStatus)?'cancelled':
      !state.intentional&&sawEnd&&code===h2.NGHTTP2_NO_ERROR&&status===expectedStatus&&!sessionFailed?'completed':'failed');
    state.release();
  });
  if(request.upload)stream.write(request.upload.first);else stream.end(request.body);
  return {evidence:state,get uploadPending(){return uploadRest!==undefined&&!state.ended&&!stream.closed&&!stream.writableEnded;},
    finishUpload(){if(uploadRest===undefined||state.ended||stream.closed||stream.writableEnded)return false;const rest=uploadRest;uploadRest=undefined;stream.end(rest);return true;},
    abort(){if(!state.started||state.ended||state.intentional||stream.closed||session.destroyed)return false;state.intentional=true;uploadRest=undefined;stream.close(h2.NGHTTP2_CANCEL);return true;},async cleanup(){uploadRest=undefined;if(!stream.closed)stream.destroy();session.destroy();await Promise.all([state.released.promise,sessionClosed.promise]);}};
}
const WS_CANCEL=4001;
interface OptionalWs {
  readonly readyState: number;
  once(event: 'open'|'error', handler: ()=>void): void;
  once(event: 'close', handler:(code:number)=>void): void;
  on(event: 'message'|'error', handler:()=>void): void;
  send(data:string): void;
  close(code?:number): void;
  terminate(): void;
}
type WsConstructor=new(url:string,options:{followRedirects:false;maxPayload:number;handshakeTimeout:number;ca?:Buffer;rejectUnauthorized?:true;minVersion?:'TLSv1.2'})=>OptionalWs;
async function optionalWebsocketClient(url:string,path:string,initial:string|undefined,ca:Buffer|undefined,mode:'close'|'terminate',probe:Probe,fault:()=>void,signal:AbortSignal):Promise<Client> {
  // ws is deliberately not a runtime dependency. WSS or abrupt termination
  // requires caller-installed ws. No eager import.
  const specifier='ws';
  const module:unknown=await abortable(import(specifier),signal);
  if(signal.aborted)throw new Error('WebSocket setup aborted');
  const constructor=(module as {WebSocket?: unknown}).WebSocket;
  if(typeof constructor!=='function')throw new TypeError('ws WebSocket constructor unavailable');
  const state=new Evidence(probe,fault);
  const socket=new (constructor as WsConstructor)(new URL(path,url).href,{followRedirects:false,maxPayload:65536,handshakeTimeout:1000,...(ca?{ca,rejectUnauthorized:true,minVersion:'TLSv1.2'}:{})});
  let failed=false;
  socket.once('open',()=>{
    state.start();
    try{if(initial!==undefined)socket.send(initial);}catch{failed=true;socket.terminate();}
  });
  socket.on('message',()=>state.data());
  socket.on('error',()=>{failed=true;});
  socket.once('close',code=>{
    state.settle(!failed&&state.intentional&&code===(mode==='terminate'?1006:WS_CANCEL)?'cancelled':
      !failed&&!state.intentional&&code===1000?'completed':'failed');
    state.release();
  });
  return {evidence:state,abort(){if(socket.readyState!==1||!state.started||state.ended||state.intentional)return false;state.intentional=true;if(mode==='terminate')socket.terminate();else socket.close(WS_CANCEL);return true;},async cleanup(){if(socket.readyState!==3)socket.terminate();await state.released.promise;}};
}
function websocketClient(url:string,path:string,initial:string|undefined,probe:Probe,fault:()=>void):Client {
  const state=new Evidence(probe,fault);
  const socket=new WebSocket(new URL(path,url));
  let failed=false;
  socket.addEventListener('open',()=>{
    state.start();
    try{if(initial!==undefined)socket.send(initial);}catch{failed=true;socket.close();}
  },{once:true});
  socket.addEventListener('message',()=>state.data());
  socket.addEventListener('error',()=>{failed=true;});
  socket.addEventListener('close',event=>{
    state.settle(!failed&&event.wasClean&&event.code===WS_CANCEL&&state.intentional?'cancelled':
      !failed&&event.wasClean&&event.code===1000&&!state.intentional?'completed':'failed');
    state.release();
  },{once:true});
  return {evidence:state,abort(){if(socket.readyState!==WebSocket.OPEN||!state.started||state.ended||state.intentional)return false;state.intentional=true;socket.close(WS_CANCEL,'cancel-contract');return true;},async cleanup(){if(socket.readyState===WebSocket.OPEN||socket.readyState===WebSocket.CONNECTING)socket.close();await state.released.promise;}};
}

/** Test-only HTTPS, HTTP/2 stream, or WebSocket connection against an independently observed operation. */
export async function runProtocolContract(contract: Contract, input: ProtocolScenarioOptions): Promise<ContractResult> {
  requireContract(contract);
  if(contract.action==='server-deadline')throw new TypeError('Protocol harness supports disconnect, client-deadline and connected only');
  const o=object(input,['protocol','phase','path','clientDeadlineMs','webSocketMessage','webSocketDisconnect','prepare','cleanup','method','headers','body','upload','expectedStatus'],'protocol options');
  const protocol=o.protocol;
  if(protocol!=='https'&&protocol!=='http2'&&protocol!=='websocket')throw new TypeError('Unsupported protocol');
  const phase=o.phase===undefined?(protocol==='websocket'?'open':'pre-headers'):o.phase;
  if(!(protocol==='websocket'?['open','message']:['pre-headers','stream','sse','upload']).includes(phase as string))throw new TypeError('Invalid protocol phase');
  const path=localPath(o.path===undefined?'/':o.path);
  const request=protocolRequest(o,protocol,phase);
  const expectedStatus=protocolExpectedStatus(o.expectedStatus,protocol);
  const deadline=o.clientDeadlineMs===undefined?25:o.clientDeadlineMs;
  if(typeof deadline!=='number'||!Number.isInteger(deadline)||deadline<1||deadline>=contract.actionTimeoutMs&&contract.action==='client-deadline'||(o.clientDeadlineMs!==undefined&&contract.action!=='client-deadline'))throw new TypeError('Invalid protocol deadline');
  const wsMode=o.webSocketDisconnect===undefined?'close':o.webSocketDisconnect;
  if((wsMode!=='close'&&wsMode!=='terminate')||(o.webSocketDisconnect!==undefined&&protocol!=='websocket'))throw new TypeError('Invalid WebSocket disconnect mode');
  const initial=o.webSocketMessage;
  if(initial!==undefined&&(protocol!=='websocket'||typeof initial!=='string'||Buffer.byteLength(initial)>65536))throw new TypeError('Invalid WebSocket initial message');
  if(typeof o.prepare!=='function'||(o.cleanup!==undefined&&typeof o.cleanup!=='function'))throw new TypeError('Protocol prepare hook required');
  if(contract.operations.some(op=>op.id===CLIENT_ID)||contract.operations.length>=64)throw new TypeError('Reserved protocol client operation');
  const prepare=o.prepare as ProtocolScenarioOptions['prepare'];
  const cleanup=o.cleanup as ProtocolScenarioOptions['cleanup'];
  const combined=defineContract({...contract,barriers:[...contract.barriers,CLIENT_ID],operations:[...contract.operations,{
    id:CLIENT_ID,policy:contract.action==='connected'?'should-complete':'should-cancel',
    capabilities:['started','cancelled','completed','released','failed'],required:['released'],
  }]});
  const scope=new OwnedScope(protocol);
  let client: Client|undefined;
  let scenario: PreparedProtocolScenario|undefined;
  const checkPhase=()=>{
    const e=client?.evidence;
    if(!e||!e.started||e.ended||((phase==='pre-headers'||phase==='upload')&&e.sawHeaders)||
      (phase==='upload'&&!client!.uploadPending)||((phase==='stream'||phase==='message')&&!e.sawFirst)||(phase==='sse'&&!e.sawSseEvent))throw new InvalidScenarioError('Protocol trigger phase not observed');
    if((phase==='sse'||phase==='stream')&&e.statusCode!==expectedStatus)throw new InvalidScenarioError('Unexpected streaming response');
  };
  return runContract(combined,{
    async setup(ctx){
      scenario=prepared(await prepare(Object.freeze({
        http:scope.http,signal:ctx.signal,
        listenHttps:scope.listenHttps,listenHttp2:scope.listenHttp2,listenWebSocket:scope.listenWebSocket,
        probe:(id:string)=>{if(id===CLIENT_ID)throw new TypeError('Reserved protocol probe');return ctx.probe(id);},
      })));
      if(ctx.signal.aborted)throw new Error('Setup aborted');
      if(contract.action==='connected'&&!scenario.complete)throw new TypeError('Connected completion hook required');
      if(phase==='upload'&&!scenario.waitForUpload)throw new TypeError('Independent partial upload observer required');
      const target=scope.verifyTarget(scenario.target);
      const probe=ctx.probe(CLIENT_ID),fault=()=>scope.fault();
      client=protocol==='https'?httpsClient(target.url,path,target.ca,request,expectedStatus,probe,fault):
        protocol==='http2'?http2Client(target.url,path,target.ca,request,expectedStatus,probe,fault):(wsMode==='terminate'||target.ca)?await optionalWebsocketClient(target.url,path,initial as string|undefined,target.ca,wsMode,probe,fault,ctx.signal):websocketClient(target.url,path,initial as string|undefined,probe,fault);
      const e=client.evidence;
      const waiter=new AbortController();
      const limited=phase==='sse'||phase==='upload';
      const signal=limited?AbortSignal.any([ctx.signal,waiter.signal]):ctx.signal;
      let expired=false;
      // Leave existing WS and pre-headers/stream setup timing unchanged.
      const timer=limited?setTimeout(()=>{expired=true;waiter.abort();},Math.max(1,Math.floor(contract.setupTimeoutMs/2))):undefined;
      try{
        const ready=(async()=>{if(!await abortable(e.connected.promise,signal))throw new Error('Protocol connection failed');
          await scenario!.waitForStarted(signal);
          if(phase==='upload')await scenario!.waitForUpload!(signal);
          if(phase==='sse'&&!await abortable(e.firstEvent.promise,signal))throw new InvalidScenarioError('SSE ended before complete event');
          if((phase==='stream'||phase==='message')&&!await abortable(e.first.promise,signal))throw new InvalidScenarioError('Protocol data missing');
        })();
        const early=e.terminal.promise.then(outcome=>{if(outcome==='failed')throw new Error('Protocol failed before trigger');throw new InvalidScenarioError('Protocol ended before trigger');});
        await abortable(Promise.race([ready,early]),signal);checkPhase();
      }catch(error){if(expired)throw new InvalidScenarioError('Protocol start barrier timeout');throw error;}
      finally{if(timer!==undefined)clearTimeout(timer);if(limited)waiter.abort();}
    },
    async action(ctx){
      if(contract.action==='client-deadline')await delay(deadline,undefined,{signal:ctx.signal});
      if(phase==='upload')await scenario!.waitForUpload!(ctx.signal);
      checkPhase();
      if(!ctx.markAction(contract.action))throw new Error('Action rejected');
      if(contract.action==='connected'){
        if(phase==='upload'&&!client!.finishUpload?.())throw new InvalidScenarioError('Upload did not remain pending');
        await scenario!.complete!();
      }
      else if(!client!.abort())throw new InvalidScenarioError('Protocol action could not be triggered');
    },
    async cleanup(ctx){
      // Closing the owned server sockets also bounds a non-cooperative WebSocket close handshake.
      const settled=await Promise.allSettled([Promise.resolve().then(()=>client?.cleanup()),scope.close(),Promise.resolve().then(()=>cleanup?.(ctx.signal))]);
      if(settled.some(x=>x.status==='rejected'))throw new Error('Protocol cleanup failed');
    },
  });
}
export async function assertProtocolContract(contract: Contract, input: ProtocolScenarioOptions): Promise<PassedResult> {
  return assertContract(await runProtocolContract(contract,input));
}




// Convenience layer: the downstream test fixture supplies genuine evidence.
export interface ProtocolFixtureOptions extends Omit<ProtocolScenarioOptions,'prepare'|'path'> {
  readonly app: (upstreamUrl:string, listeners:Pick<ProtocolSetupContext,'listenHttps'|'listenHttp2'|'listenWebSocket'>) => ProtocolTarget | Promise<ProtocolTarget>;
  readonly withinMs?: number;
  readonly controlWithinMs?: number;
  readonly action?: 'disconnect'|'client-deadline';
  readonly upstreamResponse?: FixtureResponse;
}
export interface ProtocolFixtureVerification {
  readonly connected: PassedResult;
  readonly cancellation: PassedResult;
}
export type ProtocolCancellationTester = (path?: string)=>Promise<ProtocolFixtureVerification>;
/** Configure a real protocol app once; each path executes a normal and cancellation control. */
export function createProtocolCancellationTester(input: ProtocolFixtureOptions): ProtocolCancellationTester {
  const o=object(input,['protocol','phase','clientDeadlineMs','webSocketMessage','webSocketDisconnect','cleanup','app','withinMs','controlWithinMs','action','upstreamResponse','method','headers','body','upload','expectedStatus'],'protocol fixture options');
  const protocol=o.protocol;
  if(protocol!=='https'&&protocol!=='http2'&&protocol!=='websocket')throw new TypeError('Unsupported protocol');
  const phase=o.phase===undefined?(protocol==='websocket'?'open':'pre-headers'):o.phase;
  if(!(protocol==='websocket'?['open','message']:['pre-headers','stream','sse','upload']).includes(phase as string))throw new TypeError('Invalid protocol phase');
  const action=o.action===undefined?'disconnect':o.action;
  if(action!=='disconnect'&&action!=='client-deadline')throw new TypeError('Invalid fixture action');
  if(typeof o.app!=='function'||(o.cleanup!==undefined&&typeof o.cleanup!=='function'))throw new TypeError('Invalid fixture callback');
  const ms=(value:unknown):number=>{if(typeof value!=='number'||!Number.isInteger(value)||value<1||value>60000)throw new TypeError('Invalid fixture window');return value;};
  const withinMs=ms(o.withinMs===undefined?500:o.withinMs),controlWithinMs=ms(o.controlWithinMs===undefined?Math.max(1000,withinMs):o.controlWithinMs);
  const deadline=o.clientDeadlineMs;
  if(deadline!==undefined&&(action!=='client-deadline'||typeof deadline!=='number'||!Number.isInteger(deadline)||deadline<1||deadline>=1500))throw new TypeError('Invalid client deadline');
  const wsMode=o.webSocketDisconnect;
  if(wsMode!==undefined&&(protocol!=='websocket'||(wsMode!=='close'&&wsMode!=='terminate')))throw new TypeError('Invalid WebSocket disconnect mode');
  const initial=o.webSocketMessage;
  if(initial!==undefined&&(protocol!=='websocket'||typeof initial!=='string'||Buffer.byteLength(initial)>65536))throw new TypeError('Invalid WebSocket message');
  const upstreamPhase=phase==='stream'||phase==='message'?'stream':phase==='sse'?'sse':phase==='upload'?'upload':'pre-headers';
  if((upstreamPhase==='stream'||upstreamPhase==='sse')&&o.upstreamResponse!==undefined)throw new TypeError('Custom response requires pre-headers or upload fixture');
  const response=upstreamPhase==='pre-headers'||upstreamPhase==='upload'?normalizeFixtureResponse(o.upstreamResponse===undefined?{body:'{"ok":true}',contentType:'application/json'}:o.upstreamResponse):undefined;
  const request=protocolRequest(o,protocol,phase);
  const expectedStatus=protocolExpectedStatus(o.expectedStatus,protocol);
  const app=o.app as ProtocolFixtureOptions['app'];
  const cleanup=o.cleanup as ProtocolFixtureOptions['cleanup'];
  const run=(path:string,connected:boolean)=>{
    const contract=defineContract({
      action:connected?'connected':action,withinMs:connected?controlWithinMs:withinMs,
      barriers:['upstream'],operations:[{id:'upstream',policy:connected?'should-complete':'should-cancel',
        capabilities:['started','cancelled','completed','released','failed'],required:['released']}],
    });
    return assertProtocolContract(contract,{
      ...request,...(protocol==='websocket'?{}:{expectedStatus}),protocol,phase:phase as ProtocolPhase,path,
      ...(initial===undefined?{}:{webSocketMessage:initial as string}),
      ...(wsMode===undefined?{}:{webSocketDisconnect:wsMode}),
      ...(connected||deadline===undefined?{}:{clientDeadlineMs:deadline as number}),
      ...(cleanup===undefined?{}:{cleanup}),
      async prepare(ctx){
        const upstream=await stalledUpstream(ctx.http,ctx.probe('upstream'),upstreamPhase,response);
        const target=await app(upstream.target.url,Object.freeze({listenHttps:ctx.listenHttps,listenHttp2:ctx.listenHttp2,listenWebSocket:ctx.listenWebSocket}));
        return {target,waitForStarted:signal=>upstream.waitForStarted(signal),...(upstreamPhase==='upload'?{waitForUpload:(signal:AbortSignal)=>upstream.waitForUpload(signal)}:{}),complete:()=>{if(!upstream.release())throw new Error('Fixture did not release');}};
      },
    });
  };
  return async(path='/')=>{
    const endpoint=localPath(path);
    const connected=await run(endpoint,true);
    const cancellation=await run(endpoint,false);
    return Object.freeze({connected,cancellation});
  };
}
export async function assertProtocolCancellation(input: ProtocolFixtureOptions & {readonly path?:string}):Promise<ProtocolFixtureVerification> {
  const o=object(input,['protocol','phase','clientDeadlineMs','webSocketMessage','webSocketDisconnect','cleanup','app','withinMs','controlWithinMs','action','upstreamResponse','path','method','headers','body','upload','expectedStatus'],'protocol fixture assertion');
  const {path,...rest}=o;
  return createProtocolCancellationTester(rest as unknown as ProtocolFixtureOptions)(localPath(path===undefined?'/':path));
}
