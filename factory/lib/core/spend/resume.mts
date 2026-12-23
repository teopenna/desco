// Part of factory/lib/core.mts: the spend area (#574), whose public names spend/index.mts lists.
// Continuing an earlier agent run, and the first, fresh and continued passes it makes.
// Callers import from core.mts, not from here.
import { DEFAULT_CONFIG } from '../config/index.mts';
import { isObject, isOneOf, isPlain, timeOf } from '../values.mts';
import { isFiniteNumber, listOf } from './shared.mts';
import { TRANSCRIPT_ID, addToBucket, usageBucket } from './usage.mts';
import type { UsageBucket } from './usage.mts';

// ---------------------------------------------------------------- continuing a run, and passes

/** The stages whose earlier agent run NEXT: may name to continue: their author's context is what a revision needs. */
export const RESUME_STAGES = ['spec', 'build'] as const;
/** A stage whose earlier run may be continued. */
export type ResumeStage = typeof RESUME_STAGES[number];
/** Why resumeDecision gives a fresh agent, in the order its rules are applied. */
export const RESUME_FALLBACKS = ['off', 'stage', 'no-run', 'retry', 'base-moved', 'idle', 'size-unknown', 'too-large'] as const;
/** Why resumeDecision gives a fresh agent. */
export type ResumeFallback = typeof RESUME_FALLBACKS[number];
/** The text NEXT: shows after `(fresh: ` for each fallback, or null when a fresh agent needs no explaining. */
export const RESUME_REASON_TEXT: Readonly<Record<ResumeFallback, string | null>> = Object.freeze({
  off: null,
  stage: null,
  'no-run': null,
  retry: 'the last run of this stage was in this visit, so this is a retry',
  'base-moved': 'the base branch moved since the last run',
  idle: 'the last run ended more than resume.maxIdleMinutes ago, so its cache has likely expired',
  'size-unknown': "the last run's context size was not recorded",
  'too-large': "the last run's context is larger than resume.maxContextTokens",
});

export const isLimit = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;

/** resumeDecision's answer: continue that run, or delegate fresh and why. */
export type ResumeDecision =
  | { resume: true; agent: string; session: string; contextTokens: number; idleMs: number }
  | { resume: false; reason: ResumeFallback };

/**
 * Whether the orchestrator should continue the agent run that did the previous round of `stage`, or delegate fresh.
 * Gives { resume: true, agent, session, contextTokens, idleMs } or { resume: false, reason } with a RESUME_FALLBACKS
 * reason; the rules are applied in that order and the first that matches decides. `opts` is { now, config }, config
 * defaulting to DEFAULT_CONFIG.resume. Never throws: a read that throws gives 'no-run'.
 */
export function resumeDecision(job: unknown, stage: unknown, opts: unknown): ResumeDecision {
  const fresh = (reason: ResumeFallback): ResumeDecision => ({ resume: false, reason });
  try {
    if (!isPlain(opts)) return fresh('off');
    const now = typeof opts.now === 'number' ? opts.now : timeOf(opts.now);
    const config: unknown = opts.config === undefined ? DEFAULT_CONFIG.resume : opts.config;
    if (!Number.isFinite(now) || !isPlain(config) || config.enabled !== true) return fresh('off');
    const { maxIdleMinutes, maxContextTokens } = config;
    if (!isLimit(maxIdleMinutes) || !isLimit(maxContextTokens)) return fresh('off');
    if (!isOneOf(RESUME_STAGES, stage)) return fresh('stage');
    // The candidate: the newest transcript run of this stage, a tie going to the later record.
    const j = isPlain(job) ? job : null;
    let slice: Record<string, unknown> | null = null;
    let lastAt = NaN;
    for (const r of j !== null ? listOf(j.usage) : []) {
      if (!isPlain(r) || r.source !== 'transcript' || r.stage !== stage || !isPlain(r.slice)) continue;
      const at = timeOf(r.slice.lastAt);
      if (!Number.isNaN(at) && (slice === null || at >= lastAt)) [slice, lastAt] = [r.slice, at];
    }
    const agent = slice?.agent;
    const session = slice?.session;
    if (j === null || slice === null || typeof agent !== 'string' || !TRANSCRIPT_ID.test(agent) || typeof session !== 'string' || !TRANSCRIPT_ID.test(session)) return fresh('no-run');
    // A gate failure does not bump job.round, so the start of the current visit is what tells a revision from a retry.
    const visits = listOf(j.history).filter((h) => isPlain(h) && h.stage === stage);
    const lastVisit = visits.at(-1);
    const visitStart = isPlain(lastVisit) ? timeOf(lastVisit.at) : NaN;
    if (Number.isNaN(visitStart) || lastAt >= visitStart || lastAt > now) return fresh('retry');
    const reopened = j.reopened;
    if (stage === 'build' && isPlain(reopened) && reopened.round === j.round && typeof reopened.rule === 'string' && reopened.rule.startsWith('base-')) return fresh('base-moved');
    const idleMs = now - lastAt;
    if (idleMs > maxIdleMinutes * 60000) return fresh('idle');
    const context = slice.lastContext;
    if (!isLimit(context)) return fresh('size-unknown');
    if (context > maxContextTokens) return fresh('too-large');
    return { resume: true, agent, session, contextTokens: context, idleMs };
  } catch {
    return fresh('no-run');
  }
}

