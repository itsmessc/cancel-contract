import { ACTIONS, POLICIES, SIGNALS } from './types.js';
import type { Contract, ContractSpec, OperationContract, Signal } from './types.js';

const validated = new WeakSet<Contract>();
const MAX_MS = 60_000;
const MAX_OPS = 64;
const fail = (path: string): never => { throw new TypeError('Invalid contract: ' + path); };

function object(value: unknown, keys: readonly string[], path: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return fail(path);
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return fail(path);
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const result: Record<string, unknown> = Object.create(null);
  for (const key of Reflect.ownKeys(descriptors)) {
    if (typeof key !== 'string' || !keys.includes(key)) return fail(path + '.unknownField');
    const descriptor = descriptors[key];
    if (!descriptor || !('value' in descriptor)) return fail(path + '.accessor');
    result[key] = descriptor.value;
  }
  return result;
}
function choice<T extends string>(value: unknown, options: readonly T[], path: string): T {
  if (typeof value !== 'string' || !options.includes(value as T)) return fail(path);
  return value as T;
}
function ms(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > MAX_MS) return fail(path);
  return value;
}
function id(value: unknown, path: string): string {
  if (typeof value !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(value)) return fail(path);
  return value;
}
function array<T>(value: unknown, path: string, max: number, parse: (v: unknown) => T): T[] {
  if (!Array.isArray(value) || value.length > max) return fail(path);
  if (Reflect.ownKeys(value).some(k => k !== 'length' && (typeof k !== 'string' || !/^(0|[1-9][0-9]*)$/.test(k) || Number(k) >= value.length))) return fail(path + '.unknownField');
  const result: T[] = [];
  for (let i = 0; i < value.length; i++) {
    const d = Object.getOwnPropertyDescriptor(value, String(i));
    if (!d || !('value' in d)) return fail(path);
    result.push(parse(d.value));
  }
  return result;
}
function unique<T>(items: T[], path: string): readonly T[] {
  if (new Set(items).size !== items.length) return fail(path + '.duplicate');
  return Object.freeze(items);
}
function signals(value: unknown, path: string): readonly Signal[] {
  return unique(array(value, path, SIGNALS.length, v => choice(v, SIGNALS, path)), path);
}

/** Runtime validation of input from either TypeScript or JavaScript. */
export function defineContract(spec: ContractSpec): Contract { return parseContract(spec); }
export function parseContract(spec: unknown): Contract {
  const c = object(spec, ['action','withinMs','setupTimeoutMs','actionTimeoutMs','cleanupTimeoutMs','barriers','operations'], 'contract');
  const action = choice(c.action, ACTIONS, 'action');
  const withinMs = ms(c.withinMs, 'withinMs');
  const operations = array(c.operations, 'operations', MAX_OPS, raw => {
    const o = object(raw, ['id','policy','capabilities','required','forbidden'], 'operation');
    const policy = choice(o.policy, POLICIES, 'operation.policy');
    const opId = id(o.id, 'operation.id');
    const capabilities = signals(o.capabilities, 'operation.capabilities');
    const extraRequired = o.required === undefined ? [] : signals(o.required, 'operation.required');
    const extraForbidden = o.forbidden === undefined ? [] : signals(o.forbidden, 'operation.forbidden');
    if (extraRequired.includes('started') || extraForbidden.includes('started')) return fail('operation.startedIsBarrier');
    if (policy === 'observe-only' && (extraRequired.length || extraForbidden.length)) return fail('operation.observeOnly');
    if (action === 'connected' && policy === 'should-cancel') return fail('operation.connectedShouldCancel');
    const required: Signal[] = policy === 'should-cancel' ? ['cancelled'] : policy === 'should-complete' ? ['completed'] : [];
    const forbidden: Signal[] = policy === 'should-cancel' ? ['completed','failed'] : policy === 'should-complete' ? ['cancelled','failed'] : [];
    for (const s of extraRequired) if (!required.includes(s)) required.push(s);
    for (const s of extraForbidden) if (!forbidden.includes(s)) forbidden.push(s);
    if (required.some(s => forbidden.includes(s))) return fail('operation.contradictorySignals');
    return Object.freeze({ id: opId, policy, capabilities, required: Object.freeze(required), forbidden: Object.freeze(forbidden) }) satisfies OperationContract;
  });
  if (!operations.length || !operations.some(o => o.policy !== 'observe-only')) return fail('operations.noAssertions');
  unique(operations.map(o => o.id), 'operations.id');
  const barriers = unique(array(c.barriers, 'barriers', MAX_OPS, v => id(v, 'barriers')), 'barriers');
  if (!barriers.length || barriers.some(b => !operations.some(o => o.id === b))) return fail('barriers');
  if (operations.some(o => o.policy !== 'observe-only' && !barriers.includes(o.id))) return fail('barriers.requiredOperation');
  const contract: Contract = Object.freeze({
    action, withinMs, setupTimeoutMs: ms(c.setupTimeoutMs === undefined ? 1500 : c.setupTimeoutMs, 'setupTimeoutMs'),
    actionTimeoutMs: ms(c.actionTimeoutMs === undefined ? 1500 : c.actionTimeoutMs, 'actionTimeoutMs'),
    cleanupTimeoutMs: ms(c.cleanupTimeoutMs === undefined ? 1500 : c.cleanupTimeoutMs, 'cleanupTimeoutMs'),
    barriers, operations: Object.freeze(operations),
  });
  validated.add(contract);
  return contract;
}
export function requireContract(contract: Contract): void {
  if (!validated.has(contract)) throw new TypeError('Use defineContract before creating evidence');
}
