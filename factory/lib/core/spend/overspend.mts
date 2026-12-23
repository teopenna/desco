// Part of factory/lib/core.mts: the spend area (#574), whose public names spend/index.mts lists.
// Overspending: why a job cost more than jobs of its type and size.
// Callers import from core.mts, not from here.
import { TERMINAL } from '../config/index.mts';
import { byCodeUnit, countable, isCount, isOneOf, isPlain, own } from '../values.mts';
import { tokenCount } from '../pricing.mts';
import { isFiniteNumber, listOf, medianOf } from './shared.mts';
import { sloppyTally } from './sloppy-work.mts';
import type { SloppyTallyRow } from './sloppy-work.mts';
import { summarizeUsage } from './usage.mts';
import { RESUME_STAGES, changedLines, isLimit, usagePasses } from './resume.mts';
import type { PassKind, UsagePass } from './resume.mts';

// ---------------------------------------------------------------- overspending: why a job cost more than it should

/** The rules explainSpend applies. */
export interface SpendRules {
  factor: number;
  minGroup: number;
  bandEdges: [number, number];
}

/**
 * When a job is overspent: its priced cost is more than `factor` times the median cost of the other merged jobs of its
 * type and size band, a band with fewer than `minGroup` of them falling back to the whole type. `bandEdges` are changed
 * lines, an edge belonging to the lower band. explainSpend takes each from its `opts` instead when given a usable one.
 */
export const OVERSPEND: Readonly<{ factor: number; minGroup: number; bandEdges: readonly [number, number] }> = Object.freeze({ factor: 1.5, minGroup: 5, bandEdges: Object.freeze([300, 800] as const) });
/** The kinds of cause explainSpend lists for an overspent job, in the order it lists them. */
export const OVERSPEND_CAUSES = Object.freeze(['stage', 'spec-rounds', 'rework-rounds', 'gate-failures', 'fresh-passes', 'sloppy-work', 'brief-size', 'input'] as const);

// [low, high] when `edges` is an array of exactly two finite numbers in ascending order, else null. Never throws.
function bandEdgesOf(edges: unknown): [number, number] | null {
  try {
    if (!Array.isArray(edges) || edges.length !== 2) return null;
    const [low, high] = listOf(edges);
    return isFiniteNumber(low) && isFiniteNumber(high) && low < high ? [low, high] : null;
  } catch {
    return null;
  }
}

/** A job's size band by its changed lines. */
export type SizeBand = 'small' | 'medium' | 'large' | 'unsized';

/**
 * The size band of a job that changed `lines` lines: 'small' up to edges[0], 'medium' up to edges[1], else 'large';
 * 'unsized' when `lines` is not a finite number. Edges other than two ascending finite numbers are OVERSPEND.bandEdges.
 * Never throws.
 */
export function sizeBand(lines: unknown, edges?: unknown): SizeBand {
  if (!isFiniteNumber(lines)) return 'unsized';
  const [low, high] = bandEdgesOf(edges) ?? OVERSPEND.bandEdges;
  return lines <= low ? 'small' : lines <= high ? 'medium' : 'large';
}

// The rules explainSpend applies and the brief sizes it was given: each usable value of `opts`, else the default. An
// `opts` whose fields cannot be read gives every default.
function spendRules(opts: unknown): { rules: SpendRules; briefs: Record<string, unknown> | null } {
  const rules: SpendRules = { factor: OVERSPEND.factor, minGroup: OVERSPEND.minGroup, bandEdges: [...OVERSPEND.bandEdges] };
  try {
    if (!isPlain(opts)) return { rules, briefs: null };
    const { factor, minGroup, edges, briefBytes } = opts;
    return {
      rules: {
        factor: isFiniteNumber(factor) && factor > 0 ? factor : rules.factor,
        minGroup: countable(minGroup) ? minGroup : rules.minGroup,
        bandEdges: bandEdgesOf(edges) ?? rules.bandEdges,
      },
      briefs: isPlain(briefBytes) ? briefBytes : null,
    };
  } catch {
    return { rules, briefs: null };
  }
}

// The size in bytes of job `id`'s brief, or null when `briefs` has no usable own entry for it. Never throws.
function briefSize(briefs: Record<string, unknown> | null, id: string): number | null {
  try {
    const bytes = briefs !== null && Object.hasOwn(briefs, id) ? briefs[id] : null;
    return isLimit(bytes) ? bytes : null;
  } catch {
    return null;
  }
}

// What a snapshot holds of every job, judged or not.
interface SnapshotBase {
  id: string;
  type: unknown;
  stage: unknown;
}

// A job whose usage cannot be judged, and why.
interface UnjudgedSnapshot extends SnapshotBase {
  why: 'no-usage' | 'legacy' | 'unpriced';
}

