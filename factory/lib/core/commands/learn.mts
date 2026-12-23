// Part of factory/lib/core.mts, split by area: the commands area (#588), what the corrections, learn and learned
// commands of the job program decide. The corrections scan reads git and the code host job by job, so it decides in
// phases, one function per fact it learns; learned marks the jobs, then decides from the memory as read. The command
// (factory/cli/job/learn.mts) gathers the facts and applies each result in the order it gives. The rules themselves
// are in ../corrections.mts and ../memory/. Callers import from core.mts.
import { correctionScope, findCorrections, jobAddedLines, pullFeedback, renderPullFeedback, reviewCommentScope } from '../corrections.mts';
import { archiveLessons, lessonsToRefresh, retroBatch } from '../memory/index.mts';
import { dig } from '../values.mts';
import type { AddedLines, Correction, PullFeedback } from '../corrections.mts';
import type { Config } from '../config-types.mts';
import type { StoredLesson } from '../memory/index.mts';
import type { Job } from '../types.mts';
import type { FlagInput, JobFileWrite, Refusal } from './feedback.mts';
import type { SayLines } from './team.mts';

/** A job as the job list holds it, never changed here. */
export type LearnJob = Readonly<Job & { id: string }>;

/** A mistake the scans record on a job: charged to build for a correction, to review for a pull request comment. */
export type LearnMistake =
  | { readonly stage: 'build'; readonly kind: 'human-correction'; readonly detail: string }
  | { readonly stage: 'review'; readonly kind: 'human-review-comment'; readonly detail: string };

/** A scan step that leaves the job as it is. */
export interface ScanSkip {
  readonly kind: 'skip';
}

const SKIP: ScanSkip = { kind: 'skip' };
const listOf = (v: unknown): readonly unknown[] => (Array.isArray(v) ? v : []);

/** Decides whether corrections or learn can run: neither takes a word. */
export function decideScanStart(command: 'corrections' | 'learn', words: readonly string[]): Refusal | { readonly kind: 'scan' } {
  return words.length ? { kind: 'refuse', message: `Usage: ${command}` } : { kind: 'scan' };
}

// ---------------------------------------------------------------- human corrections (#469)

/** The base branch's commits as the correction scan reads them: sha, committer time, subject, Factory-Job trailers. */
export const CORRECTION_LOG = '%H%x1f%cI%x1f%s%x1f%(trailers:key=Factory-Job,valueonly,unfold,separator=%x2c)%x1e';

/**
 * Decides whether the correction scan reads a merged job: only one still inside learning.correctionWindowDays of its
 * merge, with a base ref; then the diff of its last gated range (`base...head`) gives the lines it added.
 */
export function decideCorrectionScan(job: LearnJob, input: { readonly now: string; readonly cfg: Config }): ScanSkip | { readonly kind: 'diff'; readonly range: string; readonly since: string | null; readonly until: string | null; readonly baseRef: string } {
  const scope = correctionScope(job, input.now, input.cfg);
  if (!scope.open || !job.baseRef) return SKIP;
  return { kind: 'diff', range: `${String(job.lastGate?.base)}...${String(job.lastGate?.head)}`, since: scope.since, until: scope.until, baseRef: job.baseRef };
}

/** Decides what the job's diff gives: nothing to scan (a failed diff, no added lines), or the lines it added by path, whose later commits the log reads. */
export function decideCorrectionPaths(diff: { readonly ok: boolean; readonly out: string }): ScanSkip | { readonly kind: 'log'; readonly added: AddedLines; readonly paths: readonly string[] } {
  if (!diff.ok) return SKIP;
  const added = jobAddedLines(diff.out);
  const paths = Object.keys(added);
  return paths.length ? { kind: 'log', added, paths } : SKIP;
}

/** One commit of the CORRECTION_LOG output: a commit with no Factory-Job trailer needs its diff read. */
export interface CorrectionCommit {
  readonly sha: string;
  readonly at: string | undefined;
  readonly subject: string | undefined;
  readonly factoryJob: string | null;
}

