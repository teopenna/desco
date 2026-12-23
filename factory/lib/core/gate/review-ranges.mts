// Part of factory/lib/core.mts, split by area: the gate area, whose index.mts lists its public names. Callers import from core.mts, not from here.
import { SHA } from '../base.mts';
import { isObject } from '../values.mts';

const hasOwnKey = (o: unknown, k: string): o is Record<string, unknown> => isObject(o) && Object.hasOwn(o, k);
const ROUND_KEY = /^[1-9]\d*$/;

/** The newest verdict a reviewer gave before a round: that round, and the commit it reviewed (null when not recorded). */
export interface LastReview {
  round: number;
  commit: string | null;
}

/**
 * The verdict each name last gave before `round`: { round, commit } from the newest earlier round holding one
 * (commit null when the verdict did not record one), or null when it gave none. Skipped rounds are looked past.
 */
export function lastReviewed(verdicts: unknown, names: unknown, round: unknown): Record<string, LastReview | null> {
  const out: Record<string, LastReview | null> = Object.create(null);
  if (!Array.isArray(names)) return out;
  const table = isObject(verdicts) ? verdicts : {};
  const rounds = typeof round === 'number' && Number.isSafeInteger(round) && round > 0 && isObject(verdicts)
    ? Object.keys(table).filter((k) => ROUND_KEY.test(k) && Number.isSafeInteger(Number(k)) && Number(k) < round).sort((a, b) => Number(b) - Number(a))
    : [];
  for (const name of names) {
    if (typeof name !== 'string' || Object.hasOwn(out, name)) continue;
    const r = rounds.find((k) => hasOwnKey(table[k], name));
    const held = r === undefined ? undefined : table[r];
    const entry = hasOwnKey(held, name) ? held[name] : null;
    out[name] = r === undefined ? null : { round: Number(r), commit: hasOwnKey(entry, 'commit') && typeof entry.commit === 'string' ? entry.commit : null };
  }
  return out;
}

/** Why a reviewer reads the range it does: `delta` reads from..to, every other rule the whole diff. */
export type RangeRule = 'unreadable' | 'first-review' | 'unrecorded' | 'unchanged' | 'not-ancestor' | 'merge-in-range' | 'delta';

/** What one reviewer reads: a delta from..to, or the whole diff (from null) up to the gated commit (null when unreadable). */
export interface ReviewRange {
  from: string | null;
  to: string | null;
  rule: RangeRule;
}

/**
 * What each reviewer on a round's panel reads: { from, to, rule }, a delta from..to only when its last reviewed
 * commit is a verified linear, merge-free ancestor of the gated commit; anything else is the whole diff (from null).
 * Pure: facts[commit] = { ancestor: boolean | null, merges: number | null } for commit..gated, gathered by job.mjs.
 */
export function decideReviewRanges(input: unknown): Record<string, ReviewRange> {
  const { reviewers, verdicts, round, gated, facts } = isObject(input) ? input : {};
  const out: Record<string, ReviewRange> = Object.create(null);
  if (!Array.isArray(reviewers)) return out;
  const last = lastReviewed(verdicts, reviewers, round);
  const sha = typeof gated === 'string' && SHA.test(gated) ? gated : null;
  const whole = (rule: RangeRule): ReviewRange => ({ from: null, to: sha, rule });
  const decide = (seen: LastReview | null | undefined): ReviewRange => {
    if (sha === null) return whole('unreadable');
    if (!seen) return whole('first-review');
    const { commit } = seen;
    if (commit === null) return whole('unrecorded');
    if (!SHA.test(commit)) return whole('unreadable');
    if (commit === sha) return whole('unchanged');
    const f = hasOwnKey(facts, commit) ? facts[commit] : null;
    if (!isObject(f)) return whole('unreadable');
    const { ancestor, merges } = f;
    if (typeof ancestor !== 'boolean' || !(typeof merges === 'number' && Number.isSafeInteger(merges) && merges >= 0)) return whole('unreadable');
    if (!ancestor) return whole('not-ancestor');
    if (merges > 0) return whole('merge-in-range');
    return { from: commit, to: sha, rule: 'delta' };
  };
  for (const name of Object.keys(last)) out[name] = decide(last[name]);
  return out;
}
