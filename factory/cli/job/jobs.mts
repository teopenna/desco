// Part of the job program (factory/cli/job.mts): job.json as read from disk, and a job folder's files (#582).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  jobDir,
  listJobs as listJobFiles,
  loadJob as findJobFile,
} from '../../lib/env.mts';
import { dig, isPlain } from '../../lib/core/values.mts';
import type { HistoryEntry, Job, JobVerdict } from '../../lib/core/types.mts';

/**
 * A job as job.json holds it, once read. Every job.json this script writes has these fields from its first save
 * (startJob); the others may be missing in a job an older factory wrote, and are read where they are used.
 */
/**
 * The job's worktree folder. Only a finished job adopted or restored from another instance has none (null), and such
 * a job never reaches a stage that works in one.
 */
export function worktreeOf(job: JobRecord): string {
  if (job.worktree === null) throw new Error(`Job ${job.id} has no worktree.`);
  return job.worktree;
}

export type JobRecord = Job & {
  id: string; history: HistoryEntry[]; stage: string; worktree: string | null; branch: string; base: string; baseRef: string; round: number; specRound: number; gateFailures: number;
  verdicts: Record<string, Record<string, JobVerdict>>; reviewers: StoredReviewer[]; usage: unknown[]; surfaces: unknown[];
};

/** A reviewer as a job stores it: its name, and the model it runs on. */
interface StoredReviewer {
  name: string;
  model?: unknown;
}

/** Is `r` a reviewer as a job stores it? */
export const isStoredReviewer = (r: unknown): r is StoredReviewer => isPlain(r) && typeof r.name === 'string';

/** Is `x` a job as job.json holds it? Only the fields JobRecord requires are checked; every other field is read where it is used. */
export function isJobRecord(x: unknown): x is JobRecord {
  return isPlain(x) && typeof x.id === 'string' && Array.isArray(x.history) && typeof x.stage === 'string' && (typeof x.worktree === 'string' || x.worktree === null)
    && typeof x.branch === 'string' && typeof x.base === 'string' && typeof x.baseRef === 'string' && typeof x.round === 'number' && typeof x.specRound === 'number'
    && typeof x.gateFailures === 'number' && isPlain(x.verdicts) && Array.isArray(x.reviewers) && x.reviewers.every(isStoredReviewer)
    && Array.isArray(x.usage) && Array.isArray(x.surfaces);
}

/** `x` read from a job.json, or a TypeError when it is not a job: the one place job state from disk is narrowed. */
export function asJob(x: unknown): JobRecord {
  if (!isJobRecord(x)) throw new TypeError(`a job.json is not a job this script wrote: ${JSON.stringify(dig(x, 'id') ?? null)} lacks one of id, history, stage, worktree, branch, base, baseRef, round, specRound, gateFailures, verdicts, reviewers, usage and surfaces`);
  return x;
}

/** A job as the list of all jobs gives it: any job.json with an id. The commands that read every job read each field where they use it. */
export type ListedJob = Job & { id: string };

/** Is `x` a job.json the job list can hold: an object with a string id? */
const isListedJob = (x: unknown): x is ListedJob => isPlain(x) && typeof x.id === 'string';

/** Every job.json under factory/jobs (env's listJobs), or a TypeError naming one that has no id. */
export function listJobs(): ListedJob[] {
  return listJobFiles().map((x) => {
    if (!isListedJob(x)) throw new TypeError(`a job.json under factory/jobs has no id: ${JSON.stringify(dig(x, 'title') ?? null)}`);
    return x;
  });
}

/**
 * The job a full id or an issue number names, as the job list holds it: for the commands that only read a job
 * (status, next), which also show a record an earlier factory or a hand wrote with fewer fields.
 */
export function loadListed(ref: unknown, jobs?: readonly ListedJob[]): ListedJob {
  const job = jobs === undefined ? findJobFile(ref) : findJobFile(ref, jobs);
  if (!isListedJob(job)) throw new TypeError(`a job.json under factory/jobs has no id: ${JSON.stringify(dig(job, 'title') ?? null)}`);
  return job;
}

/** The job a full id or an issue number names (env's loadJob), narrowed to a job. */
export function loadJob(ref: unknown, jobs?: readonly ListedJob[]): JobRecord {
  return asJob(jobs === undefined ? findJobFile(ref) : findJobFile(ref, jobs));
}

/**
 * A job file's text, null when it does not exist, or false when it cannot be read (a directory, no permission).
 * Never throws.
 */
export function jobText(job: ListedJob, name: string): string | false | null {
  try {
    return readFileSync(join(jobDir(job.id), name), 'utf8');
  } catch (err) {
    return dig(err, 'code') === 'ENOENT' ? null : false;
  }
}

/** A value read as a list: what is not a list holds nothing. */
export const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** A file's text, or '' when it is missing or unreadable (a directory included). */
export function readJobText(file: string): string {
  try { return readFileSync(file, 'utf8'); } catch { return ''; }
}
