// Part of factory/lib/core.mts: the evals area (#576), whose public names evals/index.mts lists. Eval run files: their numbers by attempt, case and agent, and two runs side by side.
// Callers import from core.mts, not from here.
import { byCodeUnit, dig, isCount, isPlain, lookup, own } from '../values.mts';
import { listOf } from './shared.mts';

/** Adds each count of `counts` to the same field of `into`. */
function addCounts<K extends string>(into: Record<NoInfer<K>, number>, counts: Readonly<Record<K, number>>): void {
  for (const key in counts) if (Object.hasOwn(counts, key)) into[key] += counts[key];
}

/** An eval run file as compareEvalRuns, renderEvalResults and evalKeepsQuality read it: format 1, a run name, cases and attempts. */
export type EvalRunFile = Record<string, unknown> & { format: 1; run: string; cases: Record<string, unknown>; attempts: unknown[] };
export const isEvalRun = (r: unknown): r is EvalRunFile => isPlain(r) && r.format === 1 && typeof r.run === 'string' && isPlain(r.cases) && Array.isArray(r.attempts);

/** A run's entry for a case id it holds as a plain object (every caller passes such an id); {} otherwise. */
export const caseIn = (cases: Record<string, unknown>, id: string): Record<string, unknown> => { const c = cases[id]; return isPlain(c) ? c : {}; };

/** An eval run's totals, as summarizeEvalRun counts them. */
export interface EvalTotals {
  caught: number;
  expected: number;
  falseAlarms: number;
  cleanAttempts: number;
  verdictsRight: number;
  verdicts: number;
  scored: number;
  unreadable: number;
  unprepared: number;
  notRun: number;
}

/** The expected findings caught on the attempts of one number `k` (any value a run file holds there). */
export interface EvalAttemptNumbers {
  k: unknown;
  caught: number;
  expected: number;
  falseAlarms: number;
}

/** One case's numbers in a run: how often each expected key was caught. */
export interface EvalCaseNumbers {
  attempts: number;
  caught: Record<string, number>;
  falseAlarms: number;
  verdictsRight: number;
  unreadable: number;
}

/** One agent's numbers in a run. */
export interface EvalAgentNumbers {
  attempts: number;
  caught: number;
  expected: number;
  falseAlarms: number;
  cleanAttempts: number;
  verdictsRight: number;
  unreadable: number;
}

/** What summarizeEvalRun gives: the totals, and the numbers by attempt, case and agent. */
export interface EvalRunSummary extends EvalTotals {
  byAttempt: EvalAttemptNumbers[];
  byCase: Record<string, EvalCaseNumbers>;
  byAgent: Record<string, EvalAgentNumbers>;
}

/** An eval run's numbers from `{ cases, attempts }`: totals, `byAttempt`, `byCase` and `byAgent`. An attempt counts when
 * `scored` or `unreadable`; one for an unknown case, or a repeat of a case and `k`, is skipped. Never throws. */
export function summarizeEvalRun(input: unknown): EvalRunSummary {
  const totals = (): EvalTotals => ({ caught: 0, expected: 0, falseAlarms: 0, cleanAttempts: 0, verdictsRight: 0, verdicts: 0, scored: 0, unreadable: 0, unprepared: 0, notRun: 0 });
  try {
    const givenCases = isPlain(input) ? input.cases : undefined;
    const cases: Record<string, unknown> = isPlain(givenCases) ? givenCases : {};
    const attempts = isPlain(input) ? listOf(input.attempts) : [];
    const out = totals();
    const byK = new Map<unknown, EvalAttemptNumbers>();
    const byCase: Record<string, EvalCaseNumbers> = {};
    const byAgent: Record<string, EvalAgentNumbers> = {};
    const ids = Object.keys(cases).filter((id) => isPlain(cases[id])).sort(byCodeUnit);
    const keysOf = (id: string): string[] => listOf(caseIn(cases, id).expected).filter((k): k is string => typeof k === 'string');
    for (const agent of [...new Set(ids.map((id) => String(caseIn(cases, id).agent)))].sort(byCodeUnit)) {
      own(byAgent, agent, () => ({ attempts: 0, caught: 0, expected: 0, falseAlarms: 0, cleanAttempts: 0, verdictsRight: 0, unreadable: 0 }));
    }
    for (const id of ids) {
      const caught: Record<string, number> = {};
      for (const key of keysOf(id)) own(caught, key, () => 0);
      own(byCase, id, () => ({ attempts: 0, caught, falseAlarms: 0, verdictsRight: 0, unreadable: 0 }));
    }
    const seen = new Set<string>();
    for (const a of attempts) {
      const row = isPlain(a) ? lookup(byCase, a.case) : undefined;
      if (!isPlain(a) || typeof a.case !== 'string' || !row) continue;
      const once = JSON.stringify([a.case, a.k ?? null]);
      if (seen.has(once)) continue;
      seen.add(once);
      if (a.status === 'unprepared' || a.status === 'not-run') out[a.status === 'unprepared' ? 'unprepared' : 'notRun']++;
      if (a.status !== 'scored' && a.status !== 'unreadable') continue;
      const c = caseIn(cases, a.case);
      const keys = keysOf(a.case);
      const hits = keys.filter((k) => Array.isArray(a.caught) && a.caught.includes(k));
      const right = isPlain(a.verdict) && a.verdict.right === true ? 1 : 0;
      const alarms = isCount(a.falseAlarms) && a.falseAlarms > 0 ? a.falseAlarms : 0;
      const clean = c.kind === 'clean' ? 1 : 0;
      const unread = a.status === 'unreadable' ? 1 : 0;
      const found = { caught: hits.length, expected: keys.length, falseAlarms: alarms };
      let byAttempt = byK.get(a.k);
      if (!byAttempt) { byAttempt = { k: a.k, caught: 0, expected: 0, falseAlarms: 0 }; byK.set(a.k, byAttempt); }
      addCounts(byAttempt, found);
      addCounts(out, { ...found, cleanAttempts: clean, verdictsRight: right, verdicts: 1, scored: 1 - unread, unreadable: unread });
      addCounts(row, { attempts: 1, falseAlarms: alarms, verdictsRight: right, unreadable: unread });
      // Every hit is a key keysOf gave when byCase was built, so the entry is there.
      for (const k of hits) row.caught[k] = (row.caught[k] ?? 0) + 1;
      const agentRow = lookup(byAgent, String(c.agent));
      if (agentRow) addCounts(agentRow, { ...found, attempts: 1, cleanAttempts: clean, verdictsRight: right, unreadable: unread });
    }
    return { ...out, byAttempt: [...byK.values()].sort((x, y) => Number(x.k) - Number(y.k)), byCase, byAgent };
  } catch {
    return { ...totals(), byAttempt: [], byCase: {}, byAgent: {} };
  }
}

