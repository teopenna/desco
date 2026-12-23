// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
// A job's history as job.json holds it: the notes the factory leaves there, and when the job finished.
import { TERMINAL } from './config/index.mts';
import { isOneOf, isPlain, timeOf } from './values.mts';
import type { Job } from './types.mts';

/** The history note left each time the factory accepts the spec check's recommended answers itself. */
export const AUTO_ANSWER_NOTE = 'factory accepted the recommended answers';

/** How many times the factory has accepted the recommended answers on this job, from its history. */
export function autoAnswerCount(job: Pick<Job, 'history'>): number {
  return (job.history || []).filter((h) => h.note === AUTO_ANSWER_NOTE).length;
}

// A job's finish time: the `at` of its last plain TERMINAL history entry, or null when there is none or
// that entry's time does not parse. An earlier terminal entry is never used instead.
export function finishedAtOf(history: unknown): string | null {
  const entries: unknown[] = Array.isArray(history) ? history : [];
  const last = entries.findLast((h) => isPlain(h) && isOneOf(TERMINAL, h.stage));
  const at = isPlain(last) ? last.at : undefined;
  return typeof at === 'string' && !Number.isNaN(timeOf(at)) ? at : null;
}