// Everything explainSpend reads of a job whose usage can be judged.
interface JudgedSnapshot extends SnapshotBase {
  why: null;
  cost: number;
  band: SizeBand;
  stageCost: Map<string, number>;
  visits: Map<unknown, number>;
  passes: UsagePass[];
  specRound: number;
  rework: number;
  gateFailures: number;
  baseRounds: number;
  reviewerFails: Record<string, number>;
  reopenedRule: string | null;
  sloppy: SloppyTallyRow[];
  sloppyTotal: number;
  brief: number | null;
  inputTokens: number;
  cacheReadShare: number | null;
  maxContext: number | null;
  fresh: UsagePass[];
  continued: number;
}

type SpendSnapshot = UnjudgedSnapshot | JudgedSnapshot;

// Everything explainSpend needs of one job, with each field of the job read once, here; later steps read only this.
// `why` is set when the job's usage cannot be judged, and then nothing past it is computed. Throws when a field cannot be read.
function spendSnapshot(job: Record<string, unknown>, id: string, pricing: unknown, rules: SpendRules, briefs: Record<string, unknown> | null): SpendSnapshot {
  const { type, stage, usage, history, round, specRound, gateFailures, baseRounds, verdicts, reopened, sloppyWork, lastGate } = job;
  const records = listOf(usage).filter(isPlain);
  const snap = { id, type, stage };
  if (!records.length) return { ...snap, why: 'no-usage' };
  if (records.some((r) => r.source !== 'transcript')) return { ...snap, why: 'legacy' };
  const { total, byStage } = summarizeUsage(records, pricing);
  const cost = total.cost;
  if (cost === null || Object.keys(total.unpriced).length) return { ...snap, why: 'unpriced' };

  const count = (n: unknown): number => (isCount(n) ? n : 0);
  const visits = new Map<unknown, number>();
  for (const h of listOf(history).filter(isPlain)) visits.set(h.stage, (visits.get(h.stage) ?? 0) + 1);
  const reviewerFails: Record<string, number> = {};
  for (const roundVerdicts of isPlain(verdicts) ? Object.values(verdicts) : []) {
    if (!isPlain(roundVerdicts)) continue;
    for (const [name, v] of Object.entries(roundVerdicts)) if (isPlain(v) && v.verdict === 'fail') reviewerFails[name] = own(reviewerFails, name, () => 0) + 1;
  }
  const rule = isPlain(reopened) ? reopened.rule : null;
  const sloppy = sloppyTally({ sloppyWork });
  let cacheRead = 0;
  let inputTokens = 0;
  let maxContext: number | null = null;
  for (const r of records) {
    const read = tokenCount(r.cacheRead);
    cacheRead += read;
    inputTokens += tokenCount(r.input) + read + tokenCount(r.cacheWrite);
    const context = isPlain(r.slice) ? r.slice.lastContext : null;
    if (isLimit(context)) maxContext = Math.max(maxContext ?? 0, context);
  }
  const passes = usagePasses(records, pricing);
  const resumable = passes.filter((p) => isOneOf(RESUME_STAGES, p.stage));
  return {
    ...snap,
    why: null,
    cost,
    band: sizeBand(changedLines({ lastGate }), rules.bandEdges),
    stageCost: new Map(Object.entries(byStage).map(([name, b]): [string, number] => [name, b.cost ?? 0])),
    visits,
    passes,
    specRound: count(specRound),
    rework: Math.max(0, count(round) - 1),
    gateFailures: count(gateFailures),
    baseRounds: count(baseRounds),
    reviewerFails,
    reopenedRule: typeof rule === 'string' ? rule : null,
    sloppy,
    sloppyTotal: sloppy.reduce((n, row) => n + row.count, 0),
    brief: briefSize(briefs, id),
    inputTokens,
    cacheReadShare: inputTokens > 0 ? cacheRead / inputTokens : null,
    maxContext,
    fresh: resumable.filter((p) => p.kind === 'fresh'),
    continued: resumable.filter((p) => p.kind === 'continued').length,
  };
}

/** One cause of an overspent job, its number beside its group's median. */
export type SpendCause =
  | { kind: 'stage'; stage: string; cost: number; norm: number; excess: number; visits: number; passes: Record<PassKind, number> }
  | { kind: 'spec-rounds'; rounds: number; norm: number; extra: number }
  | { kind: 'rework-rounds'; rounds: number; norm: number; extra: number; reviewerFails: Record<string, number>; baseRounds: number; reopenedRule: string | null }
  | { kind: 'gate-failures'; failures: number; norm: number; extra: number }
  | { kind: 'fresh-passes'; fresh: number; continued: number; norm: number; freshCost: number }
  | { kind: 'sloppy-work'; total: number; norm: number; byKind: SloppyTallyRow[] }
  | { kind: 'brief-size'; bytes: number; norm: number }
  | { kind: 'input'; inputTokens: number; norm: number; cacheReadShare: number | null; normShare: number | null; maxContext: number | null };

