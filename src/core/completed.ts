/**
 * A completed runner result is an in-process capability, not a JSON claim.
 * Kept private to the implementation; reports can still be serialized freely.
 */
const completed = new WeakSet<object>();

export function markCompleted<T extends object>(result: T): T {
  completed.add(result);
  return result;
}

export function isCompleted(result: unknown): boolean {
  return result !== null && typeof result === 'object' && completed.has(result);
}
