import { validateHeaderName, validateHeaderValue } from 'node:http';
import { dataFields } from './config.js';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export type HttpPayload = string | Uint8Array;
export interface UploadChunks {
  readonly first: HttpPayload;
  readonly rest: HttpPayload;
}
/** Local-only HTTP request options; timeout and framing are owned by the test. */
export interface HttpRequestOptions {
  readonly method?: HttpMethod;
  readonly headers?: Readonly<Record<string,string>>;
  readonly body?: HttpPayload;
  /** Send first bytes, then hold the remaining body until completion or cancellation. */
  readonly upload?: UploadChunks;
}
export const requestKeys = ['method','headers','body','upload'] as const;
const methods = ['GET','POST','PUT','PATCH','DELETE'] as const;
const controlled = new Set(['host','connection','content-length','transfer-encoding','upgrade','expect','trailer','proxy-connection','keep-alive','te']);
const MAX_BODY_BYTES = 65536;
function payload(value: unknown): HttpPayload {
  if (typeof value === 'string') {
    if (Buffer.byteLength(value,'utf8') > MAX_BODY_BYTES) throw new TypeError('Request body exceeds 64 KiB');
    return value;
  }
  if (!(value instanceof Uint8Array) || value.byteLength > MAX_BODY_BYTES) throw new TypeError('Invalid request body');
  // Copy binary inputs so later mutation cannot change the connected/cancellation controls.
  return Buffer.from(value);
}
export function byteLength(value: HttpPayload): number {
  return typeof value === 'string' ? Buffer.byteLength(value,'utf8') : value.byteLength;
}
function headers(input: unknown): Readonly<Record<string,string>> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('Invalid request headers');
  const keys=Reflect.ownKeys(input);
  if (keys.length > 32 || keys.some(k=>typeof k!=='string')) throw new TypeError('Invalid request headers');
  const fields=dataFields(input,keys as string[],'request headers');
  const out:Record<string,string>=Object.create(null);
  let byteCount=0;
  for(const [key,value] of Object.entries(fields)){
    const name=key.toLowerCase();
    if(typeof value!=='string'||controlled.has(name)||Object.hasOwn(out,name))throw new TypeError('Invalid request header');
    try { validateHeaderName(key);validateHeaderValue(key,value); }
    catch { throw new TypeError('Invalid request header'); }
    byteCount+=Buffer.byteLength(name)+Buffer.byteLength(value)+4;
    if(byteCount>8192)throw new TypeError('Request headers exceed 8 KiB');
    out[name]=value;
  }
  return Object.freeze(out);
}
export function normalizeRequestFields(fields:Record<string,unknown>):HttpRequestOptions {
  const rawMethod=fields.method;
  if(rawMethod!==undefined && !methods.includes(rawMethod as HttpMethod))throw new TypeError('Unsupported HTTP method');
  const method = (rawMethod??'GET') as HttpMethod;
  const body=fields.body===undefined?undefined:payload(fields.body);
  let upload:UploadChunks|undefined;
  if(fields.upload!==undefined){
    const chunks=dataFields(fields.upload,['first','rest'],'upload chunks');
    const first=payload(chunks.first),rest=payload(chunks.rest);
    if(byteLength(first)===0||byteLength(rest)===0||byteLength(first)+byteLength(rest)>MAX_BODY_BYTES)throw new TypeError('Upload needs two non-empty chunks, together no more than 64 KiB');
    upload=Object.freeze({first,rest});
  }
  if(body!==undefined&&upload!==undefined)throw new TypeError('Body and upload are mutually exclusive');
  if(method==='GET'&&(body!==undefined||upload!==undefined))throw new TypeError('GET request cannot carry a test body');
  return Object.freeze({
    ...(rawMethod===undefined?{}:{method}),
    ...(fields.headers===undefined?{}:{headers:headers(fields.headers)}),
    ...(body===undefined?{}:{body}),
    ...(upload===undefined?{}:{upload}),
  });
}