const passKinds = (passes: readonly UsagePass[]): Record<PassKind, number> => {
  const of = (kind: PassKind): number => passes.filter((p) => p.kind === kind).length;
  return { first: of('first'), fresh: of('fresh'), continued: of('continued') };
};
const causeKey = (cause: SpendCause): string => (cause.kind === 'stage' ? `stage:${cause.stage}` : cause.kind);

// The causes of overspent job `s`, each of its numbers beside the median of its group's `members`, in OVERSPEND_CAUSES
// order: stage causes first, the largest excess first and a tie by stage name. `members` is never empty.
function spendCauses(s: JudgedSnapshot, members: readonly JudgedSnapshot[]): SpendCause[] {
  const norm = (value: (m: JudgedSnapshot) => number): number => medianOf(members.map(value)) ?? 0;
  const causes: SpendCause[] = [...s.stageCost]
    .map(([stage, cost]) => {
      const median = norm((m) => m.stageCost.get(stage) ?? 0);
      const passes = passKinds(s.passes.filter((p) => p.stage === stage));
      return { kind: 'stage' as const, stage, cost, norm: median, excess: cost - median, visits: s.visits.get(stage) ?? 0, passes };
    })
    .filter((c) => c.cost > c.norm)
    .sort((a, b) => b.excess - a.excess || byCodeUnit(a.stage, b.stage));
  const specNorm = norm((m) => m.specRound);
  if (s.specRound - specNorm >= 1) causes.push({ kind: 'spec-rounds', rounds: s.specRound, norm: specNorm, extra: s.specRound - specNorm });
  const reworkNorm = norm((m) => m.rework);
  if (s.rework - reworkNorm >= 1) {
    causes.push({ kind: 'rework-rounds', rounds: s.rework, norm: reworkNorm, extra: s.rework - reworkNorm, reviewerFails: s.reviewerFails, baseRounds: s.baseRounds, reopenedRule: s.reopenedRule });
  }
  const gateNorm = norm((m) => m.gateFailures);
  if (s.gateFailures - gateNorm >= 1) causes.push({ kind: 'gate-failures', failures: s.gateFailures, norm: gateNorm, extra: s.gateFailures - gateNorm });
  const freshNorm = norm((m) => m.fresh.length);
  if (s.fresh.length - freshNorm >= 1) {
    causes.push({ kind: 'fresh-passes', fresh: s.fresh.length, continued: s.continued, norm: freshNorm, freshCost: s.fresh.reduce((sum, p) => sum + (p.cost ?? 0), 0) });
  }
  const sloppyNorm = norm((m) => m.sloppyTotal);
  if (s.sloppyTotal - sloppyNorm >= 1) causes.push({ kind: 'sloppy-work', total: s.sloppyTotal, norm: sloppyNorm, byKind: s.sloppy });
  const briefNorm = medianOf(members.flatMap((m) => (m.brief === null ? [] : [m.brief])));
  if (s.brief !== null && briefNorm !== null && s.brief > briefNorm) causes.push({ kind: 'brief-size', bytes: s.brief, norm: briefNorm });
  const inputNorm = norm((m) => m.inputTokens);
  if (s.inputTokens > inputNorm) {
    const normShare = medianOf(members.flatMap((m) => (m.cacheReadShare === null ? [] : [m.cacheReadShare])));
    causes.push({ kind: 'input', inputTokens: s.inputTokens, norm: inputNorm, cacheReadShare: s.cacheReadShare, normShare, maxContext: s.maxContext });
  }
  return causes;
}

/** The group a job's cost is judged against. */
export interface SpendGroup {
  type: string;
  band: SizeBand;
  fallback: boolean;
  jobs: number;
}

// The fields every verdict has, whatever its status.
interface VerdictFields {
  finished: boolean;
  triggers: string[];
  cost: number | null;
  group: SpendGroup | null;
  median: number | null;
  threshold: number | null;
  excess: number | null;
  causes: SpendCause[];
}

/** One job's spend verdict: not judged, judged with no norm, within its norm, or overspent; and why. */
export type SpendVerdict = (
  | { status: 'not-judged'; why: UnjudgedSnapshot['why'] }
  | { status: 'no-norm'; why: 'no-type' | 'too-few' }
  | { status: 'within' | 'overspent'; why: null }
) & VerdictFields;

