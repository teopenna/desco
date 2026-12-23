// Part of factory/lib/core.mts: the spend area (#574), whose public names spend/index.mts lists.
// Sloppy work: its kinds, the stored entry, what each detector records, and its rates and tally across jobs.
// Callers import from core.mts, not from here.
import { countable, isOneOf, isPlain, lookup } from '../values.mts';
import { sampled } from '../base.mts';
import { isSafeInt, listOf } from './shared.mts';

// ---------------------------------------------------------------- sloppy work

/*
 * Sloppy work is work an agent handed on that breaks a contract the factory checks in code. Each kind is charged to
 * the stage whose agent did the work, not the stage that noticed it. job.sloppyWork holds one entry per detection:
 * { kind, stage (copied from this table), round, at, detail? (a code-made label) }. It is not job.mistakes.
 */
export const SLOPPY_WORK_KINDS = Object.freeze({
  'spec-repeated': Object.freeze({ stage: 'spec', label: 'an earlier spec check item is still not closed' }),
  'spec-unchanged': Object.freeze({ stage: 'spec', label: 'spec.md unchanged after a failed spec check' }),
  'spec-same-failure': Object.freeze({ stage: 'spec', label: 'Boundary probes failed the same way again' }),
  'spec-reworded': Object.freeze({ stage: 'spec', label: 'spec.md only reworded after a failed spec check' }),
  'spec-checks-refused': Object.freeze({ stage: 'spec', label: 'spec-done refused the spec for a check it failed' }),
  'spec-over-budget': Object.freeze({ stage: 'spec', label: 'spec.md is over the size budget' }),
  'rework-repeated': Object.freeze({ stage: 'build', label: 'review finding marked not fixed' }),
  'rework-unchanged': Object.freeze({ stage: 'build', label: 'review saw the same commit as the last failed round' }),
  'gate-stall': Object.freeze({ stage: 'build', label: 'gate failed the same way twice' }),
  'build-note-missing': Object.freeze({ stage: 'build', label: 'build note missing' }),
  'criteria-section-missing': Object.freeze({ stage: 'build', label: 'build note has no acceptance criteria section' }),
  'criterion-unaccounted': Object.freeze({ stage: 'build', label: 'criterion has no item in the build note' }),
  'cited-file-missing': Object.freeze({ stage: 'build', label: 'build note cites a file that is not committed' }),
  'no-evidence': Object.freeze({ stage: 'build', label: 'criterion has no evidence' }),
  'unknown-criterion': Object.freeze({ stage: 'build', label: 'build note names a criterion the spec does not have' }),
  'probes-beyond-missing': Object.freeze({ stage: 'build', label: 'build note has no new hostile probe' }),
  'spec-missing': Object.freeze({ stage: 'spec', label: 'spec-done found no spec.md' }),
  'spec-no-criteria': Object.freeze({ stage: 'spec', label: 'spec.md has no numbered acceptance criteria' }),
  'grill-missing': Object.freeze({ stage: 'grill', label: 'spec check file missing' }),
  'grill-refused': Object.freeze({ stage: 'grill', label: 'grill refused the spec check file' }),
  'review-missing': Object.freeze({ stage: 'review', label: 'review file missing' }),
  'review-refused': Object.freeze({ stage: 'review', label: 'verdict refused the review file' }),
  'run-claim-unbacked': Object.freeze({ stage: 'build', label: 'build note claims a run the gate record does not show' }),
  'review-run-claim-unbacked': Object.freeze({ stage: 'review', label: 'review claims a run the gate record does not show' }),
  'citation-contradicted': Object.freeze({ stage: 'build', label: 'build note cites a change or test the commit does not have' }),
  'review-citation-contradicted': Object.freeze({ stage: 'review', label: 'review cites a file or line the gated commit does not have' }),
  'rework-untouched': Object.freeze({ stage: 'build', label: 'rework touched no file the failed findings cited' }),
  'grill-reasked': Object.freeze({ stage: 'grill', label: 'spec check raised again an item an earlier round settled' }),
});

