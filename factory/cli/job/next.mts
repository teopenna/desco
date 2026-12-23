// Part of the job program (factory/cli/job.mts): what the orchestrator does next for a job (nextHint) and the retro hand-off (#582).
import {
  localSplitStatus,
  nextStep,
  renderNextStep,
  renderRetroHandoff,
  retroBatch,
} from '../../lib/core.mts';
import {
  JOBS_DIR,
  jobDir,
} from '../../lib/env.mts';
import { SELF, cfg } from './session.mts';
import { listJobs } from './jobs.mts';
import type { RetroBatch } from '../../lib/core/memory/index.mts';
import type { NextStep } from '../../lib/core/next/index.mts';
import type { ListedJob } from './jobs.mts';

export const NEXT_CTX = { self: SELF, jobsDir: JOBS_DIR };

/**
 * The retro hand-off for jobs waiting to be learned: for one job, its own lines as before batches existed; for more,
 * one retro over the batch, whose RESULT line names the jobs it covered. `jobs` holds the one job's record.
 */
export function retroHandoff(ids: readonly string[], jobs: readonly ListedJob[]): string {
  const job = ids.length === 1 ? jobs.find((j) => j.id === ids[0]) : null;
  return renderRetroHandoff({ ids, model: cfg.models.approver, ...(job && { jobDir: jobDir(job.id), worktree: job.worktree, round: job.round }) }, NEXT_CTX);
}

/**
 * The retro batch as the jobs stand now. A job is saved before its hint is shown, so an unreadable job list must not
 * fail the command that saved it: the batch is then read from this job alone.
 */
function currentBatch(job: ListedJob): RetroBatch {
  try {
    return retroBatch(listJobs(), cfg);
  } catch {
    return retroBatch([job], cfg);
  }
}

/** What the orchestrator should do next for this job, as data (nextStep). `batch` is retroBatch's, if known. */
export function stepOf(job: ListedJob, batch?: RetroBatch | null): NextStep {
  return nextStep(job, {
    config: cfg,
    jobDir: jobDir(job.id),
    now: Date.now(),
    batch: job.learn === 'pending' ? batch ?? currentBatch(job) : null,
    // Only a local split parent reads every job, to say how far its children got.
    localSplit: job.stage === 'split' && Array.isArray(job.tickets) ? localSplitStatus(job, listJobs()) : null,
  });
}

/** What the orchestrator should do next for this job, as NEXT: prose. This is what makes the factory resumable. */
export function nextHint(job: ListedJob, batch?: RetroBatch | null): string { return renderNextStep(stepOf(job, batch), NEXT_CTX); }