// One job's verdict against the `pool` of merged jobs that can be judged.
function spendVerdict(s: SpendSnapshot, pool: readonly JudgedSnapshot[], rules: SpendRules): SpendVerdict {
  const v: VerdictFields = { finished: isOneOf(TERMINAL, s.stage), triggers: [], cost: null, group: null, median: null, threshold: null, excess: null, causes: [] };
  if (s.why !== null) return { status: 'not-judged', why: s.why, ...v };
  v.cost = s.cost;
  if (typeof s.type !== 'string' || !s.type) return { status: 'no-norm', why: 'no-type', ...v };
  const sameType = pool.filter((m) => m !== s && m.type === s.type);
  const sameBand = sameType.filter((m) => m.band === s.band);
  const fallback = sameBand.length < rules.minGroup;
  const members = fallback ? sameType : sameBand;
  v.group = { type: s.type, band: s.band, fallback, jobs: members.length };
  const median = medianOf(members.map((m) => m.cost));
  if (members.length < rules.minGroup || median === null) return { status: 'no-norm', why: 'too-few', ...v };
  v.median = median;
  const threshold = rules.factor * median;
  v.threshold = threshold;
  if (!(s.cost > threshold)) return { status: 'within', why: null, ...v };
  return { status: 'overspent', why: null, ...v, triggers: ['norm'], excess: s.cost - median, causes: spendCauses(s, members) };
}

/** A finished overspent job in explainSpend's list. */
export interface OverspentJob {
  id: string;
  cost: number;
  median: number;
  excess: number;
  group: SpendGroup;
  causes: string[];
}

/** One cause ranked across the overspent jobs. */
export interface RankedCause {
  cause: string;
  jobs: number;
  excessCost: number;
}

/** explainSpend's answer. */
export interface SpendReport {
  rules: SpendRules;
  byJob: Record<string, SpendVerdict>;
  judged: number;
  notJudged: Record<UnjudgedSnapshot['why'], number>;
  noNorm: Record<'no-type' | 'too-few', number>;
  overspent: OverspentJob[];
  ranked: RankedCause[];
}

const emptySpendReport = (rules: SpendRules): SpendReport => ({ rules, byJob: {}, judged: 0, notJudged: { 'no-usage': 0, legacy: 0, unpriced: 0 }, noNorm: { 'no-type': 0, 'too-few': 0 }, overspent: [], ranked: [] });

/**
 * Whether each job cost more than it should, and why. A job is judged when its usage is all transcript records, fully
 * priced; it then has a norm when it has a type and at least OVERSPEND.minGroup merged jobs like it (same type and size
 * band, else same type), and is overspent above OVERSPEND.factor times their median cost, with its causes. Returns
 * { rules, byJob, judged, notJudged, noNorm, overspent, ranked }: overspent lists the finished overspent jobs, and ranked
 * each of their causes with the number of those jobs and their whole excess (which does not add up across causes).
 * `opts` may override factor, minGroup and edges, and gives `briefBytes` by job id. Never throws: anything unreadable
 * gives the empty report, and one job that cannot be read is left out.
 */
export function explainSpend(jobs: unknown, pricing: unknown, opts?: unknown): SpendReport {
  const { rules, briefs } = spendRules(opts);
  try {
    const snaps: SpendSnapshot[] = [];
    const seen = new Set<string>();
    for (const job of listOf(jobs)) {
      if (!isPlain(job)) continue;
      try {
        const id = job.id;
        if (typeof id !== 'string' || !id || seen.has(id)) continue;
        seen.add(id);
        snaps.push(spendSnapshot(job, id, pricing, rules, briefs));
      } catch {
        // A job whose fields cannot be read is left out of every verdict and pool.
      }
    }
    const pool = snaps.filter((s): s is JudgedSnapshot => s.why === null && typeof s.type === 'string' && s.type !== '' && s.stage === 'merged');
    const report = emptySpendReport(rules);
    for (const s of snaps) {
      const v = own(report.byJob, s.id, () => spendVerdict(s, pool, rules));
      if (v.status === 'not-judged') report.notJudged[v.why] += 1;
      else if (v.status === 'no-norm') report.noNorm[v.why] += 1;
      else report.judged += 1;
      // An overspent verdict always has its cost, median, excess and group.
      if (v.status === 'overspent' && v.finished && v.cost !== null && v.median !== null && v.excess !== null && v.group !== null) {
        report.overspent.push({ id: s.id, cost: v.cost, median: v.median, excess: v.excess, group: { ...v.group }, causes: v.causes.map(causeKey) });
      }
    }
    report.overspent.sort((a, b) => b.excess - a.excess || byCodeUnit(a.id, b.id));
    const ranked = new Map<string, RankedCause>();
    for (const o of report.overspent) {
      for (const cause of o.causes) {
        let row = ranked.get(cause);
        if (!row) { row = { cause, jobs: 0, excessCost: 0 }; ranked.set(cause, row); }
        row.jobs += 1;
        row.excessCost += o.excess;
      }
    }
    report.ranked = [...ranked.values()].sort((a, b) => b.jobs - a.jobs || b.excessCost - a.excessCost || byCodeUnit(a.cause, b.cause));
    return report;
  } catch {
    return emptySpendReport(rules);
  }
}