/** A kind of sloppy work: a key of SLOPPY_WORK_KINDS. */
export type SloppyWorkKind = keyof typeof SLOPPY_WORK_KINDS;

/** Is `k` a kind SLOPPY_WORK_KINDS owns? */
const isSloppyKind = (k: unknown): k is SloppyWorkKind => typeof k === 'string' && Object.hasOwn(SLOPPY_WORK_KINDS, k);

/** One job.sloppyWork entry, as sloppyEntry makes it. */
export interface SloppyEntry {
  kind: SloppyWorkKind;
  stage: string;
  round: number | null;
  at: string | null;
  detail?: string;
}

/** One piece of sloppy work a detector saw, before it is stamped as a SloppyEntry. */
export interface DetectedSloppy {
  kind: SloppyWorkKind;
  detail?: string | undefined;
}

// The kinds checkBuildNote's problems may record (detectedSloppy's 'build-note' source): the seven it raises that the
// table owns. Kept by hand: a new checkBuildNote rule that is sloppy work joins both. Any other rule (a later row such
// as 'gate-stall', 'run-claim-unbacked' or 'citation-contradicted') is left out.
export const BUILD_NOTE_SLOPPY_KINDS: readonly SloppyWorkKind[] = Object.freeze([
  'build-note-missing', 'criteria-section-missing', 'criterion-unaccounted', 'cited-file-missing',
  'no-evidence', 'unknown-criterion', 'probes-beyond-missing',
] as const);

// The rules checkReview can raise, in its order; a verdict refusal records them in its review-refused detail. A test
// reads checkReview's source and fails when a rule there is missing here.
export const REVIEW_SLOPPY_RULES: readonly string[] = Object.freeze([
  'heading-without-verdict', 'verdict-contradicts-heading', 'nothing-checked', 'fail-without-findings', 'finding-without-repeats',
]);

// A stored detail: one bounded class with no slash or backslash, so it cannot hold a path, a line break or prose.
const SLOPPY_DETAIL = /^[A-Za-z0-9 ._,:-]{1,80}$/;

/** One job.sloppyWork entry. Throws on a kind the table does not own; `opts` ({ round, at, detail }) is read only when plain. */
export function sloppyEntry(kind: unknown, opts: unknown): SloppyEntry {
  if (!isSloppyKind(kind)) throw new Error(`Unknown sloppy-work kind: ${String(kind)}`);
  const o = isPlain(opts) ? opts : {};
  const entry: SloppyEntry = {
    kind,
    stage: SLOPPY_WORK_KINDS[kind].stage,
    round: isSafeInt(o.round) ? o.round : null,
    at: typeof o.at === 'string' && o.at !== '' ? o.at : null,
  };
  if (typeof o.detail === 'string' && SLOPPY_DETAIL.test(o.detail)) entry.detail = o.detail;
  return entry;
}

const SPEC_LOOP_KINDS: Readonly<Record<string, SloppyWorkKind>> = { repeated: 'spec-repeated', unchanged: 'spec-unchanged', reworded: 'spec-reworded', 'same-failure': 'spec-same-failure' };
const REVIEW_LOOP_KINDS: Readonly<Record<string, SloppyWorkKind>> = { repeated: 'rework-repeated', unchanged: 'rework-unchanged' };

const DETECTOR_SOURCES = ['spec-loop', 'review-loop', 'gate', 'build-note', 'run-claims', 'citations', 'rework-scope', 'settled-items'] as const;
const REFUSAL_SOURCES = ['spec-done', 'grill', 'verdict'] as const;
const SPEC_DONE_KINDS: Readonly<Record<string, SloppyWorkKind>> = { 'spec-missing': 'spec-missing', 'no-criteria': 'spec-no-criteria' };
// grill's five checks of a spec check file, as the facts key that holds its problems and the name its detail uses.
const GRILL_CHECKS: readonly (readonly [string, string])[] = [['beyond', 'probes beyond'], ['lessonRows', 'lesson rows'], ['earlierGaps', 'earlier gaps'], ['format', 'format'], ['sectionsChecked', 'sections checked'], ['toolProbes', 'tool probes']];

