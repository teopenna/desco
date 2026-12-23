// Part of factory/lib/core.mts: the evals area (#576), whose public names evals/index.mts lists. Small readers more than one file of the evals area uses: a list read from outside, a safe integer.
// Callers import from core.mts, not from here.

// The items of a list read from outside, or none when it is not a list.
export const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
// A safe integer, of any sign.
export const isSafeInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);
