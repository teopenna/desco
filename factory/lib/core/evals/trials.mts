// Part of factory/lib/core.mts: the evals area (#576), whose public names evals/index.mts lists. Model trials: whether a candidate run keeps the quality of a baseline run for one agent.
// Callers import from core.mts, not from here.
import { byCodeUnit, countable, dig, isPlain, isWhole, lookup, own } from '../values.mts';
import { oneLine } from '../markdown.mts';
import { caseIn, isEvalRun, summarizeEvalRun } from './runs.mts';
import { isSafeInt } from './shared.mts';
import type { EvalRunFile } from './runs.mts';

// ---------------------------------------------------------------- model trials (#159)

/** The fewest and the most attempts per case a run may have to be one side of a model trial; `start` enforces the most. */
export const EVAL_MIN_ATTEMPTS = 3;
export const EVAL_MAX_ATTEMPTS = 10;
/** Each model slot (a dotted path of `models`) and the agents it drives; `'reviewers'` means every factory-reviewer-* agent. */
export const MODEL_SLOTS = Object.freeze({
  intake: Object.freeze(['factory-intake']),
  decompose: Object.freeze(['factory-decompose']),
  design: Object.freeze(['factory-design']),
  spec: Object.freeze(['factory-spec', 'factory-acceptance']),
  grill: Object.freeze(['factory-grill']),
  builder: Object.freeze(['factory-builder']),
  approver: Object.freeze(['factory-approver', 'factory-retro']),
  'reviewer.low': 'reviewers',
  'reviewer.medium': 'reviewers',
  'reviewer.high': 'reviewers',
});
/** A model slot: a key of MODEL_SLOTS. */
export type ModelSlot = keyof typeof MODEL_SLOTS;
export const isModelSlot = (slot: string): slot is ModelSlot => Object.hasOwn(MODEL_SLOTS, slot);
const isValidCount = (n: unknown): n is number => isSafeInt(n) && n >= 1 && n <= EVAL_MAX_ATTEMPTS;
const isTrialCount = (n: unknown): n is number => isSafeInt(n) && n >= EVAL_MIN_ATTEMPTS && n <= EVAL_MAX_ATTEMPTS;
export const TRIAL_SIDES = ['baseline', 'candidate'] as const;

/** One run's numbers for one agent in a model trial. */
export interface TrialNumbers {
  caught: number;
  expected: number;
  falseAlarms: number;
  cleanAttempts: number;
  verdictsRight: number;
  verdicts: number;
  unreadable: number;
  caughtByKey: Record<string, number>;
}

/** One side of a model trial: the run's name, the model it was started with, and its numbers for the agent. */
export interface TrialSide {
  run: string;
  model: string | null;
  numbers: TrialNumbers;
}

/** What evalKeepsQuality gives: the outcome and why, the cases both runs share, and each side's numbers. */
export type TrialResult = {
  reasons: string[];
  cases: string[];
  planted: number;
  clean: number;
  attemptsPerCase: number | null;
} & (
  | { outcome: 'not-comparable'; baseline: TrialSide | null; candidate: TrialSide | null }
  | { outcome: 'keeps' | 'loses'; baseline: TrialSide; candidate: TrialSide }
);

/** A counted attempt: a plain record with its case id and a whole k from 1. */
type CountedAttempt = Record<string, unknown> & { case: string; k: number };

/** The ids of a run's cases whose entry is a plain object with this agent, in code-unit order. */
const casesOfAgent = (r: EvalRunFile, agent: unknown): string[] => Object.keys(r.cases).filter((id) => isPlain(r.cases[id]) && caseIn(r.cases, id).agent === agent).sort(byCodeUnit);

/** One readable run's numbers for one agent: summarizeEvalRun over its cases and the attempts within its attemptsPerCase. */
function trialNumbers(r: EvalRunFile, agent: unknown): TrialNumbers {
  const ids = casesOfAgent(r, agent);
  const cases: Record<string, unknown> = {};
  for (const id of ids) own(cases, id, () => r.cases[id]);
  const n = r.attemptsPerCase;
  const attempts = isValidCount(n) ? r.attempts.filter((a) => isPlain(a) && isWhole(a.k) && a.k >= 1 && a.k <= n) : r.attempts;
  const s = summarizeEvalRun({ cases, attempts });
  const caughtByKey: Record<string, number> = {};
  for (const id of ids) {
    const numbers = lookup(s.byCase, id);
    if (caseIn(cases, id).kind !== 'planted' || !numbers) continue;
    const caught = numbers.caught;
    for (const key of Object.keys(caught)) own(caughtByKey, `${id}/${key}`, () => caught[key] ?? 0);
  }
  const { caught, expected, falseAlarms, cleanAttempts, verdictsRight, verdicts, unreadable } = s;
  return { caught, expected, falseAlarms, cleanAttempts, verdictsRight, verdicts, unreadable, caughtByKey };
}