/** The one entry a write-time refusal of an agent's file records (spec-done, grill, verdict), or []. Reads plain facts. */
function refusalSloppy(source: typeof REFUSAL_SOURCES[number], facts: Record<string, unknown>): DetectedSloppy[] {
  const one = (kind: SloppyWorkKind, detail?: string): DetectedSloppy[] => [detail === undefined ? { kind } : { kind, detail }];
  if (source === 'spec-done') {
    const kind = lookup(SPEC_DONE_KINDS, facts.rule);
    return kind !== undefined ? one(kind) : [];
  }
  if (source === 'grill') {
    if (facts.missing === true) {
      return one('grill-missing', countable(facts.specRound) ? `spec round ${facts.specRound}` : undefined);
    }
    const fired = GRILL_CHECKS.filter(([key]) => { const list = facts[key]; return Array.isArray(list) && list.length > 0; }).map(([, name]) => name);
    return fired.length ? one('grill-refused', fired.join(', ')) : [];
  }
  const reviewer = typeof facts.reviewer === 'string' ? facts.reviewer : '';
  if (facts.missing === true) return one('review-missing', SLOPPY_DETAIL.test(reviewer) ? reviewer : undefined);
  const problems = listOf(facts.problems);
  const rules = [...new Set(problems.flatMap((p) => (isPlain(p) && isOneOf(REVIEW_SLOPPY_RULES, p.rule) ? [p.rule] : [])))];
  if (!rules.length) return [];
  const listed = rules.join(', ');
  // The reviewer is dropped before the rules: a name too long or odd for SLOPPY_DETAIL still leaves the rules.
  return one('review-refused', [reviewer && `${reviewer}: ${listed}`, listed].find((d) => d && SLOPPY_DETAIL.test(d)));
}

/**
 * The one entry for one file's detections, or []: the plain items of `list` with a line of at least 1 that `counts`,
 * as the number of `noun`s, then their lines if they fit, the reviewer first for a review. `kinds` is [build note, review].
 */
function fileSloppy(facts: Record<string, unknown>, list: unknown, counts: (x: Record<string, unknown>, review: boolean) => boolean, noun: string, kinds: readonly [SloppyWorkKind, SloppyWorkKind]): DetectedSloppy[] {
  const review = facts.document === 'review';
  if (!review && facts.document !== 'build-note') return [];
  const lines = listOf(list).flatMap((x) => (isPlain(x) && countable(x.line) && counts(x, review) ? [x.line] : []));
  if (!lines.length) return [];
  const count = lines.length === 1 ? `1 ${noun}` : `${lines.length} ${noun}s`;
  const where = `${count}, ${lines.length === 1 ? 'line' : 'lines'} ${lines.join(', ')}`;
  const who = review && typeof facts.reviewer === 'string' && facts.reviewer ? `${facts.reviewer}: ` : '';
  const detail = [who && `${who}${where}`, who && `${who}${count}`, where, count].find((d) => d && SLOPPY_DETAIL.test(d));
  return [{ kind: kinds[review ? 1 : 0], detail }];
}

/** The one entry for a file's unbacked run claims (unbackedRunClaims), or []. */
const runClaimSloppy = (facts: Record<string, unknown>): DetectedSloppy[] => fileSloppy(facts, facts.claims, (c) => c.kind === 'command' || c.kind === 'tests', 'claim',
  ['run-claim-unbacked', 'review-run-claim-unbacked']);

// The rules contradictedCitations gives for a build note and for a review.
const NOTE_CITATION_RULES = ['change-not-in-diff', 'test-not-in-file'];
const REVIEW_CITATION_RULES = ['path-missing', 'line-out-of-range'];

/** The one entry for a file's contradicted citations (contradictedCitations), or []. */
const citationSloppy = (facts: Record<string, unknown>): DetectedSloppy[] => fileSloppy(facts, facts.contradicted,
  (c, review) => isOneOf(review ? REVIEW_CITATION_RULES : NOTE_CITATION_RULES, c.rule), 'citation',
  ['citation-contradicted', 'review-citation-contradicted']);

