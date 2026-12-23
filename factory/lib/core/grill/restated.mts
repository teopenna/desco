// Part of factory/lib/core.mts: the grill area (#578), whose public names grill/index.mts lists.
// The items of a spec check that restate an item an earlier settled round closed.
// Callers import from core.mts, not from here.
import { tokensOf } from '../spec/index.mts';
import { isOneOf, isPlain } from '../values.mts';
import { specCriteria } from '../markdown.mts';
import { grillItemId, parseGrill } from '../grill-file.mts';

// Two subjects restate each other when both have REASK_MIN_TOKENS or more distinct word tokens and share at least
// REASK_SHARE[0] / REASK_SHARE[1] of their union (compared in integers), or both have fewer and the same set.
const REASK_MIN_TOKENS = 4;
const REASK_SHARE = [4, 5] as const;
// A criterion id an item's subject names, standing alone, in any case.
const CRITERION_ID = /(?<![\p{L}\p{N}_])AC\d+[a-z]?(?![\p{L}\p{N}_])/giu;
const SETTLED_HOWS = ['accepted', 'answered'] as const;

/** shared / union of two distinct-token sets when they restate each other, else 0. */
function restateScore(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  let shared = 0;
  for (const t of a) if (b.has(t)) shared++;
  const union = a.size + b.size - shared;
  if (!union) return 0;
  const big = a.size >= REASK_MIN_TOKENS && b.size >= REASK_MIN_TOKENS;
  const small = a.size < REASK_MIN_TOKENS && b.size < REASK_MIN_TOKENS;
  const match = big ? REASK_SHARE[1] * shared >= REASK_SHARE[0] * union : small && shared === union;
  return match ? shared / union : 0;
}

/** Each criterion's first line, whitespace runs collapsed; null for a spec that is not a string. */
const criterionLines = (spec: unknown): Map<string, string> | null => (typeof spec === 'string'
  ? new Map([...specCriteria(spec)].map(([id, line]) => [id, line.replace(/\s+/g, ' ').trim()]))
  : null);

/** A subject as compared: its distinct word tokens and the criterion ids it names. */
interface Subject {
  tokens: Set<string>;
  ids: string[];
}

/** The subject as compared: its distinct word tokens and the criterion ids it names. */
const subjectOf = (subject: string): Subject => ({ tokens: new Set(tokensOf(subject)), ids: [...subject.matchAll(CRITERION_ID)].map((m) => m[0].toUpperCase()) });

/** An item of this round that restates an item an earlier settled round closed, and how closely. */
export interface RestatedItem {
  id: string | null;
  restates: string | null;
  score: number;
}

/**
 * The items of the spec check file `text` (spec round `round`) that restate an item an earlier settled round closed:
 * `[{ id, restates, score }]` in parseGrill item order, at most one per new item, `score` being shared / union.
 * input: `{ round, text, settled, earlier, specs, spec, open }`: `settled` is job.settledSpecRounds (`{ round, how }`
 * records; 'accepted' settles every item of its round, 'answered' only its questions); `earlier` and `specs` map a
 * round to its grill-<r>.md and spec-<r>.md text (own keys only); `spec` is spec.md now; `open` the ids the
 * "## Earlier gaps" table marks no, which are never compared. An item naming a criterion whose first line changed
 * since its round, or that cannot be compared, is not counted. Best score wins, then the earliest round, then item
 * order. Pure; never throws: anything unreadable, or any throw, gives [].
 */
export function restatedSettledItems(arg: unknown): RestatedItem[] {
  try {
    if (!isPlain(arg)) return [];
    const { round, text, settled, earlier, specs, spec, open } = arg;
    if (typeof round !== 'number' || !Number.isSafeInteger(round) || round < 2) return [];
    // Each settled round below this one, as 'accepted' when any of its records is.
    const how = new Map<number, typeof SETTLED_HOWS[number]>();
    const records: readonly unknown[] = Array.isArray(settled) ? settled : [];
    for (const record of records) {
      if (!isPlain(record)) continue;
      const { round: r, how: h } = record;
      if (typeof r === 'number' && Number.isSafeInteger(r) && r >= 1 && r < round && isOneOf(SETTLED_HOWS, h) && how.get(r) !== 'accepted') how.set(r, h);
    }
    const own = (map: unknown, r: number): unknown => (isPlain(map) && Object.hasOwn(map, r) ? map[r] : undefined);
    // Every snapshot is read once, before any matching, so a throw anywhere gives [] whatever the subjects name.
    const rounds = [...how.keys()].sort((a, b) => a - b).map((r) => ({ r, grill: own(earlier, r), spec: own(specs, r) }));
    const given: readonly unknown[] = Array.isArray(open) ? open : [];
    const openIds = given.filter((o): o is string => typeof o === 'string');
    if (typeof text !== 'string') return [];
    const now = criterionLines(spec);
    const candidates: (Subject & { id: string | null; lines: Map<string, string> | null })[] = [];
    for (const { r, grill, spec: then } of rounds) {
      if (typeof grill !== 'string') continue;
      const lines = criterionLines(then);
      for (const { section, n, subject } of parseGrill(grill).items) {
        const id = grillItemId({ round: r, section, n });
        if ((id !== null && openIds.includes(id)) || (how.get(r) === 'answered' && section !== 'question')) continue;
        candidates.push({ id, lines, ...subjectOf(subject) });
      }
    }
    // Unchanged when no id is named, or each named id has the same first line then and now (absent from both counts).
    const unchanged = (ids: readonly string[], then: Map<string, string> | null): boolean => !ids.length || (then !== null && now !== null && ids.every((id) => then.get(id) === now.get(id)));
    const hits: RestatedItem[] = [];
    for (const { section, n, subject } of parseGrill(text).items) {
      const mine = subjectOf(subject);
      let best: { restates: string | null; score: number } | null = null;
      for (const c of candidates) {
        const score = restateScore(mine.tokens, c.tokens);
        if (score > (best?.score ?? 0) && unchanged([...mine.ids, ...c.ids], c.lines)) best = { restates: c.id, score };
      }
      if (best) hits.push({ id: grillItemId({ round, section, n }), ...best });
    }
    return hits;
  } catch {
    return [];
  }
}