/** The commits of a CORRECTION_LOG log, oldest first. */
export function correctionCommits(out: string): CorrectionCommit[] {
  return out.split('\x1e').map((rec) => rec.replace(/^\s+/, '')).filter(Boolean).reverse().map((rec) => {
    const [sha = '', at, subject, trailer] = rec.split('\x1f');
    return { sha, at, subject, factoryJob: (trailer ?? '').trim() || null };
  });
}

/** What a scan records on a job, assigned in this order: the field, then each mistake, then learn (and the job is saved). */
export interface ScanRecord<T, F extends string> {
  readonly kind: 'record';
  readonly field: F;
  readonly value: readonly unknown[];
  /** Written to the job folder after the field is assigned, when set. */
  readonly file: JobFileWrite | null;
  readonly mistakes: readonly LearnMistake[];
  readonly learn: 'pending';
  readonly fresh: readonly T[];
}

/**
 * Decides which of the commits are corrections not recorded before (findCorrections over the job's added lines; each
 * commit with its diff, null for a factory commit): they are added to job.corrections, each as a human-correction
 * mistake, and the job goes back to the retro.
 */
export function decideCorrections(job: LearnJob, added: AddedLines, commits: readonly unknown[]): ScanSkip | ScanRecord<Correction, 'corrections'> {
  const { corrections } = findCorrections(added, commits);
  const seen = new Set(listOf(job.corrections).map((c) => dig(c, 'sha')));
  const fresh = corrections.filter((c) => !seen.has(c.sha));
  if (!fresh.length) return SKIP;
  return {
    kind: 'record', field: 'corrections', value: [...listOf(job.corrections), ...fresh], file: null,
    mistakes: fresh.map((c) => ({ stage: 'build', kind: 'human-correction', detail: `${c.sha.slice(0, 12)} changed ${c.lines} line(s) this job added, in ${c.files.join(', ')}` })),
    learn: 'pending', fresh,
  };
}

/** The report line for the corrections found: one line per job with new corrections, or that none were found. */
function correctionLines(found: readonly { readonly id: string; readonly fresh: readonly Correction[] }[]): string {
  if (!found.length) return 'No new human corrections of merged jobs.';
  return found.map(({ id, fresh }) => `Job ${id}: ${fresh.length} human correction(s) recorded (${fresh.map((c) => c.sha.slice(0, 12)).join(', ')}); it goes back to the retro.`).join('\n');
}

// ---------------------------------------------------------------- what people said on pull requests (#502)

/**
 * Decides whether the comment scan reads a job's pull request: only on a code host that reads comments
 * (`hostReads`), and only for a job inside learning.correctionWindowDays of its end (reviewCommentScope).
 */
export function decideReviewCommentScan(job: LearnJob, input: { readonly hostReads: boolean; readonly now: string; readonly cfg: Config }): ScanSkip | { readonly kind: 'read'; readonly number: number | null | undefined } {
  if (!input.hostReads || !reviewCommentScope(job, input.now, input.cfg).open) return SKIP;
  return { kind: 'read', number: job.pr?.number };
}

/**
 * Decides which of the pull request's feedback from people (pullFeedback) is new: it is added to job.reviewComments
 * as { id, kind, at }, all of it is rewritten to pr-comments.md, each new piece is a human-review-comment mistake,
 * and the job goes back to the retro.
 */
