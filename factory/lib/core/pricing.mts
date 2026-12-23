// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
// What a model's tokens cost: the per-kind rates in the config's pricing table, and the price of one transcript record.
import { isObject, isPlain } from './values.mts';

/** The token kinds a model's pricing entry gives a rate for, each in USD per million tokens. */
export const RATE_KINDS = ['input', 'output', 'cacheRead', 'cacheWrite5m', 'cacheWrite1h'] as const;

/** One kind of token a model is priced for. */
export type RateKind = typeof RATE_KINDS[number];

/** A model's rates: USD per million tokens of each kind. */
export type Rates = Record<RateKind, number>;

/** The price of one record: its cost in USD, or null and why it has none. */
export type Price = { cost: number } | { cost: null; reason: 'legacy' | 'unpriced-model' };

// A token count from a transcript or a record: anything that is not a finite number >= 0 reads as 0.
export const tokenCount = (n: unknown): number => (typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : 0);

/** Is `e` a model's rates: a plain object with a finite number from 0 for every kind? */
export const validRates = (e: unknown): e is Rates => isPlain(e) && RATE_KINDS.every((k) => { const v = e[k]; return typeof v === 'number' && Number.isFinite(v) && v >= 0; });

/** The cost in USD of one transcript record at its model's per-kind rates (USD per million tokens). A missing rate is unknown, never 0. */
export function priceRecord(record: unknown, pricing: unknown = {}): Price {
  if (!isObject(record) || record.source !== 'transcript') return { cost: null, reason: 'legacy' };
  const models = isObject(pricing) ? pricing.models : undefined;
  const model = String(record.model);
  const rates = isPlain(models) && Object.hasOwn(models, model) ? models[model] : null;
  if (!validRates(rates)) return { cost: null, reason: 'unpriced-model' };
  const n = (k: string): number => tokenCount(record[k]);
  const write5m = Math.max(0, n('cacheWrite') - n('cacheWrite1h'));
  const cost = n('input') * rates.input + n('output') * rates.output + n('cacheRead') * rates.cacheRead + write5m * rates.cacheWrite5m + n('cacheWrite1h') * rates.cacheWrite1h;
  return { cost: cost / 1e6 };
}
