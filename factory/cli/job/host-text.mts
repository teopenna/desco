// Part of the job program (factory/cli/job.mts): ticket comments and the text that leaves the machine (hostText) (#582).
import { homedir, tmpdir } from 'node:os';
import {
  blankRoots,
  ticketRef,
} from '../../lib/core.mts';
import { ROOT } from '../../lib/env.mts';
import { dig } from '../../lib/core/values.mts';
import { cfg, say, tracker } from './session.mts';
import type { Job } from '../../lib/core/types.mts';

/** Posts on the job's issue. Every factory comment goes through here, and its whole text through hostText; it never throws. */
export function comment(job: Job, body: unknown): void {
  if (!job.issue || !cfg.comments || !tracker.enabled) return;
  tracker.comment(job.issue, hostText(job, `**Factory** (job \`${job.id}\`): ${String(body ?? '')}`));
}

/**
 * Tells the job's ticket about its pull request (linkPull) or its merge (resolve). A failure, a tracker that cannot
 * do it yet included, is said and never thrown: the pull request or the merge it reports is already settled.
 */
export function tellTicket(job: Job, what: string, fn: () => void): void {
  if (!job.issue || !tracker.enabled) return;
  try {
    fn();
  } catch (e) {
    say(`Could not ${what} on ticket ${ticketRef(job.issue)}: ${firstLine(e)}.`);
  }
}

/** The folders that must not leave the machine: the checkout, any `more` (a job's worktree), the temp folder and the home folder. */
export function localRoots(...more: unknown[]): unknown[] {
  let home: string | undefined;
  try { home = homedir(); } catch { /* no home folder can be found: there is no home root to blank */ }
  return [ROOT, ...more, tmpdir(), home];
}

/** Text as it may leave the machine: the local roots (the checkout, the job's worktree when there is a job, the temp and home folders) blanked to `<root>`. Every body job.mjs posts to the host goes through here, and test/core.test.mjs fails on one that does not. */
export function hostText(job: Job | null | undefined, text: unknown): string {
  return blankRoots(String(text ?? ''), localRoots(job?.worktree));
}
export const firstLine = (e: unknown): string => String(dig(e, 'stderr') || dig(e, 'message') || e).trim().split(/\r?\n/)[0] ?? '';
