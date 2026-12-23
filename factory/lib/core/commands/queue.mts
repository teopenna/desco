// Part of factory/lib/core.mts, split by area: the commands area (#588), what the queue command of the job program
// decides (factory/cli/job/queue.mts): which ticket comments it acts on, which jobs it holds at their cap, what it
// reads from the tracker, which briefs it writes, and what it reports. queue reads, acts, then reads again, so it
// decides in phases, one function per phase, each taking the facts gathered so far. Callers import from core.mts.
import { TERMINAL } from '../config/index.mts';
import { budgetHold, instanceBudget, instanceStop } from '../budget.mts';
import { trustedComment } from '../jira.mts';
import { lessonsToFile, promotionTicket, retroBatch } from '../memory/index.mts';
import { readRunnerState, renderNextStep } from '../next/index.mts';
import { currentPick } from '../planner.mts';
import { sloppyTally, stalledJobs } from '../spend/index.mts';
import { renderBriefs } from '../text/index.mts';
import { compareTicketIds, countsAsRunning, jobFiles, localSplitStatus, parseDependencies, parseTrackerCommand, pathsIn, planStarts } from '../tickets.mts';
import { dig, isOneOf, timeOf } from '../values.mts';
import type { InstanceBudget } from '../budget.mts';
import type { Config } from '../config-types.mts';
import type { RetroBatch } from '../memory/index.mts';
import type { NextContext, NextStep, RunnerLock } from '../next/index.mts';
import type { HeldBack, PendingIssue, ReadyTicket, StartRef, TicketId } from '../tickets.mts';
import type { Job } from '../types.mts';
import type { StatusJob } from './status.mts';
import type { SayLines } from './team.mts';

const terminal = (stage: unknown): boolean => isOneOf(TERMINAL, stage);

/** A tracker read: its value, or the short text it failed with (hosts.mts's Attempt). */
export type Attempted<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly err: string };

// ---------------------------------------------------------------- ticket comments

/** One comment on a ticket, as the tracker gives it. */
export interface QueueComment {
  readonly id: unknown;
  readonly body: unknown;
  readonly createdAt: unknown;
  readonly author: unknown;
  readonly role: unknown;
}

/**
 * What a ticket comment makes queue do: nothing, or mark comment `seen` on the job (loaded again first when `reload`)
 * and run `command` with `words` and `flags` on the job's behalf, reporting `action` by `by`.
 */
export type TrackerCommentDecision =
  | { readonly kind: 'none' }
  | {
    readonly kind: 'act';
    readonly seen: unknown;
    readonly reload: boolean;
    readonly command: 'approve-human' | 'reject' | 'feedback';
    readonly words: readonly string[];
    readonly flags: Readonly<Record<string, string>>;
    readonly action: 'approve' | 'reject' | 'feedback';
    readonly by: unknown;
  };

/** What queue reports for a ticket comment it acted on. */
export interface TrackerActionRow {
  readonly job: string;
  readonly by: unknown;
  readonly action: string;
  readonly ok: boolean;
  readonly result: string | undefined;
}

/**
 * Decides which trusted ticket comment, if any, queue acts on for a job: the first command said after the factory last
 * spoke on the ticket (by position, so this machine's clock need not agree with the tracker's; by time when the factory
 * never spoke), not the one already seen. With `veto` (a running pick, #385), only a reject counts, read from every
 * comment after the job's first own comment so a reject between two steps is not hidden, and the job is loaded again
 * before the comment is marked seen, as other commands may have saved it.
 */
