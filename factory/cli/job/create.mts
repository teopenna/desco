// Part of the job program (factory/cli/job.mts): the create, intake and split commands, and starting a job (#582). What
// each decides is a set of pure functions in factory/lib/core/commands/create.mts and intake.mts (#588); a command here
// loads the job, gathers the facts each phase needs, and applies each decision in the order it gives.
import { resolve } from 'node:path';
import {
  decideCreate,
  decideCreateIssue,
  decideCreateTicket,
  decideIntake,
  decideIntakePlan,
  decideJobDirClaim,
  decideJobStart,
  decideNewJob,
  decideSetupFailed,
  decideSplit,
  decideSplitFiled,
  decideSplitStart,
  decideSplitTicket,
  decideStartBase,
  decideStartWorktree,
  decideTicketJob,
  decideWorktreeAdded,
  nextLocalId,
  rerunJobId,
} from '../../lib/core.mts';
import {
  JOBS_DIR,
  ROOT,
  errorCode,
  gitTry,
  jobDir,
  listJobIds,
  saveJob,
  sh,
  writeJobFile,
} from '../../lib/env.mts';
import {
  jobFileExists,
  makeDir,
  makeJobDir,
  pathExists,
  readJobFile,
  removeJobDir,
} from '../../lib/job-files.mts';
import { detectSetup, tail } from '../../lib/checks.mts';
import { baseBranchOf } from '../../lib/hosts.mts';
import { dig } from '../../lib/core/values.mts';
import { flagText } from './args.mts';
import { LABEL_HUMAN, LABEL_RUNNING, cfg, codeHost, fail, say, tracker } from './session.mts';
import { asJob, jobText, listJobs, loadJob } from './jobs.mts';
import { cleanupWorktree, hasOrigin } from './git.mts';
import { comment, hostText } from './host-text.mts';
import { byWorker, releaseClaim, takeClaim } from './claims.mts';
import { nextHint } from './next.mts';
import { blockJob, label, stageRefusal, transition } from './transition.mts';
import { freezeLessons, writeLessonSet } from './lesson-sets.mts';
import { refreshAtlasFile } from './context-files.mts';
import { report } from './briefs.mts';
import type { Job } from '../../lib/core/types.mts';
import type { TicketId } from '../../lib/core/tickets.mts';
import type { PlannedStart, SaidStart, StartStop } from '../../lib/core/commands/index.mts';
import type { Args, FlagValue } from './args.mts';
import type { JobRecord } from './jobs.mts';

/** What startJob takes. */
interface StartInput {
  issue: TicketId | null;
  url: unknown;
  title: string | undefined;
  issueText: string;
  setup: boolean;
  planned?: PlannedStart | null;
  extra?: Job;
  wait?: { waitingFor: string; reason: string } | null;
}

export const createCommand: (args: Args) => void = ({ _, flags }) => {
  const start = decideCreate({ words: _, parent: flags.parent, ticket: flags.ticket, title: flags.title, body: flags.body, noSetup: flags['no-setup'] });
  if (start.kind === 'refuse') fail(start.message);
  if (start.kind === 'ticket') return createTicketJob(start.parent, start.key, flags['no-setup']);
  if (start.kind === 'start') { startJob(start.start); return; }
  const { issue } = start;
  const jobs = listJobs();
  const existing = decideCreateIssue(issue, { jobs });
  if (existing.kind === 'exists') return report(asJob(existing.job), existing.message);
  startSaid(decideCreateTicket(issue, { ticket: tracker.ticket(issue), jobs, noSetup: flags['no-setup'], cfg, now: Date.now() }));
};

/** Says why the job runs intake after all, when there is a reason, then starts it or refuses. */
function startSaid(d: SaidStart): void {
  if (d.say !== null) say(d.say);
  if (d.then.kind === 'refuse') fail(d.then.message);
  startJob(d.then.start);
}

/** create --parent <job> --ticket <key>: starts the local job for one ticket of a local split, once its dependencies merged. */
function createTicketJob(ref: string, key: string, noSetup: FlagValue | undefined): void {
  const parent = loadJob(ref);
  const jobs = listJobs();
  const d = decideTicketJob(parent, { key, jobs, noSetup, cfg, now: Date.now() });
  if (d.kind === 'refuse') fail(d.message);
  if (d.kind === 'throw') throw new TypeError(d.message);
  if (d.kind === 'say-hinted') return say(`${d.lead}${nextHint(asJob(d.child))}`);
  startSaid(d);
}

