// Part of the job program (factory/cli/job.mts): the corrections, learn and learned commands (#582). What each decides
// is a pure function in factory/lib/core/commands/learn.mts (#588), in phases where a fact comes only from an effect
// (git's diff and log of a merged job, the code host's comments, the memory once the jobs are saved); a command here
// gathers the facts and applies each phase's result in the order it gives.
import {
  CORRECTION_LOG,
  archiveSaveFailure,
  correctionCommits,
  decideCorrectionPaths,
  decideCorrectionScan,
  decideCorrections,
  decideCorrectionsReport,
  decideLearnBatch,
  decideLearnReport,
  decideLearnedMark,
  decideLearnedMemory,
  decideLearnedNamed,
  decideLearnedStart,
  decideReviewCommentScan,
  decideReviewComments,
  decideScanStart,
} from '../../lib/core.mts';
import {
  errorCode,
  gitRaw,
  gitTry,
  loadLessons,
  saveJob,
  writeJobFile,
} from '../../lib/env.mts';
import { attempt } from '../../lib/hosts.mts';
import { cfg, codeHost, fail, say } from './session.mts';
import { asJob, listJobs, loadJob } from './jobs.mts';
import { firstLine } from './host-text.mts';
import { retroHandoff } from './next.mts';
import { recordMistake } from './transition.mts';
import { briefLessons } from './lesson-sets.mts';
import { fileLessonTickets, saveMemory, updateLessonTicket } from './lesson-tickets.mts';
import type { Attempt, HostFeedback } from '../../lib/hosts.mts';
import type { Correction, PullFeedback } from '../../lib/core/corrections.mts';
import type { ScanRecord } from '../../lib/core/commands/index.mts';
import type { Args } from './args.mts';
import type { ListedJob } from './jobs.mts';

/** Records a scan's finding on the listed job itself (later scans and the retro batch read the same record), in the decision's order, and saves it. */
function applyScanRecord<T>(job: ListedJob, record: ScanRecord<T, 'corrections' | 'reviewComments'>): void {
  job[record.field] = record.value;
  if (record.file) writeJobFile(job, record.file.name, record.file.content);
  for (const m of record.mistakes) recordMistake(asJob(job), m.stage, m.kind, m.detail);
  job.learn = record.learn;
  saveJob(job);
}

/**
 * Human corrections (#469): for each merged job still inside learning.correctionWindowDays of its merge, reads the
 * base branch's commits after the merge that touch the job's files (at most 200 per job), and records each commit
 * findCorrections calls a correction once: on job.corrections, as a human-correction mistake, and by setting the job's
 * learn to pending, which sends it back to the retro. Reads git only; a job git cannot read is skipped. Returns
 * [{ id, fresh }], the jobs with new corrections.
 */
function scanCorrections(jobs: readonly ListedJob[], now: string = new Date().toISOString()): { id: string; fresh: readonly Correction[] }[] {
  const found: { id: string; fresh: readonly Correction[] }[] = [];
  const shown = new Map<string, string | null>();
  const showDiff = (sha: string): string | null | undefined => {
    if (!shown.has(sha)) { const r = gitRaw(['show', '--no-color', '--no-ext-diff', '--no-renames', '--format=', '-U0', sha]); shown.set(sha, r.ok ? r.out : null); }
    return shown.get(sha);
  };
  for (const job of jobs) {
    const scan = decideCorrectionScan(job, { now, cfg });
    if (scan.kind === 'skip') continue;
    const read = decideCorrectionPaths(gitRaw(['diff', '--no-color', '--no-ext-diff', '--no-renames', '-U0', scan.range]));
    if (read.kind === 'skip') continue;
    const log = gitTry(['log', '--no-merges', '-n', '200', `--since=${String(scan.since)}`, `--until=${String(scan.until)}`, `--format=${CORRECTION_LOG}`, scan.baseRef, '--', ...read.paths.map((p) => `:(literal)${p}`)]);
    if (!log.ok) continue;
    // A factory commit's diff is never read, so it is not asked for.
    const commits = correctionCommits(log.out).map((c) => ({ ...c, diff: c.factoryJob ? null : showDiff(c.sha) }));
    const record = decideCorrections(job, read.added, commits);
    if (record.kind === 'skip') continue;
    applyScanRecord(job, record);
    found.push({ id: job.id, fresh: record.fresh });
  }
  return found;
}