export function decideTrackerComment(job: StatusJob, input: { readonly comments: readonly QueueComment[]; readonly veto: boolean; readonly cfg: Config }): TrackerCommentDecision {
  const { comments, veto, cfg } = input;
  const startsWith = (body: unknown, head: string): boolean => typeof body === 'string' && body.startsWith(head);
  const own = veto ? comments.findIndex((c) => startsWith(c.body, `**Factory** (job \`${job.id}\`)`)) : comments.findLastIndex((c) => startsWith(c.body, '**Factory**'));
  const since = timeOf((veto ? job.history?.[0] : job.history?.at(-1))?.at);
  for (const c of comments.slice(own + 1)) {
    if (own < 0 && timeOf(c.createdAt) <= since) continue;
    if (c.id === job.trackerSeen || !trustedComment(c, cfg)) continue;
    const cmd = parseTrackerCommand(c.body, cfg.tracker.commandPrefix);
    if (!cmd || (veto && cmd.action !== 'reject')) continue;
    return {
      kind: 'act', seen: c.id, reload: veto, command: cmd.action === 'approve' ? 'approve-human' : cmd.action,
      words: cmd.action === 'feedback' ? [job.id, cmd.text] : [job.id],
      flags: cmd.action === 'reject' ? { reason: cmd.text || 'Rejected on the ticket' } : {},
      action: cmd.action, by: c.author,
    };
  }
  return { kind: 'none' };
}

/** What queue reports for the comment it acted on: the job, who said it, the action, and the first line of what the command said. */
export function trackerActionRow(job: StatusJob, act: { readonly action: string; readonly by: unknown }, done: { readonly ok: boolean; readonly out: string }): TrackerActionRow {
  return { job: job.id, by: act.by, action: act.action, ok: done.ok, result: done.out.split('\n')[0] };
}

// ---------------------------------------------------------------- before the report: answers, veto, holds

/** Decides whose ticket comments queue reads for an answer: each job waiting on a human that has an issue, with the tracker on. */
export function decideQueueAnswers<J extends StatusJob>(jobs: readonly J[], input: { readonly trackerOn: boolean }): J[] {
  return input.trackerOn ? jobs.filter((x) => x.stage === 'needs-human' && x.issue) : [];
}

/**
 * Decides whether queue reads the current pick's ticket for a veto (#385): with the planner and the tracker on, the
 * pick (currentPick) when it has an issue and is neither finished nor in approve; otherwise null.
 */
export function decideQueueVeto(jobs: readonly StatusJob[], input: { readonly plannerOn: boolean; readonly trackerOn: boolean }): Job | null {
  const pick = input.plannerOn && input.trackerOn ? currentPick(jobs) : null;
  return pick?.issue && !terminal(pick.stage) && pick.stage !== 'approve' ? pick : null;
}

/** Decides which jobs queue holds at their cap, as report would hold them (a job resumed after an interruption), and why. */
export function decideQueueHolds<J extends StatusJob>(jobs: readonly J[], cfg: Config): { readonly job: J; readonly reason: string }[] {
  return jobs.flatMap((job) => { const hold = budgetHold(job, cfg); return hold ? [{ job, reason: hold.reason }] : []; });
}

// ---------------------------------------------------------------- what queue reads

/** A local split's ticket that is ready to start, as queue lists it. */
export interface PendingTicket {
  readonly parent: string;
  readonly key: string;
  readonly title: string | undefined;
}

/** What queue knows before it reads the tracker: the instance's spend, the jobs at work, the local splits, and what to read. */
export interface QueueLocal<J extends StatusJob> {
  readonly spend: InstanceBudget;
  /** Why no job may start (instanceStop), or null. */
  readonly spent: string | null;
  readonly active: readonly J[];
  /** The jobs that hold a slot (countsAsRunning). */
  readonly running: readonly J[];
  readonly pendingTickets: readonly PendingTicket[];
  readonly ticketCandidates: readonly ReadyTicket[];
  readonly localBlocked: readonly (PendingTicket & { readonly waitingOn: unknown })[];
  readonly tracking: readonly { readonly id: string; readonly title: unknown; readonly summary: unknown }[];
  /** What to read from the tracker: nothing when it is off; with team.assignedOnly, the tickets assigned to this person too. */
  readonly read: { readonly assigned: boolean } | null;
}

/**
 * Decides what queue knows from the jobs alone, once the holds are saved: the instance's spend, the active and running
 * jobs, the local splits' tickets (which work with the tracker off: a ticket becomes a local job once every dependency
 * merged), and what to read from the tracker.
 */
