// Part of factory/lib/core.mts: the spend area (#574), whose public names spend/index.mts lists.
// Input tokens per job, before and after a split time.
// Callers import from core.mts, not from here.
import { isPlain, own, timeOf } from '../values.mts';
import { tokenCount } from '../pricing.mts';
import { finishedAtOf } from '../history.mts';
import { isFiniteNumber, listOf, medianOf } from './shared.mts';

const SPLIT_TEXT = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z)?$/;

/**
 * The time in ms of a `stats --split` value: a date `YYYY-MM-DD` (UTC midnight) or a UTC time
 * `YYYY-MM-DDTHH:MM:SSZ`, with optional `.sss` milliseconds. Anything else, including a date that does
 * not exist (2026-02-30, which Date.parse would roll into March) or an offset, gives null. Never throws.
 */
export function splitTime(text: unknown): number | null {
  try {
    if (typeof text !== 'string' || !SPLIT_TEXT.test(text)) return null;
    const full = text.length === 10 ? `${text}T00:00:00.000Z` : text.length === 20 ? `${text.slice(0, 19)}.000Z` : text;
    const ms = Date.parse(full);
    return Number.isFinite(ms) && new Date(ms).toISOString() === full ? ms : null;
  } catch {
    return null;
  }
}

const meanOf = (values: readonly number[]): number | null => (values.length ? values.reduce((sum, v) => sum + v, 0) / values.length : null);

/** One job's entry in inputTokenStats. */
export interface TokenRow {
  usage: 'transcript' | 'legacy' | 'none';
  inputTokens: number | null;
  cacheReadShare: number | null;
  partial: boolean;
  legacyTokens: number;
  finishedAt: string | null;
  side: 'before' | 'after' | null;
}

/** The summary of a set of TokenRows. */
export interface TokenSummary {
  jobs: number;
  noUsage: number;
  legacyOnly: number;
  inputTokens: { median: number | null; mean: number | null };
  cacheReadShare: { jobs: number; median: number | null; mean: number | null };
}

/** inputTokenStats' answer. */
export interface InputTokenStats {
  byJob: Record<string, TokenRow>;
  all: TokenSummary;
  split: { at: string; before: TokenSummary; after: TokenSummary; unfinished: number } | null;
}

// The Summary of a set of per-job entries: medians and means over the jobs with transcript usage only.
function tokenSummary(rows: readonly TokenRow[]): TokenSummary {
  const transcript = rows.filter((r) => r.usage === 'transcript');
  const totals = transcript.flatMap((r) => (r.inputTokens === null ? [] : [r.inputTokens]));
  const shares = transcript.flatMap((r) => (r.cacheReadShare === null ? [] : [r.cacheReadShare]));
  return {
    jobs: transcript.length,
    noUsage: rows.filter((r) => r.usage === 'none').length,
    legacyOnly: rows.filter((r) => r.usage === 'legacy').length,
    inputTokens: { median: medianOf(totals), mean: meanOf(totals) },
    cacheReadShare: { jobs: shares.length, median: medianOf(shares), mean: meanOf(shares) },
  };
}

/**
 * Each job's total input tokens and cache-read share, and the median and mean of both over the set,
 * for `stats`. Total input = input + cacheRead + cacheWrite of the job's transcript records
 * (cacheWrite1h is part of cacheWrite, so it is not added again; output is not input). The share is
 * cacheRead over that total, null when the total is 0. Legacy records hold no split: a job with only
 * legacy records has null numbers and is counted in `legacyOnly`; one with both uses its transcript
 * records and is `partial` when the legacy records hold tokens. With a usable `split` (ms), jobs are
 * also summarised by finish time (the last merged, rejected or split history entry): `before` it,
 * `after` it (on or after), or `unfinished`. Never throws: anything unreadable gives the empty result.
 */
export function inputTokenStats(jobs: unknown, split?: unknown): InputTokenStats {
  const empty: InputTokenStats = { byJob: {}, all: tokenSummary([]), split: null };
  // 8.64e15 ms either side of 1970 is the range a Date can hold, so toISOString cannot throw.
  const splitMs = isFiniteNumber(split) && Math.abs(split) <= 8.64e15 ? split : null;
  try {
    if (!Array.isArray(jobs)) return empty;
    const byJob: Record<string, TokenRow> = {};
    const all: TokenRow[] = [];
    const sides: { before: TokenRow[]; after: TokenRow[]; unfinished: number } = { before: [], after: [], unfinished: 0 };
    for (const job of listOf(jobs)) {
      if (!isPlain(job)) continue;
      const records = listOf(job.usage).filter(isPlain);
      const transcript = records.filter((r) => r.source === 'transcript');
      const legacyTokens = records.filter((r) => r.source !== 'transcript').reduce((sum, r) => sum + tokenCount(r.tokens), 0);
      const kind = transcript.length ? 'transcript' : records.length ? 'legacy' : 'none';
      let inputTokens: number | null = null;
      let cacheReadShare: number | null = null;
      if (kind === 'transcript') {
        const cacheRead = transcript.reduce((sum, r) => sum + tokenCount(r.cacheRead), 0);
        inputTokens = cacheRead + transcript.reduce((sum, r) => sum + tokenCount(r.input) + tokenCount(r.cacheWrite), 0);
        cacheReadShare = inputTokens > 0 ? cacheRead / inputTokens : null;
      }
      const finishedAt = finishedAtOf(job.history);
      const side = splitMs === null || finishedAt === null ? null : timeOf(finishedAt) < splitMs ? 'before' : 'after';
      const row: TokenRow = { usage: kind, inputTokens, cacheReadShare, partial: kind === 'transcript' && legacyTokens > 0, legacyTokens, finishedAt, side };
      Object.assign(own(byJob, String(job.id), () => ({ ...row })), row);
      all.push(row);
      if (side) sides[side].push(row);
      else if (splitMs !== null) sides.unfinished++;
    }
    const at = splitMs !== null ? new Date(splitMs).toISOString() : null;
    return { byJob, all: tokenSummary(all), split: at === null ? null : { at, before: tokenSummary(sides.before), after: tokenSummary(sides.after), unfinished: sides.unfinished } };
  } catch {
    return empty;
  }
}