/** Stops a start: removes the claimed directory (best effort) when asked, releases the ticket's claim when one is held, and fails with the message. */
function stopStart(stop: StartStop, id: string, issue: TicketId | null, claim: ReturnType<typeof takeClaim>): never {
  if (stop.removeDir) {
    try { removeJobDir(id); } catch { /* the claim is best-effort cleanup; the worktree error is what matters */ }
  }
  if (stop.release && claim && issue !== null) releaseClaim(issue, claim);
  return fail(stop.message);
}

/**
 * Claims the job's directory, cuts its worktree, and saves it in intake (or, for a pre-scoped ticket, planned at design or spec) before setup runs, and last, refreshes an existing repo atlas (refreshAtlasFile), whose failure adds one sentence to the report and never stops the job. A planned job's lesson set is made from the memory before the directory is claimed, and written with the job.
 * planned: null, or decideTicketIntake's stage and fields with the history note and the generated intake.md text.
 * It records the issue text's Factory-Source key as sourceKey (sourceKeyOf).
 * With `wait` ({ waitingFor, reason }), the job is saved in needs-human from its first save, with prevStage intake: a planner pick waiting for approval.
 * Returns the job.
 */
export function startJob({ issue, url, title, issueText, setup, planned = null, extra = {}, wait = null }: StartInput): JobRecord {
  const start = decideJobStart({ issue, title, planned, jobs: listJobs(), codeHostEnabled: codeHost.enabled, cfg, now: Date.now() });
  if (start.kind === 'refuse') fail(start.message);
  const lessons = start.freeze ? freezeLessons(start.freeze) : null;
  const claim = start.claim === null ? null : takeClaim(start.claim);
  // The job folders' names are read only for a local job, whose id counts them.
  const idBase = start.id.kind === 'issue' ? start.id.base : nextLocalId(listJobIds(), start.id.slug);
  let id = idBase;
  for (let n = 2; pathExists(jobDir(id)); n++) id = rerunJobId(idBase, n);
  makeDir(JOBS_DIR);
  let claimError: string | null = null;
  try { makeJobDir(id); } catch (e) { claimError = errorCode(e); }
  const claimed = decideJobDirClaim({ id, error: claimError, holdsClaim: claim !== null });
  if (claimed.kind === 'refuse') stopStart(claimed, id, issue, claim);
  // Origin is asked for only by a job that may get a pull request.
  const remote = start.asksOrigin ? hasOrigin() : false;
  // Only a job from a ticket asks the host for its default branch; a local job keeps origin/HEAD.
  const pick = baseBranchOf(cfg, codeHost, remote);
  const base = pick.branch;
  const read = decideStartBase({ remote, base });
  if (read.kind === 'remote') gitTry(read.fetch);
  const verified = read.kind === 'remote' ? gitTry(read.verify).ok : false;
  const worktree = resolve(ROOT, cfg.worktreeDir, id);
  const cut = decideStartWorktree({ id, base, verified, worktree });
  makeDir(resolve(ROOT, cfg.worktreeDir));
  const wt = gitTry(cut.add);
  const made = decideWorktreeAdded({ ok: wt.ok, err: wt.err, holdsClaim: claim !== null });
  if (made.kind === 'refuse') stopStart(made, id, issue, claim);

  const d = decideNewJob({
    id, issue, url, title, issueText, setup, planned, extra, wait, branch: cut.branch, base, baseRef: cut.baseRef, worktree, claim,
    worker: byWorker(), labels: { running: LABEL_RUNNING, human: LABEL_HUMAN }, pickNote: pick.note, cfg, now: Date.now(),
  });
  const job: JobRecord = d.job;
  if (lessons) {
    // Left like an issue.md write error: the claimed directory and the worktree stay, with no job.json.
    const unwritten = writeLessonSet(job, lessons);
    if (unwritten) fail(unwritten);
  }
  for (const f of d.files) writeJobFile(job, f.name, f.content);
  saveJob(job);
  if (d.setup.kind !== 'none') {
    const cmds = d.setup.kind === 'detect' ? detectSetup(worktree) : d.setup.commands;
    const failed = decideSetupFailed(cmds.map((cmd) => { const r = sh(cmd, worktree); return { cmd, code: r.code, outTail: tail(r.out, 60) }; }));
    if (failed) writeJobFile(job, failed.name, failed.content);
  }
  label(job, d.labels);
  comment(job, d.comment);
  const atlasNote = refreshAtlasFile();
  report(job, d.report.lead + atlasNote + d.report.tail);
  return job;
}