/** A run's counted attempts: the first record of each common case and k (k within a valid attemptsPerCase), when it is
 * scored or unreadable, ordered by case, then k. */
function countedAttempts(r: EvalRunFile, common: readonly string[]): CountedAttempt[] {
  const cap = isValidCount(r.attemptsPerCase) ? r.attemptsPerCase : Infinity;
  const seen = new Set<string>();
  const out: CountedAttempt[] = [];
  const inRange = (a: unknown): a is CountedAttempt => isPlain(a) && typeof a.case === 'string' && common.includes(a.case) && countable(a.k) && a.k <= cap;
  for (const a of r.attempts) {
    if (!inRange(a)) continue;
    const once = JSON.stringify([a.case, a.k]);
    if (seen.has(once)) continue;
    seen.add(once);
    if (a.status === 'scored' || a.status === 'unreadable') out.push(a);
  }
  return out.sort((x, y) => byCodeUnit(x.case, y.case) || x.k - y.k);
}

/** Why two readable runs cannot make a model trial of `agent`: AC6 rules 2 to 7 of #159, in order. */
function trialProblems(runs: readonly [EvalRunFile, EvalRunFile], agent: unknown, common: readonly string[]): string[] {
  const reasons: string[] = [];
  const [b] = runs;
  const started = runs.map((r) => typeof r.model === 'string' && r.model !== '');
  runs.forEach((r, i) => { if (!started[i]) reasons.push(`the ${TRIAL_SIDES[i]} run was not started with --model`); });
  const [bm, cm] = [runs[0].model, runs[1].model];
  if (typeof bm === 'string' && bm !== '' && typeof cm === 'string' && cm !== '') {
    const [bl, cl] = [bm.toLowerCase(), cm.toLowerCase()];
    if (bl.includes(cl) || cl.includes(bl)) reasons.push(`both runs are on model ${oneLine(bm)}`);
  }
  const of = runs.map((r) => casesOfAgent(r, agent));
  const [ofB, ofC] = [of[0] ?? [], of[1] ?? []];
  for (const id of [...new Set([...ofB, ...ofC])].sort(byCodeUnit)) {
    const inRun = [ofB.includes(id), ofC.includes(id)];
    if (!inRun[0] || !inRun[1]) reasons.push(`case ${oneLine(id)} is in the ${TRIAL_SIDES[inRun[0] ? 0 : 1]} only`);
    else if (!common.includes(id)) reasons.push(`case ${oneLine(id)} differs between the runs`);
  }
  if (!common.some((id) => caseIn(b.cases, id).kind === 'planted')) reasons.push('the agent has no planted case in both runs');
  if (!common.some((id) => caseIn(b.cases, id).kind === 'clean')) reasons.push('the agent has no clean case in both runs');
  runs.forEach((r, i) => {
    const n = r.attemptsPerCase;
    if (!(isSafeInt(n) && n >= EVAL_MIN_ATTEMPTS)) reasons.push(`the ${TRIAL_SIDES[i]} run does not have ${EVAL_MIN_ATTEMPTS} or more attempts per case`);
    else if (n > EVAL_MAX_ATTEMPTS) reasons.push(`the ${TRIAL_SIDES[i]} run has more than ${EVAL_MAX_ATTEMPTS} attempts per case`);
  });
  if (isTrialCount(runs[0].attemptsPerCase) && isTrialCount(runs[1].attemptsPerCase) && runs[0].attemptsPerCase !== runs[1].attemptsPerCase) reasons.push('the runs have different numbers of attempts per case');
  const counted = runs.map((r) => countedAttempts(r, common));
  runs.forEach((r, i) => {
    const n = r.attemptsPerCase;
    if (!isValidCount(n)) return;
    const have = new Set((counted[i] ?? []).map((a) => JSON.stringify([a.case, a.k])));
    for (const id of common) {
      for (let k = 1; k <= n; k++) if (!have.has(JSON.stringify([id, k]))) reasons.push(`attempt ${oneLine(id)}.${k} in the ${TRIAL_SIDES[i]} is not scored or unreadable`);
    }
  });
  const all = counted.flat();
  const differs = (list: readonly CountedAttempt[], field: string): boolean => list.some((a) => typeof dig(a.identity, field) !== 'string') || new Set(list.map((a) => dig(a.identity, field))).size > 1;
  if (differs(all, 'agentHash')) reasons.push('the agent file differs between the runs or is not recorded');
  if (differs(all, 'overlayHash')) reasons.push('the overlay differs between the runs or is not recorded');
  if (differs(all, 'cli')) reasons.push('the command-line tool differs between the runs or is not recorded');
  for (const id of common) if (differs(all.filter((a) => a.case === id), 'briefHash')) reasons.push(`the brief of case ${oneLine(id)} differs between the runs or is not recorded`);
  runs.forEach((r, i) => {
    const model = r.model;
    if (typeof model !== 'string') return;
    for (const a of counted[i] ?? []) {
      const m = dig(a.identity, 'model');
      if (typeof m === 'string' && m !== 'unknown' && !m.toLowerCase().includes(model.toLowerCase())) reasons.push(`attempt ${oneLine(a.case)}.${a.k} in the ${TRIAL_SIDES[i]} ran on another model`);
    }
  });
  return reasons;
}

