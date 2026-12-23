// Part of factory/lib/core.mts: the routing area (#576), whose public names routing/index.mts lists.
// Reviewer yield (routing.yield): each reviewer's record, and which reviewers a job skips for it.
// Callers import from core.mts, not from here.
import { sampled } from '../base.mts';
import { DEFAULT_CONFIG, RISKS } from '../config/index.mts';
import { isObject, isOneOf, isPlain, own } from '../values.mts';
import { riskIndex } from './risk.mts';
import { BUILTIN_REVIEWERS } from './custom-reviewers.mts';

// ---------------------------------------------------------------- reviewer yield (#485)

const YIELD_KEYS = ['minRuns', 'maxFailRate', 'maxRisk', 'auditRate', 'keep'];

/** One reviewer's record on this project: how many verdicts it gave and how many were fail. */
export interface YieldRecord {
  runs: number;
  fails: number;
}

/**
 * Each reviewer's record on this project (#485): how many verdicts it gave (runs) and how many were fail, over every
 * round of every job, from job.verdicts. Under the review contract a fail means a blocker or major finding, so fails
 * are what the reviewer caught. { name: { runs, fails } }, names in first-seen order. Never throws; junk is skipped.
 */
export function reviewerYield(jobs: unknown): Record<string, YieldRecord> {
  const out: Record<string, YieldRecord> = {};
  const list: readonly unknown[] = Array.isArray(jobs) ? jobs : [];
  for (const job of list) {
    const rounds = isPlain(job) && isPlain(job.verdicts) ? Object.values(job.verdicts) : [];
    for (const round of rounds) {
      if (!isPlain(round)) continue;
      for (const [name, v] of Object.entries(round)) {
        if (!isPlain(v) || typeof v.verdict !== 'string') continue;
        const seen = own(out, name, () => ({ runs: 0, fails: 0 }));
        seen.runs++;
        if (v.verdict === 'fail') seen.fails++;
      }
    }
  }
  return out;
}

/** What is wrong with routing.yield, as sentences; [] when it is null (off) or well formed. Pure; never throws. */
export function yieldConfigProblems(cfg: unknown): string[] {
  try {
    const y = isPlain(cfg) && isPlain(cfg.routing) ? cfg.routing.yield : undefined;
    if (y === undefined || y === null) return [];
    if (!isPlain(y)) return ['routing.yield must be null (off) or an object with minRuns, maxFailRate, maxRisk, auditRate and keep.'];
    const problems = Object.keys(y).filter((k) => !YIELD_KEYS.includes(k)).map((k) => `routing.yield.${k} is not a setting: use ${YIELD_KEYS.join(', ')}.`);
    if (typeof y.minRuns !== 'number' || !Number.isInteger(y.minRuns) || y.minRuns < 1) problems.push('routing.yield.minRuns must be a whole number of at least 1.');
    for (const key of ['maxFailRate', 'auditRate']) {
      const v = y[key];
      if (typeof v !== 'number' || !(v >= 0 && v <= 1)) problems.push(`routing.yield.${key} must be a number from 0 to 1.`);
    }
    if (!isOneOf(RISKS, y.maxRisk)) problems.push(`routing.yield.maxRisk must be one of: ${RISKS.join(', ')}.`);
    if (!Array.isArray(y.keep) || !y.keep.every((n) => typeof n === 'string')) problems.push('routing.yield.keep must be a list of reviewer names.');
    return problems;
  } catch {
    return ['routing.yield could not be read.'];
  }
}

/** A reviewer decideYieldSkips leaves out, with its record. */
export interface YieldSkip extends YieldRecord {
  name: string;
}

/** Which reviewers decideYieldSkips leaves out, and which it keeps only because they were sampled for an audit. */
export interface YieldSkips {
  skipped: YieldSkip[];
  audited: string[];
}

/** What decideYieldSkips reads of a job: its id, its risk and its planned reviewers. */
export interface YieldSubject {
  id?: unknown;
  risk?: unknown;
  reviewers?: unknown;
}

/**
 * Which of a job's reviewers to skip because they have caught almost nothing on this project (#485): a built-in reviewer
 * not in yield.keep, on a job at or below yield.maxRisk, with at least yield.minRuns runs here (reviewerYield of `jobs`)
 * and a fail rate at or below yield.maxFailRate. A sampled share of jobs (yield.auditRate, by job id and reviewer) keeps
 * it anyway, so its record stays current and it comes back once it fails more. Custom reviewers are never skipped, and
 * at least one reviewer always stays. { skipped: [{ name, runs, fails }], audited: [names] }, in the reviewers' order;
 * nothing skipped when routing.yield is null or faulty. Pure; never throws.
 */
export function decideYieldSkips({ id, risk, reviewers }: YieldSubject, jobs: unknown, cfg: unknown = DEFAULT_CONFIG): YieldSkips {
  const none: YieldSkips = { skipped: [], audited: [] };
  try {
    const routing = isObject(cfg) ? cfg.routing : undefined;
    const y = isPlain(routing) ? routing.yield : null;
    if (!isPlain(y) || yieldConfigProblems(cfg).length || !Array.isArray(reviewers)) return none;
    // yieldConfigProblems found nothing wrong, so these hold; the test only says so to the type checker.
    const { minRuns, maxFailRate, maxRisk, auditRate, keep } = y;
    if (typeof minRuns !== 'number' || typeof maxFailRate !== 'number' || typeof auditRate !== 'number' || !Array.isArray(keep)) return none;
    if (riskIndex(risk) < 0 || riskIndex(risk) > riskIndex(maxRisk)) return none;
    const record = reviewerYield(jobs);
    const skipped: YieldSkip[] = [];
    const audited: string[] = [];
    const planned: readonly unknown[] = reviewers;
    for (const r of planned) {
      const name = isObject(r) ? r.name : undefined;
      const seen = typeof name === 'string' && Object.hasOwn(record, name) ? record[name] ?? null : null;
      if (!seen || typeof name !== 'string' || !BUILTIN_REVIEWERS.includes(name) || keep.includes(name)) continue;
      if (seen.runs < minRuns || seen.fails / seen.runs > maxFailRate) continue;
      if (sampled(`${id}:${name}`, auditRate)) { audited.push(name); continue; }
      skipped.push({ name, runs: seen.runs, fails: seen.fails });
    }
    // Never every reviewer: the first one stays.
    if (skipped.length && skipped.length === planned.length) skipped.shift();
    return { skipped, audited };
  } catch {
    return none;
  }
}