const PASS_KINDS = ['first', 'fresh', 'continued'] as const;
/** How a pass started: the first of its stage, a fresh agent, or a continued one. */
export type PassKind = typeof PASS_KINDS[number];

/** One delegation of a stage: its records summed into a usage bucket. The first record's fields are as stored. */
export interface UsagePass extends UsageBucket {
  stage: unknown;
  kind: PassKind;
  run: string;
  agent: unknown;
  session: unknown;
  recordedAt: unknown;
}

/**
 * Transcript records grouped into passes, one per `run` (one delegation of a stage), in the order of their first
 * record. Each pass is a usage bucket summed over its records, with the stage, run, agent, session and recordedAt of
 * its first record, and a kind: 'first' for the first pass of its stage, 'continued' when an earlier pass of the stage
 * has the same session and agent, 'fresh' otherwise. Never throws: a read that throws gives no passes.
 */
export function usagePasses(records: unknown, pricing: unknown): UsagePass[] {
  try {
    if (!Array.isArray(records)) return [];
    const byRun = new Map<string, UsagePass>();
    for (const r of listOf(records)) {
      if (!isPlain(r) || r.source !== 'transcript' || typeof r.run !== 'string') continue;
      let pass = byRun.get(r.run);
      if (!pass) {
        const slice: Record<string, unknown> = isPlain(r.slice) ? r.slice : {};
        pass = { stage: r.stage, kind: 'fresh', run: r.run, agent: slice.agent ?? null, session: slice.session ?? null, recordedAt: r.recordedAt ?? null, ...usageBucket() };
        byRun.set(r.run, pass);
      }
      addToBucket(pass, r, pricing);
    }
    const passes = [...byRun.values()];
    passes.forEach((p, i) => {
      const earlier = passes.slice(0, i).filter((e) => e.stage === p.stage);
      if (!earlier.length) p.kind = 'first';
      else if (p.agent !== null && earlier.some((e) => e.session === p.session && e.agent === p.agent)) p.kind = 'continued';
    });
    return passes;
  } catch {
    return [];
  }
}

/** The cost of the passes of one kind of one stage, pooled across jobs. */
export interface PassCostRow {
  passes: number;
  cost: number | null;
  avgCost: number | null;
  unpricedPasses: number;
}

// First, fresh and continued passes of each RESUME_STAGES stage, pooled across jobs. A pass is priced when it has a
// cost and no unpriced tokens; cost sums the priced passes and avgCost is their mean, both null when none is priced.
export function passCost(jobs: readonly unknown[], pricing: unknown): Record<ResumeStage, Record<PassKind, PassCostRow>> {
  const row = (): PassCostRow => ({ passes: 0, cost: null, avgCost: null, unpricedPasses: 0 });
  const kinds = (): Record<PassKind, PassCostRow> => ({ first: row(), fresh: row(), continued: row() });
  const out = { spec: kinds(), build: kinds() };
  for (const job of jobs) {
    for (const p of usagePasses(isPlain(job) ? job.usage : [], pricing)) {
      if (!isOneOf(RESUME_STAGES, p.stage)) continue;
      const b = out[p.stage][p.kind];
      b.passes += 1;
      if (p.cost === null || Object.keys(p.unpriced).length) { b.unpricedPasses += 1; continue; }
      b.cost = (b.cost ?? 0) + p.cost;
      b.avgCost = b.cost / (b.passes - b.unpricedPasses);
    }
  }
  return out;
}

/** Lines added plus removed at the job's last gate, or null before its first gate. */
export function changedLines(job: unknown): number | null {
  const gate = isObject(job) ? job.lastGate : undefined;
  const s = isObject(gate) ? gate.stats : undefined;
  return isObject(s) && isFiniteNumber(s.added) && isFiniteNumber(s.removed) ? s.added + s.removed : null;
}