/** The tokens a run's recorded attempts spent: `{ total, attempts }`. */
export interface EvalTokens {
  total: number;
  attempts: number;
}

/** One run's totals in a comparison, with its run name. */
export type EvalSideTotals = EvalTotals & { run: string };

/** What compareEvalRuns gives: whether the runs compare, why not, and the numbers of each agent and of each run. */
export interface EvalComparison {
  comparable: boolean;
  reasons: string[];
  rows: { agent: string; before: EvalAgentNumbers | null; after: EvalAgentNumbers | null }[];
  totals: { before: EvalSideTotals | null; after: EvalSideTotals | null };
  lessons?: { before: 'on' | 'off'; after: 'on' | 'off' };
  tokens?: { before: EvalTokens; after: EvalTokens };
}

/** Two eval run files side by side, numbers recomputed with summarizeEvalRun. Each side of `totals` also carries its
 * `run` name, for the heading renderEvalComparison writes. Never throws. */
export function compareEvalRuns(before: unknown, after: unknown): EvalComparison {
  const unreadable = (side: string): EvalComparison => ({ comparable: false, reasons: [`the ${side} run is not readable`], rows: [], totals: { before: null, after: null } });
  try {
    if (!isEvalRun(before)) return unreadable('before');
    if (!isEvalRun(after)) return unreadable('after');
    const reasons: string[] = [];
    const hashOf = (r: EvalRunFile, id: string): unknown => { const c = r.cases[id]; return isPlain(c) ? c.hash : undefined; };
    for (const id of [...new Set([...Object.keys(before.cases), ...Object.keys(after.cases)])].sort(byCodeUnit)) {
      const inBoth = [before, after].map((r) => Object.hasOwn(r.cases, id));
      if (!inBoth[0] || !inBoth[1]) reasons.push(`case ${id} is in ${(inBoth[0] ? before : after).run} only`);
      else if (hashOf(before, id) !== hashOf(after, id)) reasons.push(`case ${id} changed between the runs`);
    }
    for (const r of [before, after]) if (r.attemptsPerCase === 1) reasons.push(`${r.run} has 1 attempt per case, so its spread is unknown`);
    const b = summarizeEvalRun({ cases: before.cases, attempts: before.attempts });
    const a = summarizeEvalRun({ cases: after.cases, attempts: after.attempts });
    const side = (s: EvalRunSummary, agent: string): EvalAgentNumbers | null => lookup(s.byAgent, agent) ?? null;
    const rows = [...new Set([...Object.keys(b.byAgent), ...Object.keys(a.byAgent)])].sort(byCodeUnit).map((agent) => ({ agent, before: side(b, agent), after: side(a, agent) }));
    const total = (s: EvalRunSummary, run: string): EvalSideTotals => { const { byAttempt, byCase, byAgent, ...t } = s; return { run, ...t }; };
    // What the briefs carried and what the attempts spent (#489), so a lessons-on run can be set against a lessons-off one.
    const lessons = { before: before.lessons === 'off' ? 'off' as const : 'on' as const, after: after.lessons === 'off' ? 'off' as const : 'on' as const };
    return { comparable: !reasons.length, reasons, rows, totals: { before: total(b, before.run), after: total(a, after.run) }, lessons, tokens: { before: evalTokens(before), after: evalTokens(after) } };
  } catch {
    return unreadable('before');
  }
}

/** The tokens an eval run's recorded attempts spent: `{ total, attempts }`, over the attempts whose tokens.total is a whole number. */
function evalTokens(run: EvalRunFile): EvalTokens {
  let total = 0;
  let attempts = 0;
  for (const a of run.attempts) {
    const t = dig(a, 'tokens', 'total');
    if (isCount(t)) { total += t; attempts++; }
  }
  return { total, attempts };
}