export function decideQueueLocal<J extends StatusJob>(jobs: readonly J[], input: { readonly cfg: Config; readonly now: number; readonly trackerOn: boolean }): QueueLocal<J> {
  const spend = instanceBudget(jobs, input.cfg, input.now);
  const pendingTickets: PendingTicket[] = [];
  const ticketCandidates: ReadyTicket[] = [];
  const localBlocked: (PendingTicket & { waitingOn: unknown })[] = [];
  const tracking: { id: string; title: unknown; summary: unknown }[] = [];
  for (const p of jobs) {
    const s = localSplitStatus(p, jobs);
    if (!s?.open) continue;
    tracking.push({ id: p.id, title: p.title, summary: s.summary });
    for (const t of s.tickets) {
      if (t.state === 'ready') {
        pendingTickets.push({ parent: p.id, key: t.key, title: t.title });
        ticketCandidates.push({ parent: p.id, key: t.key, title: t.title, files: pathsIn(p.tickets?.find((x) => x.key === t.key)?.body) });
      }
      if (t.state === 'waiting') localBlocked.push({ parent: p.id, key: t.key, title: t.title, waitingOn: t.waitingOn });
    }
  }
  return {
    spend, spent: instanceStop(spend), active: jobs.filter((j) => !terminal(j.stage)), running: jobs.filter(countsAsRunning),
    pendingTickets, ticketCandidates, localBlocked, tracking,
    read: input.trackerOn ? { assigned: Boolean(dig(input.cfg, 'team', 'assignedOnly')) } : null,
  };
}

/** A ticket as readyTickets lists it; every field as the tracker sent it. */
export interface QueueTicket {
  readonly id: unknown;
  readonly title: unknown;
  readonly body: unknown;
  readonly labels: unknown;
}

/** Whether a ticket is open, and its labels, as ticketStatus reads it. */
export interface QueueTicketStatus {
  readonly open: boolean;
  readonly labels: unknown;
}

/** Does a listed ticket have an id a ticket can have (a number or a string)? */
const hasTicketId = <T extends { readonly id: unknown }>(t: T): t is T & { readonly id: TicketId } => typeof t.id === 'number' || typeof t.id === 'string';

/** A ticket's labels as the tracker gave them, as a list: what is not a list holds none. */
const labelsOf = (labels: unknown): unknown[] => (Array.isArray(labels) ? labels : []);

/** The ready tickets queue considers, in id order: those with an id, not already a job here, and assigned to this person when only those count. */
function considered(jobs: readonly StatusJob[], ready: readonly QueueTicket[], assigned: Attempted<readonly unknown[]> | null): (QueueTicket & { readonly id: TicketId })[] {
  const mine = new Set(jobs.filter((j) => !terminal(j.stage)).map((j) => j.issue).filter(Boolean));
  // In team mode each person's factory takes only the tickets assigned to them (E6.1); an unreadable list offers none.
  const mineOnly = assigned ? new Set(assigned.ok ? assigned.value : []) : null;
  return ready.filter(hasTicketId).sort((a, b) => compareTicketIds(a.id, b.id)).filter((i) => !mine.has(i.id) && (!mineOnly || mineOnly.has(i.id)));
}

/** The issues of the jobs that finished. */
const finishedIssues = (jobs: readonly StatusJob[]): Set<unknown> => new Set(jobs.filter((j) => terminal(j.stage)).map((j) => j.issue).filter(Boolean));

/**
 * Decides which ready tickets queue asks the tracker about one by one, in this order: those this factory already
 * finished a job for. The tracker's label search lags by a few seconds, so such a ticket is believed queued again only
 * once the ticket itself says so.
 */
export function decideQueueRechecks(jobs: readonly StatusJob[], input: { readonly ready: readonly QueueTicket[]; readonly assigned: Attempted<readonly unknown[]> | null }): TicketId[] {
  const finished = finishedIssues(jobs);
  return considered(jobs, input.ready, input.assigned).filter((i) => finished.has(i.id)).map((i) => i.id);
}

