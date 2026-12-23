// Part of factory/lib/core.mts: the spend area (#574), whose public names spend/index.mts lists.
// computeStats: the aggregate numbers across jobs a retro reads.
// Callers import from core.mts, not from here.
import { DEFAULT_CONFIG } from '../config/index.mts';
import { isObject, isPlain, own } from '../values.mts';
import { validRates } from '../pricing.mts';
import { autoAnswerCount } from '../history.mts';
import type { Job } from '../types.mts';
import { bump, listOf } from './shared.mts';
import { sloppyRates, sloppyRatesByMonth } from './sloppy-work.mts';
import { stageDurations } from './stalls.mts';
import { summarizeUsage } from './usage.mts';
import type { UsageBucket, UsageSummary } from './usage.mts';
import { changedLines, passCost } from './resume.mts';
import { gapsPerSpecRound } from './spec-rounds.mts';
import { growthStats } from './growth-stats.mts';

const perLine = (cost: number | null, lines: number | null): number | null => (cost === null || !lines ? null : cost / lines);

/** Model ids under `pricing.models` whose entry cannot price a record, sorted; `['models']` when the table itself is not an object. */
function pricingErrors(pricing: unknown = {}): string[] {
  const models = isObject(pricing) ? pricing.models : undefined;
  if (models === undefined) return [];
  if (!isPlain(models)) return ['models'];
  return Object.keys(models).filter((id) => !validRates(models[id])).sort();
}

/** One job's usage in computeStats: its total bucket, its changed lines and its cost per changed line. */
export interface JobUsage extends UsageBucket {
  changedLines: number | null;
  costPerChangedLine: number | null;
}

/** The usage part of computeStats. */
export interface UsageStats {
  usage: UsageSummary & { byJob: Record<string, JobUsage> };
  costPerChangedLine: number | null;
  pricing: { source: unknown; asOf: unknown };
  pricingErrors: string[];
}

function usageStats(jobs: readonly Job[], pricing: unknown): UsageStats {
  const all = summarizeUsage(jobs.flatMap((j) => listOf(j.usage)), pricing);
  const byJob: Record<string, JobUsage> = {};
  let cost = 0;
  let lines = 0;
  for (const j of jobs) {
    const total = summarizeUsage(j.usage, pricing).total;
    const changed = changedLines(j);
    const extra = { changedLines: changed, costPerChangedLine: perLine(total.cost, changed) };
    Object.assign(own(byJob, String(j.id), () => ({ ...total, ...extra })), total, extra);
    if (total.cost !== null && changed) { cost += total.cost; lines += changed; }
  }
  return {
    usage: { ...all, byJob },
    costPerChangedLine: lines ? cost / lines : null,
    pricing: { source: isObject(pricing) ? pricing.source ?? null : null, asOf: isObject(pricing) ? pricing.asOf ?? null : null },
    pricingErrors: pricingErrors(pricing),
  };
}

/** Aggregate numbers across jobs: the raw material for a factory retro. `growth` is the rules growthStats applies. */
export function computeStats(jobs: readonly Job[], pricing: unknown = {}, growth: unknown = DEFAULT_CONFIG.growth) {
  const byStage: Record<string, number> = {};
  const reviewerFails: Record<string, number> = {};
  const blockedReasons: Record<string, number> = {};
  const avgStageMs: Record<string, number> = {};
  const stats = { jobs: jobs.length, byStage, merged: 0, rejected: 0, autoMerged: 0, humanMerged: 0, reworkRounds: 0, gateFailures: 0, reviewerFails, blockedReasons, specEscalationsAvoided: 0, avgStageMs };
  const sums: Record<string, number> = {};
  const counts: Record<string, number> = {};
  for (const j of jobs) {
    bump(stats.byStage, String(j.stage));
    if (j.stage === 'merged') { stats.merged++; if (j.mergedBy === 'human') stats.humanMerged++; else stats.autoMerged++; }
    if (j.stage === 'rejected') stats.rejected++;
    stats.reworkRounds += Math.max(0, (j.round || 1) - 1);
    stats.gateFailures += j.gateFailures || 0;
    for (const round of Object.values(j.verdicts || {})) {
      for (const [name, v] of Object.entries(round)) if (v.verdict === 'fail') bump(stats.reviewerFails, name);
    }
    for (const h of j.history || []) if (h.stage === 'needs-human' && h.note) bump(stats.blockedReasons, h.note);
    stats.specEscalationsAvoided += autoAnswerCount(j);
    for (const [stage, ms] of Object.entries(stageDurations(j))) { bump(sums, stage, ms); bump(counts, stage); }
  }
  for (const [s, sum] of Object.entries(sums)) Object.defineProperty(stats.avgStageMs, s, { value: Math.round(sum / (counts[s] ?? NaN)), enumerable: true, writable: true, configurable: true });
  return { ...stats, ...usageStats(jobs, pricing), passCost: passCost(jobs, pricing), sloppyWork: sloppyRates(jobs), sloppyWorkByMonth: sloppyRatesByMonth(jobs), gapsPerSpecRound: gapsPerSpecRound(jobs), growth: growthStats(jobs, growth) };
}

/** computeStats' answer. */
export type Stats = ReturnType<typeof computeStats>;
