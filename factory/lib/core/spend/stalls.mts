// Part of factory/lib/core.mts: the spend area (#574), whose public names spend/index.mts lists.
// Time spent in each stage, and the jobs that look stalled.
// Callers import from core.mts, not from here.
import { TERMINAL } from '../config/index.mts';
import { isObject, isOneOf } from '../values.mts';
import type { Job } from '../types.mts';
import { bump, listOf, medianOf } from './shared.mts';

/** Time spent in each stage, from the job's history of transitions. */
export function stageDurations(job: Pick<Job, 'history'>, now: number = Date.now()): Record<string, number> {
  const out: Record<string, number> = {};
  const h = job.history || [];
  for (let i = 0; i < h.length; i++) {
    const cur = h[i];
    const next = h[i + 1];
    if (cur === undefined) continue;
    const end = i + 1 < h.length && next !== undefined ? Date.parse(String(next.at)) : (isOneOf(TERMINAL, cur.stage) ? Date.parse(String(cur.at)) : now);
    bump(out, String(cur.stage), Math.max(0, end - Date.parse(String(cur.at))));
  }
  return out;
}

// The `stalled?` mark in `list` and `queue`. Display only: nothing acts on it. It is not the stall
// brake, which is the gate failing the same way twice.
export const STALL_STAGES = ['build', 'gate', 'review'];
export const STALL_FACTOR = 3;
export const STALL_MIN_VISITS = 3;
export const STALL_FLOOR_MS = 10 * 60_000;

const entryTime = (e: unknown): number => (isObject(e) && typeof e.at === 'string' ? Date.parse(e.at) : NaN);

/** One stalled job, as stalledJobs reports it. */
export interface StalledJob {
  stage: string;
  inStageMs: number;
  typicalMs: number;
}

/**
 * Jobs in build, gate or review whose current visit (from their last history entry to `now`) has run
 * past STALL_FACTOR times that stage's typical visit, and past STALL_FLOOR_MS. A visit runs from one
 * history entry to the next; the typical visit is the median of every closed visit to the stage in
 * `jobs`, and a stage with fewer than STALL_MIN_VISITS of them has none. The median, not the mean,
 * so the stalls this catches do not raise the bar. Pure.
 * Returns { [jobId]: { stage, inStageMs, typicalMs } } holding only the stalled jobs.
 */
export function stalledJobs(jobs: unknown, now: number = Date.now()): Record<string, StalledJob> {
  const out: Record<string, StalledJob> = {};
  if (!Array.isArray(jobs)) return out;
  const valid = listOf(jobs).filter(isObject);
  const visits = new Map<string, number[]>(STALL_STAGES.map((s) => [s, []]));
  for (const { history } of valid) {
    if (!Array.isArray(history)) continue;
    const h = listOf(history);
    for (let i = 0; i + 1 < h.length; i++) {
      const cur = h[i];
      const length = entryTime(h[i + 1]) - entryTime(cur);
      if (length >= 0 && isObject(cur) && typeof cur.stage === 'string') visits.get(cur.stage)?.push(length);
    }
  }
  const typical = new Map<string, number>();
  for (const [stage, lengths] of visits) {
    if (lengths.length < STALL_MIN_VISITS) continue;
    const median = medianOf(lengths);
    if (median !== null) typical.set(stage, median);
  }
  for (const { id, stage, history } of valid) {
    if (typeof id !== 'string' || !id || Object.hasOwn(out, id) || typeof stage !== 'string' || !Array.isArray(history)) continue;
    const typicalMs = typical.get(stage);
    if (typicalMs === undefined) continue;
    const last = listOf(history).at(-1);
    const inStageMs = now - entryTime(last);
    if (!isObject(last) || last.stage !== stage || !(inStageMs > Math.max(STALL_FACTOR * typicalMs, STALL_FLOOR_MS))) continue;
    Object.defineProperty(out, id, { value: { stage, inStageMs, typicalMs }, enumerable: true, writable: true, configurable: true });
  }
  return out;
}
