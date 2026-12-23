// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
// Whether a human approves a job's plan before any code is written: what routing, planning and the spec check ask.
import { DEFAULT_CONFIG } from './config/index.mts';

/** The config setting these read: `planReview`, 'high-pain', 'always' or 'never'. */
export interface PlanReviewConfig {
  planReview?: unknown;
}

/** What these read of a job's rating and state. */
export interface PlanReviewJob {
  risk?: unknown;
  pain?: unknown;
  planReview?: unknown;
  planApproved?: unknown;
}

/**
 * Do the config and the job's rating ask for a human to approve the plan before any code is written? planJob also asks
 * for one when a design trigger fires, unless planReview is 'never'. It also adds one for an escalated recurrence
 * (decideRecurrence), whatever planReview says.
 */
export function needsPlanReview({ risk, pain }: PlanReviewJob, cfg: PlanReviewConfig = DEFAULT_CONFIG): boolean {
  if (cfg.planReview === 'always') return true;
  if (cfg.planReview === 'never') return false;
  return pain === 'high' || risk === 'high';
}

/**
 * Is a human plan review still ahead of this job: its plan (from intake or a pre-scoped ticket) has one, or the gate's return to design set one (job.planReview), or the config now asks for one, and nobody has approved the plan yet? A later config change can add a plan review but never cancel a planned one.
 */
export function planReviewAhead(job: PlanReviewJob, cfg: PlanReviewConfig = DEFAULT_CONFIG): boolean {
  return (Boolean(job.planReview) || needsPlanReview(job, cfg)) && !job.planApproved;
}