/** Does a candidate eval run keep the quality of a baseline run for one agent? A model trial (#159): `not-comparable`
 * unless the runs were started on two models over the same cases with 3 to 10 scored attempts each and the same agent
 * file, overlay, command-line tool and briefs; otherwise `keeps` when the candidate catches every expected key at least
 * as often, raises no more false alarms, gets no fewer verdicts right and has no more unreadable attempts. Never throws. */
export function evalKeepsQuality(baseline: unknown, candidate: unknown, agent: unknown): TrialResult {
  const blank = { cases: [], planted: 0, clean: 0, attemptsPerCase: null, baseline: null, candidate: null };
  try {
    const sideOf = (r: unknown): TrialSide | null => (isEvalRun(r) ? { run: r.run, model: typeof r.model === 'string' ? r.model : null, numbers: trialNumbers(r, agent) } : null);
    const bs = sideOf(baseline);
    const cs = sideOf(candidate);
    const sides = { baseline: bs, candidate: cs };
    // A side is null exactly when its run is not readable; the isEvalRun tests only tell the type checker so.
    if (!bs || !cs || !isEvalRun(baseline) || !isEvalRun(candidate)) {
      return { outcome: 'not-comparable', reasons: TRIAL_SIDES.filter((_, i) => ![bs, cs][i]).map((side) => `the ${side} run is not readable`), ...blank, ...sides };
    }
    const [b, c] = [baseline, candidate];
    const theirs = casesOfAgent(c, agent);
    const common = casesOfAgent(b, agent).filter((id) => {
      const [x, y] = [caseIn(b.cases, id), caseIn(c.cases, id)];
      return theirs.includes(id) && typeof x.hash === 'string' && x.hash === y.hash && x.kind === y.kind;
    });
    const n = isValidCount(b.attemptsPerCase) && b.attemptsPerCase === c.attemptsPerCase ? b.attemptsPerCase : null;
    const shape = {
      cases: common, planted: common.filter((id) => caseIn(b.cases, id).kind === 'planted').length, clean: common.filter((id) => caseIn(b.cases, id).kind === 'clean').length,
      attemptsPerCase: n,
    };
    const problems = trialProblems([b, c], agent, common);
    if (problems.length) return { outcome: 'not-comparable', reasons: problems, ...shape, ...sides };
    const [x, y] = [bs.numbers, cs.numbers];
    const reasons: string[] = [];
    for (const [key, had] of Object.entries(x.caughtByKey)) {
      const got = lookup(y.caughtByKey, key) ?? 0;
      if (got < had) reasons.push(`caught ${oneLine(key)} in ${got} of ${String(n)} attempts, the baseline in ${had}`);
    }
    if (y.falseAlarms > x.falseAlarms) reasons.push(`raised ${y.falseAlarms} false alarm(s), the baseline ${x.falseAlarms}`);
    if (y.verdictsRight < x.verdictsRight) reasons.push(`got ${y.verdictsRight} verdict(s) right, the baseline ${x.verdictsRight}`);
    if (y.unreadable > x.unreadable) reasons.push(`had ${y.unreadable} unreadable attempt(s), the baseline ${x.unreadable}`);
    return { outcome: reasons.length ? 'loses' : 'keeps', reasons, ...shape, baseline: bs, candidate: cs };
  } catch {
    return { outcome: 'not-comparable', reasons: ['the runs could not be read'], ...blank };
  }
}
