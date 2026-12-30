import type { HttpScenarioOptions, PreparedHttpScenario } from './run.js';
import type { ExchangeOptions } from './exchange.js';
import type { Probe } from '../core/types.js';
import type { LoopbackTarget } from './scope.js';
import { normalizeRequestFields, requestKeys } from './request.js';

/** Reject typos, symbols, inherited configuration and getters without executing them. */
export function dataFields(input: unknown, keys: readonly string[], label: string): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('Invalid '+label);
  const prototype = Object.getPrototypeOf(input) as unknown;
  if (prototype !== Object.prototype && prototype !== null) throw new TypeError('Invalid '+label);
  const fields: Record<string, unknown> = Object.create(null) as Record<string,unknown>;
  const descriptors = Object.getOwnPropertyDescriptors(input);
  for (const key of Reflect.ownKeys(descriptors)) {
    if (typeof key !== 'string' || !keys.includes(key)) throw new TypeError('Unknown field in '+label);
    const descriptor = descriptors[key];
    if (!descriptor || !('value' in descriptor)) throw new TypeError('Accessor not allowed in '+label);
    fields[key] = descriptor.value;
  }
  return fields;
}
export function validatePath(path: unknown): asserts path is string {
  if (typeof path !== 'string' || path.length > 2048 || !/^\/(?!\/)[\x21-\x7e]*$/.test(path) ||
      path.includes('\\') || path.includes('#')) throw new TypeError('Expected local origin-form request path');
}
function optionalNumber(value: unknown, label: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value)) throw new TypeError('Invalid '+label);
  return value;
}
export function normalizeHttpOptions(input: unknown): HttpScenarioOptions {
  const o=dataFields(input,['phase','path','barrierTimeoutMs','clientDeadlineMs','expectedStatus','prepare','cleanup',...requestKeys],'HTTP options');
  if (o.phase !== 'pre-headers' && o.phase !== 'stream' && o.phase !== 'sse' && o.phase !== 'upload') throw new TypeError('Invalid HTTP phase');
  if (o.path !== undefined) validatePath(o.path);
  if (typeof o.prepare !== 'function') throw new TypeError('HTTP prepare callback required');
  if (o.cleanup !== undefined && typeof o.cleanup !== 'function') throw new TypeError('Invalid HTTP cleanup callback');
  const request=normalizeRequestFields(o);
  if ((o.phase==='upload') !== (request.upload!==undefined)) throw new TypeError('Upload phase requires held upload chunks');
  const barrier=optionalNumber(o.barrierTimeoutMs,'barrier timeout');
  const deadline=optionalNumber(o.clientDeadlineMs,'client deadline');
  const status=optionalNumber(o.expectedStatus,'expected status');
  return Object.freeze({
    ...request, phase:o.phase, prepare:o.prepare as HttpScenarioOptions['prepare'],
    ...(o.path === undefined ? {} : {path:o.path}),
    ...(barrier === undefined ? {} : {barrierTimeoutMs:barrier}),
    ...(deadline === undefined ? {} : {clientDeadlineMs:deadline}),
    ...(status === undefined ? {} : {expectedStatus:status}),
    ...(o.cleanup === undefined ? {} : {cleanup:o.cleanup as NonNullable<HttpScenarioOptions['cleanup']>}),
  });
}
export function normalizePrepared(input: unknown): PreparedHttpScenario {
  const o=dataFields(input,['target','waitForStarted','waitForUpload','complete','armServerDeadline'],'prepared HTTP scenario');
  if (!o.target || typeof o.target!=='object') throw new TypeError('Scoped HTTP target required');
  if (typeof o.waitForStarted!=='function') throw new TypeError('HTTP start wait callback required');
  if (o.waitForUpload!==undefined && typeof o.waitForUpload!=='function') throw new TypeError('Invalid partial upload observer');
  if (o.complete!==undefined && typeof o.complete!=='function') throw new TypeError('Invalid completion callback');
  if (o.armServerDeadline!==undefined && typeof o.armServerDeadline!=='function') throw new TypeError('Invalid server deadline callback');
  return Object.freeze({
    target:o.target as LoopbackTarget,waitForStarted:o.waitForStarted as PreparedHttpScenario['waitForStarted'],
    ...(o.waitForUpload===undefined?{}:{waitForUpload:o.waitForUpload as NonNullable<PreparedHttpScenario['waitForUpload']>}),
    ...(o.complete===undefined?{}:{complete:o.complete as NonNullable<PreparedHttpScenario['complete']>}),
    ...(o.armServerDeadline===undefined?{}:{armServerDeadline:o.armServerDeadline as NonNullable<PreparedHttpScenario['armServerDeadline']>}),
  });
}
export function normalizeExchangeOptions(input: unknown): ExchangeOptions {
  const o=dataFields(input,['probe','expectedStatus','onResponse',...requestKeys],'HTTP exchange options');
  const status=optionalNumber(o.expectedStatus,'expected status');
  if (status!==undefined && (status<200 || status>599)) throw new TypeError('Invalid expected status');
  if (o.onResponse!==undefined && typeof o.onResponse!=='function') throw new TypeError('Invalid response callback');
  if (o.probe!==undefined && (!o.probe || typeof o.probe!=='object' ||
      typeof (o.probe as Probe).emit!=='function' || typeof (o.probe as Probe).unavailable!=='function')) throw new TypeError('Invalid exchange probe');
  return Object.freeze({
    ...normalizeRequestFields(o),
    ...(status===undefined?{}:{expectedStatus:status}),
    ...(o.probe===undefined?{}:{probe:o.probe as Probe}),
    ...(o.onResponse===undefined?{}:{onResponse:o.onResponse as NonNullable<ExchangeOptions['onResponse']>}),
  });
}