export const intakeCommand: (args: Args) => void = ({ _, flags }) => {
  const jobs = listJobs();
  const job = loadJob(_[0], jobs);
  const d = decideIntake(job, {
    stageRefusal: stageRefusal(job, 'intake'), decision: flags.decision, risk: flags.risk, type: flags.type, pain: flags.pain, surfaces: flags.surfaces,
    reason: flagText(flags.reason), intakeExists: jobFileExists(job.id, 'intake.md'), dir: jobDir(job.id), trackerEnabled: tracker.enabled, cfg,
  });
  if (d.kind === 'refuse') fail(d.message);
  if (d.kind === 'split') {
    transition(job, 'decompose', d.note);
    return report(job, d.message);
  }
  if (d.kind === 'reject') {
    transition(job, 'rejected', d.note);
    cleanupWorktree(job);
    comment(job, d.comment);
    if (d.removeLabel) tracker.removeLabel(d.removeLabel.issue, d.removeLabel.label);
    return report(job, d.message);
  }
  if (d.kind === 'needs-info') {
    blockJob(job, d.reason, d.waitingFor);
    return report(job, d.message);
  }
  const { classification } = d;
  // The plan is set now, so the lessons the job reads are fixed now; any earlier set is replaced.
  const unwritten = writeLessonSet(job, freezeLessons({ type: classification.type, surfaces: classification.surfaces }));
  if (unwritten) fail(unwritten);
  const issue = jobText(job, 'issue.md');
  const plan = decideIntakePlan(job, { classification, issue, intake: jobText(job, 'intake.md'), jobs, reason: flagText(flags.reason), cfg, now: Date.now() });
  Object.assign(job, plan.fields);
  for (const field of plan.remove) delete job[field];
  transition(job, plan.stage, plan.note);
  comment(job, plan.comment);
  report(job, plan.message);
};

export const splitCommand: (args: Args) => void = ({ _ }) => {
  const job = loadJob(_[0]);
  const start = decideSplitStart({ stageRefusal: stageRefusal(job, 'decompose'), ticketsExists: jobFileExists(job.id, 'tickets.json'), dir: jobDir(job.id) });
  if (start.kind === 'refuse') fail(start.message);
  let tickets: { ok: true; text: string } | { ok: false; message: unknown };
  try { tickets = { ok: true, text: readJobFile(job.id, start.file) }; } catch (e) { tickets = { ok: false, message: dig(e, 'message') }; }
  const d = decideSplit(job, { tickets, trackerEnabled: tracker.enabled });
  if (d.kind === 'refuse') fail(d.message);
  if (d.kind === 'local') {
    job.tickets = d.tickets;
    transition(job, 'split', d.note);
    cleanupWorktree(job);
    return report(job, d.message);
  }
  // Created in dependency order, and remembered as we go (each number with its classification, in one save) so a retry never files a ticket twice.
  Object.assign(job, d.changes);
  const { children, childClassifications } = d.changes;
  for (const ticket of d.tickets) {
    const step = decideSplitTicket({ issue: d.issue, ticket, children, cfg });
    if (step.kind === 'filed') continue;
    const t = step.create;
    const made = tracker.create({ title: t.title, labels: t.labels, body: hostText(job, t.body), parent: t.parent });
    children[step.key] = made.id;
    if (step.rated !== undefined) childClassifications[step.key] = step.rated;
    saveJob(job);
  }
  const filed = decideSplitFiled({ issue: d.issue, order: d.tickets.map((t) => t.key), children, cfg });
  comment(job, filed.comment);
  tracker.removeLabel(filed.removeLabel.issue, filed.removeLabel.label);
  transition(job, 'split', filed.note);
  cleanupWorktree(job);
  report(job, filed.message);
};
