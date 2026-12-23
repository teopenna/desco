// Part of the job program (factory/cli/job.mts): spec rounds: the earlier spec check items, the round 2+ scope, and settling a round (#582).
// What accepting the recommended answers does is decideAcceptRecommendations in factory/lib/core/commands/grill.mts (#588).
import {
  countedSpecRounds,
  decideAcceptRecommendations,
  decideSpecScope,
  earlierGrillItems,
  nextFeedbackNumber,
} from '../../lib/core.mts';
import {
  jobFiles,
  writeJobFile,
} from '../../lib/env.mts';
import { readJobFile } from '../../lib/job-files.mts';
import { cfg } from './session.mts';
import { jobText } from './jobs.mts';
import { transition } from './transition.mts';
import type { EarlierGrillItems, SpecScope } from '../../lib/core/grill/index.mts';
import type { JobRecord } from './jobs.mts';

/**
 * The earlier spec check items every rendered brief lists: grill-<r>.md of each round that still counts, read here
 * (null when it cannot be read: missing, a directory, no permission) and parsed by earlierGrillItems. Never throws.
 */
export function earlierFor(job: JobRecord): EarlierGrillItems {
  const texts: Record<number, string | null> = {};
  for (const round of countedSpecRounds(job)) {
    try {
      texts[round] = readJobFile(job.id, `grill-${round}.md`);
    } catch {
      texts[round] = null;
    }
  }
  return earlierGrillItems(job, texts);
}

/** Appends to job.settledSpecRounds that spec round job.specRound's spec check was settled `how` ('accepted' or 'answered'). */
export function settleSpecRound(job: JobRecord, how: string): void {
  const earlier = Array.isArray(job.settledSpecRounds) ? job.settledSpecRounds : [];
  job.settledSpecRounds = [...earlier, { round: job.specRound, how, at: new Date().toISOString() }];
}

/**
 * The round 2+ spec check's scope for the brief: the spec and the design now and as the previous round checked them,
 * read here and decided by decideSpecScope. Null outside stage grill or before spec round 2. Never throws.
 */
export function scopeFor(job: JobRecord): SpecScope | null {
  if (job.stage !== 'grill' || !(job.specRound >= 2)) return null;
  const since = job.specRound - 1;
  return decideSpecScope({
    job, previous: jobText(job, `spec-${since}.md`), current: jobText(job, 'spec.md'),
    designBefore: jobText(job, `design-${since}.md`), designNow: jobText(job, 'design.md'),
  }, cfg);
}

/**
 * The spec check's recommended answers are accepted, by a human (`by` is 'human') or by the factory
 * itself ('factory'): the spec writer gets them as feedback-<n>.md, with the protected-path reasons the factory
 * `waived` listed for the spec's decisions table. Returns n. What it does is decideAcceptRecommendations (#588).
 */
export function acceptRecommendations(job: JobRecord, by: string, waived?: readonly string[] | null): number {
  const n = nextFeedbackNumber(jobFiles(job.id));
  const accepted = decideAcceptRecommendations(job, { by, waived, feedbackNumber: n });
  writeJobFile(job, accepted.feedback.name, accepted.feedback.content);
  settleSpecRound(job, accepted.settle);
  job.specRound = accepted.specRound;
  // A person who accepts the answers has seen the loop, so the stall brake starts over; the factory's own answer never clears it.
  if (accepted.specSignatures) job.specSignatures = [...accepted.specSignatures];
  Object.assign(job, accepted.cleared);
  transition(job, 'spec', accepted.note);
  return n;
}
