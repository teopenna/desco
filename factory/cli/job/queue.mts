// Part of the job program (factory/cli/job.mts): the queue command and the ticket commands it acts on (#582).
import {
  decideQueueAnswers,
  decideQueueBriefs,
  decideQueueHolds,
  decideQueueLocal,
  decideQueuePlan,
  decideQueueRechecks,
  decideQueueReport,
  decideQueueTickets,
  decideQueueVeto,
  decideTrackerComment,
  plannerChoice,
  queueBriefNames,
  runnerLockState,
  trackerActionRow,
} from '../../lib/core.mts';
import {
  alive,
  loadLessons,
  readRunnerLock,
  readRunnerStateText,
  saveJob,
} from '../../lib/env.mts';
import {
  jobFileExists,
  jobFilePath,
  readTextFile,
} from '../../lib/job-files.mts';
import { attempt } from '../../lib/hosts.mts';
import { LABEL_RUNNING, SELF, cfg, quietly, say, tracker } from './session.mts';
import { asJob, isJobRecord, listJobs, loadJob } from './jobs.mts';
import { NEXT_CTX, nextHint, retroHandoff, stepOf } from './next.mts';
import { blockJob } from './transition.mts';
import { writeBrief } from './briefs.mts';
import { plannerQueue } from './planner.mts';
import type { QueueTicketsRead, TrackerActionRow } from '../../lib/core/commands/index.mts';
import type { Args } from './args.mts';
import type { JobRecord, ListedJob } from './jobs.mts';

// ---------------------------------------------------------------- commands

/**
 * A trusted human answered a waiting job, or vetoed a running pick, in a ticket comment: act on it (decideTrackerComment).
 * With `veto`, only a reject is acted on, and the comment is marked seen on the job as it is now.
 */
function readTracker(job: JobRecord, veto = false): TrackerActionRow | null {
  const issue = job.issue;
  // A job with no issue has no comments to read: the tracker is not asked.
  if (issue === null || issue === undefined) return null;
  const r = attempt(() => tracker.comments(issue));
  if (!r.ok) return null;
  const d = decideTrackerComment(job, { comments: r.value, veto, cfg });
  if (d.kind === 'none') return null;
  let seen = job;
  if (d.reload) {
    try { seen = loadJob(job.id); } catch { return null; }
  }
  seen.trackerSeen = d.seen;
  saveJob(seen);
  const args: Args = { _: [...d.words], flags: { ...d.flags } };
  return trackerActionRow(job, d, quietly(d.command, args));
}

/** The tracker's tickets as queue reads them, in this order: the ready ones, then the open ids, the assigned ones, and each one to check again. */
function readTickets(jobs: readonly ListedJob[], assigned: boolean): QueueTicketsRead {
  const ready = attempt(() => tracker.readyTickets());
  if (!ready.ok) return { kind: 'unread', err: ready.err };
  const open = attempt(() => tracker.openTicketIds());
  const mine = assigned ? attempt(() => tracker.assignedToMe()) : null;
  const statuses = decideQueueRechecks(jobs, { ready: ready.value, assigned: mine }).map((id) => attempt(() => tracker.ticketStatus(id)));
  return { kind: 'read', ready: ready.value, open, assigned: mine, statuses };
}

export const queueCommand: (args: Args) => void = () => {
  let jobs = listJobs();
  const fromTracker: TrackerActionRow[] = [];
  for (const j of decideQueueAnswers(jobs, { trackerOn: tracker.enabled })) { const t = readTracker(asJob(j)); if (t) fromTracker.push(t); }
  jobs = listJobs();
  const planner = plannerChoice(cfg);
  // The ticket veto of a running pick (#385): a reject on its issue stops it in any stage but approve. readTracker loads
  // and saves the job, so only a job.json this script wrote is read.
  const pick = decideQueueVeto(jobs, { plannerOn: planner.planner.enabled, trackerOn: tracker.enabled });
  if (isJobRecord(pick)) {
    const t = readTracker(pick, true);
    if (t) { fromTracker.push(t); jobs = listJobs(); }
  }
  // A job resumed here after an interruption is held at its cap as report would hold it.
  for (const { job, reason } of decideQueueHolds(jobs, cfg)) { const held = asJob(job); blockJob(held, reason, 'budget'); saveJob(held); }
  const now = Date.now();
  const local = decideQueueLocal(jobs, { cfg, now, trackerOn: tracker.enabled });
  const running = local.running.map(asJob);
  const tickets = decideQueueTickets(jobs, { read: local.read ? readTickets(jobs, local.read.assigned) : null, cfg, runningLabel: LABEL_RUNNING });
  // A job started before role briefs existed has only brief.md until its next report: write the rest now; a job whose lesson set cannot be read is left as it is.
  const names = queueBriefNames(running, cfg);
  for (const j of decideQueueBriefs(running, { names, present: running.map((r) => names.filter((n) => jobFileExists(r.id, n))) })) writeBrief(j);
  // A running job's files: those its intake says it lands in, else those its issue names. Unreadable reads as none.
  const readOrNull = (id: string, name: string): string | null => { const r = readTextFile(jobFilePath(id, name)); return r.ok ? r.text : null; };
  const runningTexts = running.map((j) => ({ intake: readOrNull(j.id, 'intake.md'), issue: readOrNull(j.id, 'issue.md') }));
  const lessons = readLessons();
  // A live headless orchestrator owns the queue; the skill reads this key and leaves the jobs alone.
  const runner = runnerLockState(readRunnerLock(), alive);
  // The runner's durable state is read only when no runner is live: decideQueuePlan reads it only then.
  const runnerState = runner.state === 'held' ? null : readRunnerStateText();
  const plan = decideQueuePlan(jobs, { cfg, now, local, tickets, runningTexts, lessons, runner, runnerState });
  const handoff = plan.handoff === null ? null : retroHandoff(plan.handoff, jobs);
  const plannerKey = plannerQueue(planner, jobs, plan.idle);
  const steps = running.map((job) => ({ job, step: stepOf(job) }));
  const learn = plan.toLearn.map(asJob).map((job) => ({ job, next: nextHint(job, plan.batch) }));
  for (const line of decideQueueReport(plan, { cfg, local, tickets, running: steps, ctx: NEXT_CTX, self: SELF, handoff, learn, fromTracker, runningLabel: LABEL_RUNNING, planner: plannerKey }).lines) say(line);
};

/** The lesson memory for queue, or unreadable: queue never fails on it. */
function readLessons(): { ok: true; value: unknown } | { ok: false } {
  try { return { ok: true, value: loadLessons() }; } catch { return { ok: false }; }
}
