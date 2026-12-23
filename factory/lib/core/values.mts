// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
// Reading values the factory did not make: config files, replies from a tracker or code host, files on disk. They
// arrive as `unknown`, and these helpers narrow them, so a module never has to cast one. This file imports nothing,
// so any module may use it.
/** Is `x` a plain object: not null, not an array? */
export const isPlain = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === 'object' && !Array.isArray(x);

/** Is `v` a whole number from `lo` to `hi`? */
export const wholeIn = (v: unknown, lo: number, hi: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;

/** Is `v` a whole number? */
export const isWhole = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

/** The value at a path of keys under `v`, or undefined as soon as a step is not a plain object. */
export function dig(v: unknown, ...keys: string[]): unknown {
  let cur = v;
  for (const key of keys) {
    if (!isPlain(cur)) return undefined;
    cur = cur[key];
  }
  return cur;
}

/** A table's own entry for a key read from outside, or undefined: a key that is not a string, or a name every object inherits, finds nothing. */
export const lookup = <T,>(table: Readonly<Record<string, T>>, key: unknown): T | undefined => (typeof key === 'string' && Object.hasOwn(table, key) ? table[key] : undefined);

/** Is `v` one of the strings in `list`? Narrows it to the list's own type. */
export const isOneOf = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === 'string' && list.some((x) => x === v);

// Keys of usage buckets are free text (a stage, a model id), so an entry is created only when the
// object has no own key of that name, and defined rather than assigned: `constructor` must not find
// the prototype's member, and `__proto__` must not set the prototype.
export function own<T>(obj: Record<string, T>, key: string, init: () => T): T {
  if (Object.hasOwn(obj, key)) {
    const have = obj[key];
    if (have !== undefined) return have;
  }
  const made = init();
  Object.defineProperty(obj, key, { value: made, writable: true, enumerable: true, configurable: true });
  return made;
}

/** Sort order by UTF-16 code unit, as a plain `<` compares strings: the same on every machine, whatever its locale. */
export const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Are a count and its cap both whole numbers? */
export const readable = (used: unknown, cap: unknown): boolean => isWhole(used) && isWhole(cap);

/** Is there a round left under this cap? An unreadable count or cap says no, so the job goes to a human. */
export const under = (used: unknown, cap: unknown): boolean => isWhole(used) && isWhole(cap) && used < cap;

// A spec round or an item's position: a safe integer from 1.
export const countable = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;

/** Is `n` a count: a safe integer from 0? */
export const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;

/** Is `v` a string with something in it? */
export const filled = (v: unknown): v is string => typeof v === 'string' && v !== '';

/** The non-empty strings of `list`, in order; [] when it is not a list. */
export const stringList = (list: unknown): string[] => (Array.isArray(list) ? list.filter((a): a is string => typeof a === 'string' && a !== '') : []);

/** A time written as text, in ms since 1970; NaN when it is not text or not a time. */
export const timeOf = (at: unknown): number => (typeof at === 'string' ? Date.parse(at) : NaN);

/** Where a line is: its file and its 1-based line number, from a 0-based index. */
export const at = <P,>(path: P, index: number): { path: P; line: number } => ({ path, line: index + 1 });

/** Is `x` an object of any kind, a list included? Narrower than isPlain only in what it lets through. */
export const isObject = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === 'object';

/** Date.parse of a string, or null: a number or an array that Date.parse would read is not a recorded time. */
export const readTime = (v: unknown): number | null => { const t = typeof v === 'string' ? Date.parse(v) : NaN; return Number.isFinite(t) ? t : null; };

/** The distinct numbers of `list`, smallest first. */
export const ascendingUnique = (list: Iterable<number>): number[] => [...new Set(list)].sort((a, b) => a - b);

/** `holder`'s own entry for `key`, or undefined when it has none or is not a plain object. */
export const ownField = (holder: unknown, key: string): unknown => (isPlain(holder) && Object.hasOwn(holder, key) ? holder[key] : undefined);