export function decideReviewComments(job: LearnJob, read: unknown, cfg: Config): ScanSkip | ScanRecord<PullFeedback, 'reviewComments'> {
  const all = pullFeedback(read, cfg);
  const seen = new Set(listOf(job.reviewComments).map((c) => dig(c, 'id')));
  const fresh = all.filter((c) => !seen.has(c.id));
  if (!fresh.length) return SKIP;
  return {
    kind: 'record', field: 'reviewComments', value: [...listOf(job.reviewComments), ...fresh.map(({ id, kind, at }) => ({ id, kind, at }))],
    file: { name: 'pr-comments.md', content: renderPullFeedback(all) },
    mistakes: fresh.map((c) => ({ stage: 'review', kind: 'human-review-comment', detail: `${c.kind}${c.path ? ` on ${c.path}` : ''}: ${c.text.replace(/\s+/g, ' ').slice(0, 120)}` })),
    learn: 'pending', fresh,
  };
}

/** The report line for the pull request feedback found, or '' when there is nothing new. */
function reviewCommentLines(found: readonly { readonly id: string; readonly fresh: readonly unknown[] }[]): string {
  return found.map(({ id, fresh }) => `Job ${id}: ${fresh.length} pull request comment(s) from people recorded in pr-comments.md; it goes back to the retro.`).join('\n');
}

/** The jobs a scan recorded something on, with what was new, in job list order. */
export type ScanFound<T> = readonly { readonly id: string; readonly fresh: readonly T[] }[];

/** Decides what corrections reports: the corrections line, then the pull request comments line when there is one. */
export function decideCorrectionsReport(corrections: ScanFound<Correction>, comments: ScanFound<unknown>): SayLines {
  return { kind: 'say', lines: [[correctionLines(corrections), reviewCommentLines(comments)].filter(Boolean).join('\n')] };
}

// ---------------------------------------------------------------- learn

/** Decides whether learn offers a retro now: over the oldest jobs waiting to be learned, below the batch size too. */
export function decideLearnBatch(jobs: readonly LearnJob[], cfg: Config): { readonly kind: 'nothing' } | { readonly kind: 'handoff'; readonly ids: readonly string[] } {
  const { ids } = retroBatch(jobs, cfg, true);
  return ids.length ? { kind: 'handoff', ids } : { kind: 'nothing' };
}

/** Decides what learn says: any corrections and pull request comments found, then the retro hand-off (`handoff`, its text) or that nothing waits. */
export function decideLearnReport(corrections: ScanFound<Correction>, comments: ScanFound<unknown>, handoff: string | null): SayLines {
  const said = reviewCommentLines(comments);
  return { kind: 'say', lines: [`${corrections.length ? `${correctionLines(corrections)}\n` : ''}${said ? `${said}\n` : ''}${handoff ?? 'Nothing waiting to be learned.'}`] };
}

// ---------------------------------------------------------------- learned

const LEARNED_USAGE = 'Usage: learned <job> [<job> ...]  |  learned --pending';

/** The first phase of learned: a refusal, the pending batch's jobs (as listed), or the job references to load. */
export type LearnedStart<J> = Refusal | { readonly kind: 'pending'; readonly jobs: readonly J[] } | { readonly kind: 'named'; readonly refs: readonly string[] };

/**
 * Decides which jobs learned marks: with --pending (bare, and no word) the batch learn offers, refused when none
 * waits; otherwise the jobs the words name, refused without one.
 */
export function decideLearnedStart<J extends LearnJob>(words: readonly string[], flags: Readonly<Record<string, FlagInput>>, input: { readonly jobs: readonly J[]; readonly cfg: Config }): LearnedStart<J> {
  if (Object.hasOwn(flags, 'pending')) {
    if (words.length || flags.pending !== true) return { kind: 'refuse', message: LEARNED_USAGE };
    const { ids } = retroBatch(input.jobs, input.cfg, true);
    if (!ids.length) return { kind: 'refuse', message: 'Nothing waiting to be learned.' };
    // retroBatch picks its ids from these jobs.
    return { kind: 'pending', jobs: ids.flatMap((id) => input.jobs.filter((j) => j.id === id).slice(0, 1)) };
  }
  if (!words.length) return { kind: 'refuse', message: LEARNED_USAGE };
  return { kind: 'named', refs: words };
}

