// Part of factory/lib/core.mts: the spend area (#574), whose public names spend/index.mts lists.
// Small helpers more than one file of the spend area uses: number and list readers, a counter keyed by free text, the median.
// Callers import from core.mts, not from here.

// A safe integer, of any sign.
export const isSafeInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);
// A finite number.
export const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
// The items of a list read from outside, or none when it is not a list.
export const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

// Adds `by` to a count keyed by free text (a stage, a reviewer, a reason): own entries only, and defined rather than
// assigned, so `constructor` does not read the prototype's member and `__proto__` does not set the prototype.
export const bump = (obj: Record<string, number>, key: string, by = 1): Record<string, number> => Object.defineProperty(obj, key, { value: ((Object.hasOwn(obj, key) && obj[key]) || 0) + by, enumerable: true, writable: true, configurable: true });

export function medianOf(values: readonly number[]): number | null {
  const sorted = [...values].sort((x, y) => x - y);
  const mid = sorted.length >> 1;
  const upper = sorted[mid];
  if (upper === undefined) return null;
  const lower = sorted[mid - 1];
  return sorted.length % 2 || lower === undefined ? upper : (lower + upper) / 2;
}
