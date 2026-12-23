// Part of the job program (factory/cli/job.mts): the commands that read jobs: next, status, list, stats, pr-preview, note-check and brief (#582).
// What each prints is decided by a pure function in factory/lib/core/commands/status.mts (#588); a command here loads
// the job, gathers the facts the decision (or its phase) names, and prints the lines it gives, in order.
import {
  decideBrief,
  decideBriefLessons,
  decideBriefStart,
  decideList,
  decideNext,
  decideNoteCheckOutcome,
  decideNoteCheckReport,
  decideNoteCheckStart,
  decidePrPreview,
  decideStats,
  decideStatsStart,
  decideStatus,
  decideStatusJson,
  decideStatusStart,
} from '../../lib/core.mts';
import {
  git,
  jobDir,
  jobFiles,
} from '../../lib/env.mts';
import {
  jobFileExists,
  pathExists,
  readJobFile,
} from '../../lib/job-files.mts';
import { cfg, commands, fail, say } from './session.mts';
import { jobText, listJobs, loadJob, loadListed } from './jobs.mts';
import { hostText } from './host-text.mts';
import { NEXT_CTX, stepOf } from './next.mts';
import { prBody } from './records.mts';
import { LESSON_SET_FILE, briefLessons, lessonsForJob, readMemory } from './lesson-sets.mts';
import { guidelineRoles, hasAtlasFile, hasNotesFile, hasProfileFile } from './context-files.mts';
import { earlierFor, scopeFor } from './spec-rounds.mts';
import { baseCharter } from './briefs.mts';
import { branchView, hasAttribution, noteEvidence, readAttribution } from './gate-run.mts';
import { spendReport } from './usage.mts';
import type { Args } from './args.mts';

export const nextCommand: (args: Args) => void = ({ _, flags }) => {
  const job = loadListed(_[0]);
  for (const line of decideNext(job, { json: flags.json, step: stepOf(job), ctx: NEXT_CTX }).lines) say(line);
};

export const statusCommand: (args: Args) => void = ({ _, flags }) => {
  const start = decideStatusStart({ id: _[0], json: flags.json });
  if (start.kind === 'list') {
    const list = commands.list;
    if (!list) throw new TypeError('No command is named "list".');
    list({ _: [], flags });
    return;
  }
  const jobs = listJobs();
  const job = loadListed(start.id, jobs);
  if (start.kind === 'json') {
    for (const line of decideStatusJson(job).lines) say(line);
    return;
  }
  const now = Date.now();
  const report = spendReport(jobs);
  const files = jobFiles(job.id);
  for (const line of decideStatus(job, { now, report, files, step: stepOf(job), ctx: NEXT_CTX, cfg }).lines) say(line);
};

export const listCommand: (args: Args) => void = ({ flags }) => {
  const jobs = listJobs();
  for (const line of decideList(jobs, { json: flags.json, now: Date.now() }).lines) say(line);
};

export const statsCommand: (args: Args) => void = ({ flags }) => {
  // Decided before anything is read, so a bad date fails fast whatever state the jobs are in.
  const start = decideStatsStart({ split: flags.split });
  if (start.kind === 'refuse') fail(start.message);
  const lessons = briefLessons(readMemory());
  const jobs = listJobs();
  const report = spendReport(jobs);
  const lessonSets = jobs.map((j) => ({ job: j.id, set: jobText(j, LESSON_SET_FILE) }));
  for (const line of decideStats({ lessons, jobs, report, lessonSets, split: start.split, cfg }).lines) say(line);
};

// Prints the pull request description exactly as it will be posted, for a human or an agent to check.
export const prPreviewCommand: (args: Args) => void = ({ _ }) => {
  const job = loadJob(_[0]);
  // Read only when it is there: a missing pr.md is the decision's refusal, not a read error.
  const text = jobFileExists(job.id, 'pr.md') ? readJobFile(job.id, 'pr.md') : null;
  const decision = decidePrPreview({ dir: jobDir(job.id), text });
  if (decision.kind === 'refuse') fail(decision.message);
  say(hostText(job, prBody(job)));
};

// The gate's build-note and commit attribution checks on the worktree's committed HEAD, through the gate's own helpers, for the builder to run
// before it hands back (L43). It reads only: no fetch, no base merge, no file or job state written.
export const noteCheckCommand: (args: Args) => void = ({ _ }) => {
  const job = loadJob(_[0]);
  // Asked only for a job with a worktree path, the one case its answer is used in.
  const start = decideNoteCheckStart(job, { worktreeExists: job.worktree ? pathExists(job.worktree) : false });
  if (start.kind === 'refuse') fail(start.message);
  const wt = start.worktree;
  const dirty = git(['status', '--porcelain'], wt) !== '';
  const head = git(['rev-parse', 'HEAD'], wt);
  const { note, evidence } = noteEvidence(job, branchView(job));
  const facts = { dirty, head, note, evidence, attributionRecorded: hasAttribution(job) };
  const report = decideNoteCheckReport(job, facts);
  for (const line of report.lines) say(line);
  const outcome = decideNoteCheckOutcome(facts, report.attribution === 'read' ? readAttribution(job) : null);
  for (const line of outcome.lines) say(line);
  if (outcome.kind === 'fail') fail(outcome.message);
};

export const briefCommand: (args: Args) => void = ({ _, flags }) => {
  const start = decideBriefStart({ role: flags.role });
  if (start.kind === 'refuse') fail(start.message);
  const job = loadJob(_[0]);
  const read = decideBriefLessons(lessonsForJob(job));
  if (read.kind === 'refuse') fail(read.message);
  const lessons = briefLessons(read.lessons);
  const charter = baseCharter(job);
  const earlier = earlierFor(job);
  const scope = scopeFor(job);
  const atlas = hasAtlasFile(job);
  const notes = hasNotesFile(job);
  const profile = hasProfileFile(job);
  const guidelines = guidelineRoles(job);
  for (const line of decideBrief(job, { lessons, role: start.role, charter, earlier, scope, atlas, notes, profile, guidelines, cfg }).lines) say(line);
};