/**
 * What people said on factory pull requests (#502): for each merged or rejected job inside
 * learning.correctionWindowDays of its end (reviewCommentScope), reads its pull request's comments, reviews and line
 * comments from the code host, keeps people's feedback (pullFeedback), and records each piece not seen before once: on
 * job.reviewComments ({ id, kind, at }), as a human-review-comment mistake, in pr-comments.md in the job folder (all of
 * it, rewritten), and by setting the job's learn to pending, which sends it back to the retro. A host that cannot read
 * comments, or a read that fails, skips the job. Returns [{ id, fresh }], the jobs with new feedback.
 */
function scanReviewComments(jobs: readonly ListedJob[], now: string = new Date().toISOString()): { id: string; fresh: readonly PullFeedback[] }[] {
  const found: { id: string; fresh: readonly PullFeedback[] }[] = [];
  const hostReads = codeHost.enabled && typeof codeHost.pullFeedback === 'function';
  for (const job of jobs) {
    const scan = decideReviewCommentScan(job, { hostReads, now, cfg });
    if (scan.kind === 'skip') continue;
    let read: Attempt<HostFeedback>;
    try { read = attempt(() => codeHost.pullFeedback(scan.number)); } catch { continue; } // output it cannot parse
    if (!read.ok) continue;
    const record = decideReviewComments(job, read.value, cfg);
    if (record.kind === 'skip') continue;
    applyScanRecord(job, record);
    found.push({ id: job.id, fresh: record.fresh });
  }
  return found;
}

export const correctionsCommand: (args: Args) => void = ({ _ }) => {
  const start = decideScanStart('corrections', _);
  if (start.kind === 'refuse') fail(start.message);
  const jobs = listJobs();
  const comments = scanReviewComments(jobs);
  for (const line of decideCorrectionsReport(scanCorrections(jobs), comments).lines) say(line);
};

/** `/factory learn`: the retro hand-off over the oldest jobs waiting to be learned, below the batch size too. Writes nothing but what the scans record. */
export const learnCommand: (args: Args) => void = ({ _ }) => {
  const start = decideScanStart('learn', _);
  if (start.kind === 'refuse') fail(start.message);
  const jobs = listJobs();
  // Corrections first, so a job a person corrected since its merge is in this retro batch.
  const found = scanCorrections(jobs);
  const comments = scanReviewComments(jobs);
  const batch = decideLearnBatch(jobs, cfg);
  for (const line of decideLearnReport(found, comments, batch.kind === 'handoff' ? retroHandoff(batch.ids, jobs) : null).lines) say(line);
};

// The jobs are saved before the memory is read and the archive saved, so a broken memory never blocks marking them
// learned; a failed save of the archive is one line and keeps exit 0, since a retry of learned is refused.
export const learnedCommand: (args: Args) => void = ({ _, flags }) => {
  // Read before the arguments, so an unreadable job list is reported even for a usage error.
  const jobs = listJobs();
  const start = decideLearnedStart(_, flags, { jobs, cfg });
  if (start.kind === 'refuse') fail(start.message);
  // loadJob returns the listed record itself, so a job named twice (by id or by issue number) is one entry.
  const mark = start.kind === 'pending' ? decideLearnedMark(start.jobs.map(asJob)) : decideLearnedNamed(start.refs.map((ref) => loadJob(ref, jobs)));
  if (mark.kind === 'refuse') fail(mark.message);
  for (const job of mark.jobs) {
    job.learn = mark.learn;
    saveJob(job);
  }
  say(mark.message);
  // The jobs are saved: a broken memory only means no lesson tickets are filed this time.
  let read: { ok: true; memory: unknown } | { ok: false; why: string };
  try { read = { ok: true, memory: loadLessons() }; } catch (e) { read = { ok: false, why: firstLine(e) }; }
  const memory = decideLearnedMemory(read, { jobs, ids: mark.ids, cfg, now: new Date().toISOString() });
  if (memory.kind === 'say') { for (const line of memory.lines) say(line); return; }
  if (memory.archive) {
    try {
      saveMemory(briefLessons(memory.archive.lessons));
      say(memory.archive.message);
    } catch (e) {
      say(archiveSaveFailure(memory.archive.names, errorCode(e)));
    }
  }
  // Lesson commands for these jobs edited no ticket, so each one sighted in them is re-written once here.
  for (const lesson of memory.refresh) updateLessonTicket(lesson);
  fileLessonTickets(briefLessons(memory.file));
};