/** What queue read from the tracker: readyTickets failed, or the ready tickets with what was read after them. */
export type QueueTicketsRead =
  | { readonly kind: 'unread'; readonly err: string }
  | {
    readonly kind: 'read';
    readonly ready: readonly QueueTicket[];
    readonly open: Attempted<readonly unknown[]>;
    /** The tickets assigned to this person, read only with team.assignedOnly. */
    readonly assigned: Attempted<readonly unknown[]> | null;
    /** ticketStatus of each ticket decideQueueRechecks named, in its order. */
    readonly statuses: readonly Attempted<QueueTicketStatus>[];
  };

/** An issue as queue lists it: its id and title as the tracker gave them. */
export interface QueueIssue {
  readonly number: TicketId;
  readonly title: unknown;
}

/** The tracker's tickets as queue sorts them. */
export interface QueueTickets {
  readonly pending: readonly QueueIssue[];
  readonly issueCandidates: readonly PendingIssue[];
  readonly blocked: readonly (QueueIssue & { readonly waitingOn: readonly TicketId[] })[];
  readonly claimedElsewhere: readonly QueueIssue[];
  readonly warning: string | null;
}

/**
 * Decides what the tracker's ready tickets are to queue: a ticket another factory carries the running label for is
 * claimed elsewhere (two runs must never do the same work), one with an open dependency is blocked, any other is
 * pending; a finished one counts only when the tracker says it is open and labelled again. A failed read is a warning.
 */