/** The one rework-untouched entry when decideReworkScope's rule is 'untouched', its detail the failed reviewers when they fit, or []. */
function reworkScopeSloppy(facts: Record<string, unknown>): DetectedSloppy[] {
  if (facts.rule !== 'untouched') return [];
  const detail = Array.isArray(facts.failed) ? facts.failed.filter((f) => typeof f === 'string').join(', ') : '';
  return [SLOPPY_DETAIL.test(detail) ? { kind: 'rework-untouched', detail } : { kind: 'rework-untouched' }];
}

/** One grill-reasked entry per hit of restatedSettledItems whose ids are strings, its detail "<id> restates <earlier id>" when it fits. */
function settledItemsSloppy(facts: Record<string, unknown>): DetectedSloppy[] {
  if (!Array.isArray(facts.hits)) return [];
  return listOf(facts.hits).flatMap((h): DetectedSloppy[] => {
    if (!isPlain(h) || typeof h.id !== 'string' || typeof h.restates !== 'string') return [];
    const detail = `${h.id} restates ${h.restates}`;
    return [SLOPPY_DETAIL.test(detail) ? { kind: 'grill-reasked', detail } : { kind: 'grill-reasked' }];
  });
}

/**
 * The sloppy work a detector saw, as [{ kind, detail? }] in input order, duplicates kept. `source` is 'spec-loop' or
 * 'review-loop' (facts.rules from decideLoopStall), 'gate' (facts.rule from decideGateFailure) or 'build-note'
 * (facts.problems from checkBuildNote). The write-time refusals give at most one item: 'spec-done' (facts.rule,
 * 'spec-missing' or checkSpecCriteria's 'no-criteria'), 'grill' (facts.missing and specRound, or the problem lists
 * beyond, lessonRows, earlierGaps and format) and 'verdict' (facts.missing and reviewer, or reviewer and checkReview's problems).
 * 'run-claims' (facts.document 'build-note' or 'review', facts.claims from unbackedRunClaims, facts.reviewer for a review)
 * gives at most one item, run-claim-unbacked or review-run-claim-unbacked, whose detail counts the claims and lists their lines.
 * 'citations' (facts.document 'build-note' or 'review', facts.contradicted from contradictedCitations, facts.reviewer for a review)
 * gives at most one item, citation-contradicted or review-citation-contradicted, whose detail counts the contradicted citations and lists their lines.
 * 'rework-scope' (facts from decideReworkScope) gives at most one item, rework-untouched, when facts.rule is 'untouched', whose detail lists facts.failed.
 * 'settled-items' (facts.hits from restatedSettledItems) gives one grill-reasked item per well-formed hit, whose detail is "<id> restates <earlier id>" when it fits.
 * A rule that is not sloppy work is left out. Every detail passes SLOPPY_DETAIL. Never throws.
 */
export function detectedSloppy(source: unknown, facts: unknown): DetectedSloppy[] {
  try {
    if (!isOneOf([...DETECTOR_SOURCES, ...REFUSAL_SOURCES], source) || !isPlain(facts)) return [];
    if (isOneOf(REFUSAL_SOURCES, source)) return refusalSloppy(source, facts);
    if (source === 'run-claims') return runClaimSloppy(facts);
    if (source === 'citations') return citationSloppy(facts);
    if (source === 'gate') return facts.rule === 'stall' ? [{ kind: 'gate-stall' }] : [];
    if (source === 'rework-scope') return reworkScopeSloppy(facts);
    if (source === 'settled-items') return settledItemsSloppy(facts);
    const list = source === 'build-note' ? facts.problems : facts.rules;
    if (!Array.isArray(list)) return [];
    const withDetail = (kind: SloppyWorkKind, detail: string | undefined): DetectedSloppy => (detail === undefined ? { kind } : { kind, detail });
    if (source === 'build-note') {
      return listOf(list).flatMap((p) => (isPlain(p) && typeof p.rule === 'string' && isOneOf(BUILD_NOTE_SLOPPY_KINDS, p.rule)
        ? [withDetail(p.rule, typeof p.criterion === 'string' ? p.criterion : undefined)] : []));
    }
    const kinds = source === 'spec-loop' ? SPEC_LOOP_KINDS : REVIEW_LOOP_KINDS;
    let detail: string | undefined;
    if (source === 'spec-loop' && countable(facts.specRound)) detail = `spec round ${facts.specRound}`;
    const failed = source === 'review-loop' && Array.isArray(facts.failed) ? facts.failed.filter((f) => typeof f === 'string') : [];
    if (failed.length) detail = failed.join(', ');
    return listOf(list).flatMap((r) => {
      const kind = lookup(kinds, r);
      return kind === undefined ? [] : [withDetail(kind, detail)];
    });
  } catch {
    return [];
  }
}

