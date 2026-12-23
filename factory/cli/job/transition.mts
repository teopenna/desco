// Part of the job program (factory/cli/job.mts): moving a job between stages, blocking it, and recording its mistakes and sloppy work (#582).
import {
  learnOnFinish,
  sloppyEntry,
} from '../../lib/core.mts';
import { saveJob } from '../../lib/env.mts';
import { dig } from '../../lib/core/values.mts';
import { LABEL_HUMAN, LABEL_RUNNING, cfg, fail, isTerminal, tracker } from './session.mts';
import { loadJob } from './jobs.mts';
import { comment } from './host-text.mts';
import { byWorker, releaseClaim } from './claims.mts';
import { nextHint } from './next.mts';
import type { Job } from '../../lib/core/types.mts';
import type { DetectedSloppy } from '../../lib/core/spend/index.mts';
import type { JobRecord } from './jobs.mts';

/** Sloppy work a code check caught, as detectedSloppy gives it. */
type SloppyItem = DetectedSloppy;

/** Labels are how the ticket tracker shows a human, and any other factory, what a ticket is doing. */
export function label(job: Job, add: readonly string[], remove: readonly string[] = []): void {
  if (!job.issue || !tracker.enabled) return;
  for (const l of remove) tracker.removeLabel(job.issue, l);
  for (const l of add) tracker.addLabel(job.issue, l);
}

export function transition(job: JobRecord, stage: string, note?: string | null): void {
  const was = job.stage;
  if (stage === 'needs-human' && was !== 'needs-human') label(job, [LABEL_HUMAN]);
  if (was === 'needs-human' && stage !== 'needs-human') label(job, [], [LABEL_HUMAN]);
  if (isTerminal(stage)) label(job, [], [LABEL_RUNNING, LABEL_HUMAN]);
  if (isTerminal(stage) && job.claim && job.issue != null) releaseClaim(job.issue, job.claim);
  // A wait for the host's checks exists only while the job is in approve.
  if (was === 'approve' && stage !== 'approve') {
    delete job.checksWait;
    if (job.waitingFor === 'checks') job.waitingFor = null;
  }
  if (job.stage !== stage) job.prevStage = job.stage;
  job.stage = stage;
  job.history.push({ stage, at: new Date().toISOString(), ...(note ? { note } : {}), ...byWorker() });
  // A finished job that went wrong somewhere (mistakes or sloppy work) owes the factory a lesson.
  // A merged job that went cleanly is still sampled now and then, to catch what every agent missed.
  if (isTerminal(stage)) job.learn = learnOnFinish(job, stage, Number(dig(cfg, 'memory', 'sampleCleanJobs')));
}

/** Every failure along the way is kept: this is the raw material the factory learns from. */
export function recordMistake(job: JobRecord, stage: string | null | undefined, kind: string, detail: unknown): void {
  job.mistakes = job.mistakes || [];
  job.mistakes.push({ stage, kind, detail: String(detail || '').slice(0, 500), round: job.round, at: new Date().toISOString() });
}

/**
 * Sloppy work a code check caught (detectedSloppy's items), kept for the per-stage rate in stats. Never posted; no save.
 * With `oncePerRound`, an item whose kind already has an entry for job.round is dropped.
 */
export function recordSloppy(job: JobRecord, found: readonly SloppyItem[], { oncePerRound = false }: { oncePerRound?: boolean } = {}): void {
  const at = new Date().toISOString();
  const earlier: unknown[] = Array.isArray(job.sloppyWork) ? job.sloppyWork : [];
  const seen = (kind: unknown): boolean => oncePerRound && earlier.some((e) => dig(e, 'kind') === kind && dig(e, 'round') === job.round);
  const entries = found.filter(({ kind }) => !seen(kind)).map(({ kind, detail }) => sloppyEntry(kind, { round: job.round, at, detail }));
  job.sloppyWork = [...earlier, ...entries];
}

/**
 * Refuses the command with `message` after recording `found` on the job as it is on disk, so nothing else the refused
 * command changed is saved. A record that cannot be saved is named after the message; the refusal stands either way.
 */
export function refuseSloppy(job: JobRecord, found: readonly SloppyItem[], message: string): never {
  try {
    const fresh = loadJob(job.id);
    recordSloppy(fresh, found);
    saveJob(fresh);
  } catch (e) {
    fail(`${message}\nThe sloppy-work record could not be saved (${dig(e, 'code') || 'error'}).`);
  }
  fail(message);
}

/** Why a command that needs one of `stages` cannot run on this job, or null. */
export function stageRefusal(job: JobRecord, ...stages: string[]): string | null {
  return stages.some((s) => s === job.stage) ? null : `Job ${job.id} is in "${job.stage}", but this command needs: ${stages.join(' or ')}.\n${nextHint(job)}`;
}

export function requireStage(job: JobRecord, ...stages: string[]): void {
  const refused = stageRefusal(job, ...stages);
  if (refused) fail(refused);
}

export function blockJob(job: JobRecord, reason: string, waitingFor: string | null = null): void {
  transition(job, 'needs-human', reason);
  job.blockedReason = reason;
  job.waitingFor = waitingFor;
  comment(job, `needs a human. ${reason}`);
}