export function decideQueueTickets(jobs: readonly StatusJob[], input: { readonly read: QueueTicketsRead | null; readonly cfg: Config; readonly runningLabel: string }): QueueTickets {
  const pending: QueueIssue[] = [];
  const issueCandidates: PendingIssue[] = [];
  const blocked: (QueueIssue & { waitingOn: TicketId[] })[] = [];
  const claimedElsewhere: QueueIssue[] = [];
  const { read } = input;
  if (read === null) return { pending, issueCandidates, blocked, claimedElsewhere, warning: null };
  if (read.kind === 'unread') return { pending, issueCandidates, blocked, claimedElsewhere, warning: `Could not read ${input.cfg.tracker.type === 'github' ? 'GitHub issues' : `the ${input.cfg.tracker.type} tracker's tickets`}: ${read.err}` };
  const open = new Set(read.open.ok ? read.open.value : []);
  const finished = finishedIssues(jobs);
  const statuses = [...read.statuses];
  for (const i of considered(jobs, read.ready, read.assigned)) {
    let labels = i.labels;
    if (finished.has(i.id)) {
      const now = statuses.shift();
      if (!now?.ok) continue;
      if (!now.value.open || !labelsOf(now.value.labels).includes(input.cfg.label)) continue;
      labels = now.value.labels;
    }
    const entry: QueueIssue = { number: i.id, title: i.title };
    const waitingOn = parseDependencies(i.body).filter((d) => d !== i.id && open.has(d));
    if (labelsOf(labels).includes(input.runningLabel)) claimedElsewhere.push(entry);
    else if (waitingOn.length) blocked.push({ ...entry, waitingOn });
    else {
      pending.push(entry);
      issueCandidates.push({ number: i.id, title: typeof i.title === 'string' ? i.title : undefined, files: pathsIn(`${i.title}\n${i.body ?? ''}`) });
    }
  }
  const warning = read.assigned && !read.assigned.ok ? `Could not read the tickets assigned to you, so none is offered: ${read.assigned.err}` : null;
  return { pending, issueCandidates, blocked, claimedElsewhere, warning };
}

// ---------------------------------------------------------------- briefs

/** The brief files every running job should have: those renderBriefs writes for the first running job, none when none runs. */
export function queueBriefNames(running: readonly StatusJob[], cfg: Config): string[] {
  const first = running[0];
  return first ? Object.keys(renderBriefs(first, [], cfg, [])) : [];
}

/**
 * Decides which running jobs queue writes the briefs of: a job started before role briefs existed has only brief.md
 * until its next report, so each one that lacks one of `names` (`present` holds, per running job, those it has).
 */
export function decideQueueBriefs<J extends StatusJob>(running: readonly J[], input: { readonly names: readonly string[]; readonly present: readonly (readonly string[])[] }): J[] {
  return running.filter((_, k) => input.names.some((n) => !(input.present[k] ?? []).includes(n)));
}

// ---------------------------------------------------------------- the plan and the report

/** What queue has worked out once every fact is read, before the planner is asked and the report is made. */
export interface QueuePlan<J extends StatusJob> {
  readonly slots: number;
  readonly starts: readonly StartRef[];
  readonly heldBack: readonly HeldBack[];
  readonly stalled: Readonly<Record<string, unknown>>;
  readonly unfiled: readonly { readonly id: unknown; readonly title: string | undefined }[];
  readonly batch: RetroBatch;
  /** The jobs the retro hand-off names, or null when no retro is due: at size 1 each job keeps its own hand-off, so the batch's next is the oldest job's. */
  readonly handoff: readonly string[] | null;
  readonly runner: { readonly pid: number; readonly since: string | null } | null;
  /** When no runner is live, how the last one stopped (its durable state, #127), so an idle factory still says why. */
  readonly lastHeadless: { readonly at: string; readonly stopped: unknown } | null;
  /** Whether the queue has nothing to do: what the planner offers work on. */
  readonly idle: boolean;
  /** The jobs that owe the factory a lesson. */
  readonly toLearn: readonly J[];
}

/** The facts queue plans from, read after the briefs are written. */
export interface QueuePlanInput<J extends StatusJob> {
  readonly cfg: Config;
  readonly now: number;
  readonly local: QueueLocal<J>;
  readonly tickets: QueueTickets;
  /** intake.md and issue.md of each running job, in local.running's order; null for one that cannot be read. */
  readonly runningTexts: readonly { readonly intake: string | null; readonly issue: string | null }[];
  /** The lesson memory, or unreadable: queue never fails on it. */
  readonly lessons: { readonly ok: true; readonly value: unknown } | { readonly ok: false };
  /** What the runner lock says (runnerLockState). */
  readonly runner: RunnerLock;
  /** The runner's durable state, read only when no runner is live. */
  readonly runnerState: string | null;
}

/**
 * Decides what queue starts and reports from: the free slots and the starts (planStarts, a running job's files being
 * those its intake says it lands in, else those its issue names), the stalled jobs, the lessons waiting for a check
 * that have no ticket, the retro batch, the live runner or how the last one stopped, and whether the queue is idle.
 */
export function decideQueuePlan<J extends StatusJob>(jobs: readonly J[], input: QueuePlanInput<J>): QueuePlan<J> {
  const { cfg, local, tickets } = input;
  const slots = Math.max(0, cfg.concurrency - local.running.length);
  const running = local.running.map((j, k) => ({ id: j.id, files: jobFiles({ intake: input.runningTexts[k]?.intake ?? null, issue: input.runningTexts[k]?.issue ?? null }) }));
  const plan = planStarts({ readyTickets: [...local.ticketCandidates], pendingIssues: [...tickets.issueCandidates], slots, running });
  const unfiled = input.lessons.ok ? lessonsToFile(input.lessons.value, cfg).map((l) => ({ id: l.id, title: promotionTicket(l, cfg)?.title })) : [];
  const batch = retroBatch(jobs, cfg);
  const runner = input.runner.state === 'held' ? { pid: input.runner.pid, since: input.runner.since } : null;
  return {
    slots, starts: plan.starts, heldBack: plan.heldBack, stalled: stalledJobs(jobs, input.now), unfiled, batch,
    handoff: batch.due ? (batch.size === 1 ? batch.ids.slice(0, 1) : batch.ids) : null,
    runner, lastHeadless: runner ? null : readRunnerState(input.runnerState, input.now).lastRun,
    idle: !local.running.length && !plan.starts.length && !tickets.pending.length && !local.pendingTickets.length && batch.due !== true,
    toLearn: jobs.filter((j) => j.learn === 'pending'),
  };
}

/** The facts queue's report needs beside the plan: the job program's texts and what was done and read on the way. */
export interface QueueReportInput<J extends StatusJob> {
  readonly cfg: Config;
  readonly local: QueueLocal<J>;
  readonly tickets: QueueTickets;
  /** Each running job with its next step (stepOf), in local.running's order. */
  readonly running: readonly { readonly job: StatusJob; readonly step: NextStep }[];
  readonly ctx: NextContext;
  /** How the job script is run (SELF), for the commands queue says to run. */
  readonly self: string;
  /** The retro hand-off for plan.handoff, or null without one. */
  readonly handoff: string | null;
  /** The jobs that owe a lesson, each with its NEXT: hint (nextHint). */
  readonly learn: readonly { readonly job: StatusJob; readonly next: string }[];
  readonly fromTracker: readonly TrackerActionRow[];
  readonly runningLabel: string;
  /** queue's planner key and problems (plannerQueue). */
  readonly planner: { readonly key: unknown; readonly problems: readonly string[] };
}

/** Decides what queue prints: one JSON object of the slots, the jobs at work and waiting, what to start now and why not, and the planner's word; a list with nothing in it is left out, but for those every queue has. */
export function decideQueueReport<J extends StatusJob>(plan: QueuePlan<J>, input: QueueReportInput<J>): SayLines {
  const { cfg, local, tickets, self } = input;
  const { spend, spent } = local;
  const { pending, blocked, claimedElsewhere, warning } = tickets;
  const { pendingTickets, localBlocked, tracking } = local;
  const { batch, unfiled, runner, lastHeadless } = plan;
  const learnBatch = { pending: batch.pending, size: batch.size, cap: batch.cap, due: batch.due, next: input.handoff };
  const { key: plannerKey, problems: plannerProblems } = input.planner;
  return { kind: 'say', lines: [JSON.stringify({
    concurrency: cfg.concurrency,
    freeSlots: plan.slots,
    running: input.running.map(({ job: j, step }) => ({ id: j.id, stage: j.stage, round: j.round, next: renderNextStep(step, input.ctx), step, stalled: Object.hasOwn(plan.stalled, j.id) })),
    ...(batch.pending ? { learnBatch } : {}),
    toLearn: input.learn.map(({ job: j, next }) => ({ id: j.id, mistakes: j.mistakes?.length, sloppy: sloppyTally(j).reduce((n, row) => n + row.count, 0), next })),
    ...(unfiled.length ? { lessonsWithoutTicket: unfiled } : {}),
    needsHuman: local.active.filter((j) => j.stage === 'needs-human').map((j) => ({ id: j.id, title: j.title, reason: j.blockedReason })),
    pendingIssues: pending,
    ...(pendingTickets.length ? { pendingTickets } : {}),
    ...(blocked.length || localBlocked.length ? { blockedByDependencies: [...blocked, ...localBlocked] } : {}),
    ...(tracking.length ? { tracking } : {}),
    ...(claimedElsewhere.length ? { claimedElsewhere, claimedElsewhereNote: `These carry the "${input.runningLabel}" label but have no job here. Another factory is working on them; if none is, remove the label to release them.` } : {}),
    ...(input.fromTracker.length ? { fromTracker: input.fromTracker } : {}),
    ...(plan.heldBack.length ? { heldBack: plan.heldBack } : {}),
    ...(spend.state === 'warn' || spend.state === 'stop' ? { budget: { state: spend.state, day: spend.day, month: spend.month, note: spent ?? 'Over the warning share of this checkout\'s budget.' } } : {}),
    ...(spend.problems.length ? { budgetProblems: spend.problems } : {}),
    startNow: spent ? [] : plan.starts.map((st) => (!('number' in st) ? `${self} create --parent ${st.parent} --ticket ${st.key}` : `${self} create ${st.number}`)),
    ...(warning ? { warning } : {}),
    ...(runner ? { runner: { pid: runner.pid, since: runner.since } } : {}),
    ...(lastHeadless?.stopped ? { lastHeadlessRun: lastHeadless } : {}),
    ...(plannerKey ? { planner: plannerKey } : {}),
    ...(plannerProblems.length ? { plannerProblems } : {}),
  }, null, 2)] };
}