/** One row of a job's sloppy-work tally. */
export interface SloppyTallyRow {
  kind: SloppyWorkKind;
  stage: string;
  count: number;
}

/** One stage's sloppy-work rate. */
export interface SloppyRate {
  occurrences: number;
  visits: number;
  rate: number;
}

/** sloppyRates' answer. */
export interface SloppyRates {
  byStage: Record<string, SloppyRate>;
  byKind: Record<string, number>;
}

/**
 * The sloppy-work rate of each stage in SLOPPY_WORK_KINDS, pooled across jobs: { byStage: { <stage>: { occurrences,
 * visits, rate } }, byKind }. Visits are a job's history entries in the stage; occurrences its sloppyWork entries of a
 * table kind charged to it. rate is 0 with no visits. Only kind and stage of an entry are read. Never throws.
 */
export function sloppyRates(jobs: unknown): SloppyRates {
  const stages = [...new Set(Object.values(SLOPPY_WORK_KINDS).map((row) => row.stage))];
  const empty = (): SloppyRates => ({ byStage: Object.fromEntries(stages.map((s) => [s, { occurrences: 0, visits: 0, rate: 0 }])), byKind: {} });
  const list = (v: unknown): Record<string, unknown>[] => listOf(v).filter(isPlain);
  try {
    const { byStage, byKind } = empty();
    for (const job of list(jobs)) {
      for (const h of list(job.history)) {
        const row = isOneOf(stages, h.stage) ? byStage[h.stage] : undefined;
        if (row) row.visits += 1;
      }
      for (const e of list(job.sloppyWork)) {
        if (!isSloppyKind(e.kind)) continue;
        const row = isOneOf(stages, e.stage) ? byStage[e.stage] : undefined;
        if (!row) continue;
        row.occurrences += 1;
        byKind[e.kind] = (byKind[e.kind] ?? 0) + 1;
      }
    }
    for (const s of Object.values(byStage)) s.rate = s.visits > 0 ? s.occurrences / s.visits : 0;
    return { byStage, byKind };
  } catch {
    return empty();
  }
}

export const SLOPPY_MONTHS_MAX = 24;

// The UTC month 'YYYY-MM' of a createdAt job.mjs could have written (exactly its own toISOString()), else null. NaN is
// checked first: new Date(NaN).toISOString() throws.
export function creationMonth(createdAt: unknown): string | null {
  if (typeof createdAt !== 'string' || Number.isNaN(Date.parse(createdAt))) return null;
  if (new Date(Date.parse(createdAt)).toISOString() !== createdAt || !/^\d{4}-\d{2}-/.test(createdAt)) return null;
  return createdAt.slice(0, 7);
}

/** The sloppy-work rates of the jobs created in one UTC month. */
export interface SloppyMonth extends SloppyRates {
  month: string;
  jobs: number;
}

/**
 * sloppyRates for each UTC month of job creation (a cohort: the whole job counts in its creation month), as
 * { months: [{ month, jobs, byStage, byKind }], undated, dropped }. Months run oldest first without gaps, at most
 * SLOPPY_MONTHS_MAX of them, ending at the latest job's month. undated counts jobs whose createdAt gives no month,
 * dropped dated jobs older than the window; both still count in the pooled sloppyRates. Never throws: a throw while
 * reading a job gives no months at all.
 */