/** What learned does to its jobs: each takes learn `done` and is saved, in order, then `message` is said. */
export interface LearnedMark<J> {
  readonly kind: 'mark';
  readonly jobs: readonly J[];
  readonly learn: 'done';
  readonly ids: readonly string[];
  readonly message: string;
}

/** Decides how learned marks `jobs`: each once, in order, and the line that says so. */
export function decideLearnedMark<J extends LearnJob>(jobs: readonly J[]): LearnedMark<J> {
  const ids = jobs.map((j) => j.id);
  return { kind: 'mark', jobs, learn: 'done', ids, message: `Recorded: the factory has learned from ${ids.join(', ')}. Commit factory/memory and factory/LESSONS.md so the lessons are shared.` };
}

/** Decides learned over the jobs the words named, as loaded: each once (a job named twice is one record), refused all or none when any has nothing waiting to be learned. */
export function decideLearnedNamed<J extends LearnJob>(named: readonly J[]): Refusal | LearnedMark<J> {
  const jobs = [...new Set(named)];
  const notPending = jobs.filter((j) => j.learn !== 'pending');
  if (notPending.length) return { kind: 'refuse', message: notPending.map((j) => `Job ${j.id} has nothing waiting to be learned (learn=${String(j.learn)}).`).join('\n') };
  return decideLearnedMark(jobs);
}

/** The archive learned saves: the memory with the lessons archived, the line that says so, and their ids for a failed save's line. */
export interface LearnedArchive {
  readonly lessons: unknown;
  readonly message: string;
  readonly names: string;
}

/** What learned does with the memory once its jobs are saved. */
export type LearnedMemory =
  | SayLines
  | {
    readonly kind: 'memory';
    /** Saved (as a list) and said, when a lesson was archived. */
    readonly archive: LearnedArchive | null;
    /** The tickets updateLessonTicket re-writes, in order. */
    readonly refresh: readonly StoredLesson[];
    /** The memory fileLessonTickets files from (read as a list). */
    readonly file: unknown;
  };

/**
 * Decides what learned does with the memory as read (or why it could not be: the error's first line): an unreadable
 * memory, or one that is no list, only says no tickets were filed; otherwise the lessons no counted job sighted are archived, the waiting
 * lessons with a ticket sighted in the learned jobs are re-written, and any lesson that needs a ticket is filed.
 */
export function decideLearnedMemory(read: { readonly ok: true; readonly memory: unknown } | { readonly ok: false; readonly why: string }, input: { readonly jobs: readonly unknown[]; readonly ids: readonly string[]; readonly cfg: Config; readonly now: string }): LearnedMemory {
  const why = read.ok ? (Array.isArray(read.memory) ? null : 'it is not a list of lessons') : read.why;
  if (!read.ok || why !== null) return { kind: 'say', lines: [`Could not read factory/memory/lessons.json, so no lesson tickets were filed: ${String(why)}.`] };
  const retired = archiveLessons(read.memory, input.jobs, input.cfg, input.now);
  const lessons = retired.archived.length ? retired.lessons : read.memory;
  const names = retired.archived.map((a) => a.id).join(', ');
  const archive = retired.archived.length ? {
    lessons,
    names,
    message: `Archived ${retired.archived.length} lesson(s) no job sighted in the last ${retired.after} finished jobs they apply to: ${names}. They stay in factory/memory/lessons.json and leave the briefs of jobs planned from now on; a sighting or lesson unarchive <id> brings one back.`,
  } : null;
  return { kind: 'memory', archive, refresh: lessonsToRefresh(lessons, input.ids, input.cfg), file: lessons };
}

/** The line a failed save of the archive says (`code`: the error's code); learned still ends at exit 0. */
export const archiveSaveFailure = (names: string, code: string): string => `Could not save factory/memory/lessons.json and factory/LESSONS.md after archiving ${names}: ${code}. Run node factory/bin/job.mjs lesson list to see what was saved; the next learned archives any that were not.`;