export function sloppyRatesByMonth(jobs: unknown): { months: SloppyMonth[]; undated: number; dropped: number } {
  const none = (): { months: SloppyMonth[]; undated: number; dropped: number } => ({ months: [], undated: 0, dropped: 0 });
  try {
    if (!Array.isArray(jobs)) return none();
    // Each field is read once, here, so a getter's throw reaches this catch and sloppyRates sees only snapshots.
    const read = listOf(jobs).filter(isPlain).map((job) => ({ month: creationMonth(job.createdAt), snapshot: { history: job.history, sloppyWork: job.sloppyWork } }));
    const dated = read.flatMap((r) => (r.month === null ? [] : [{ month: r.month, snapshot: r.snapshot }]));
    if (!dated.length) return { months: [], undated: read.length, dropped: 0 };
    const index = (month: string): number => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;
    const spell = (i: number): string => `${String(Math.floor(i / 12)).padStart(4, '0')}-${String((i % 12) + 1).padStart(2, '0')}`;
    const indices = dated.map((r) => index(r.month));
    const last = indices.reduce((a, b) => Math.max(a, b));
    const first = Math.max(indices.reduce((a, b) => Math.min(a, b)), last - SLOPPY_MONTHS_MAX + 1);
    const groups = new Map<string, { history: unknown; sloppyWork: unknown }[]>();
    for (let i = first; i <= last; i++) groups.set(spell(i), []);
    let dropped = 0;
    for (const r of dated) {
      const group = groups.get(r.month);
      if (group) group.push(r.snapshot);
      else dropped += 1;
    }
    const months = [...groups].map(([month, group]) => ({ month, jobs: group.length, ...sloppyRates(group) }));
    return { months, undated: read.length - dated.length, dropped };
  } catch {
    return none();
  }
}

/** A job's sloppy work as [{ kind, stage, count }], one row per table kind it has, in SLOPPY_WORK_KINDS order. Never throws. */
export function sloppyTally(job: unknown): SloppyTallyRow[] {
  try {
    if (!isPlain(job)) return [];
    // sloppyRates owns which entries count, so this tally always agrees with the job's share of the pooled rate.
    const { byKind } = sloppyRates([{ sloppyWork: job.sloppyWork }]);
    return Object.keys(SLOPPY_WORK_KINDS).filter(isSloppyKind).flatMap((kind) => {
      const count = Object.hasOwn(byKind, kind) ? byKind[kind] : undefined;
      return count === undefined ? [] : [{ kind, stage: SLOPPY_WORK_KINDS[kind].stage, count }];
    });
  } catch {
    return [];
  }
}

const mistakeCount = (job: unknown): number => (isPlain(job) && Array.isArray(job.mistakes) ? job.mistakes.length : 0);

/**
 * What job.learn becomes when a job reaches the terminal `stage`: 'pending' when it made mistakes or handed on sloppy
 * work, or when it merged cleanly and sampled() picks it at `sampleRate`; otherwise 'none'.
 */
export function learnOnFinish(job: unknown, stage: unknown, sampleRate: number): 'pending' | 'none' {
  if (!isPlain(job)) return 'none';
  return mistakeCount(job) > 0 || sloppyTally(job).length > 0 || (stage === 'merged' && sampled(job.id, sampleRate)) ? 'pending' : 'none';
}

/** Why a finished job owes a retro, for its hand-off line: counts, table kinds and stages only. Never throws. */
export function retroReason(job: unknown): string {
  try {
    const made = mistakeCount(job);
    const tally = sloppyTally(job);
    const mistakes = `it made ${made} mistake(s) along the way`;
    if (!tally.length) return made ? mistakes : 'it was picked for a routine retro';
    const total = tally.reduce((n, row) => n + row.count, 0);
    const list = tally.map((row) => `${row.kind} (${row.stage}) x${row.count}`).join(', ');
    return made
      ? `${mistakes}, and handed on ${total} piece(s) of sloppy work: ${list}`
      : `it handed on ${total} piece(s) of sloppy work along the way: ${list}`;
  } catch {
    return 'it was picked for a routine retro';
  }
}
