// Part of factory/lib/core.mts, split by area: the commands area (#588), what the create command of the job program
// decides, and what starting a job decides (startJob, which create and the planner end in). Starting a job claims a
// ticket, makes a directory, asks git and the host, and cuts a worktree, and the next decision reads what each found, so
// the decisions come in phases: each takes the facts gathered so far. The policy itself is in plan.mts (which tickets
// skip intake), tickets.mts (local splits) and budget.mts (the instance's cap); these only say what follows from it.
// The intake and split commands are in intake.mts. Callers import from core.mts.
import { TERMINAL } from '../config/index.mts';
import { instanceBudget, instanceStop } from '../budget.mts';
import { decideTicketIntake, decideTrackerChildIntake, renderPrescopedIntake } from '../plan.mts';
import { sourceKeyOf } from '../recurrence.mts';
import { localSplitStatus, ticketId } from '../tickets.mts';
import { ticketRef } from '../base.mts';
import { slugify } from '../paths.mts';
import { isOneOf } from '../values.mts';
import type { Config } from '../config-types.mts';
import type { AcceptedFields } from '../plan.mts';
import type { TicketId } from '../tickets.mts';
import type { HistoryEntry, Job, JobClaim, JobVerdict } from '../types.mts';
import type { FlagInput, JobFileWrite, Refusal } from './feedback.mts';

/** A job as the job list gives it: any job.json with an id, never changed here. */
export type ListedCommandJob = Readonly<Job & { id: string }>;

/** A pre-scoped job's plan as startJob takes it: decideTicketIntake's stage and fields, the history note, and the intake.md text. */
export interface PlannedStart {
  readonly stage: 'design' | 'spec';
  readonly fields: AcceptedFields;
  readonly note: string;
  readonly intakeText: string;
}

/** The job create starts (startJob's input): its ticket (null: a local job), url, title, issue.md text, whether setup runs, its plan, and the fields a ticket's child adds. */
export interface StartRequest {
  readonly issue: TicketId | null;
  readonly url: unknown;
  readonly title: string | undefined;
  readonly issueText: string;
  readonly setup: boolean;
  readonly planned: PlannedStart | null;
  readonly extra?: Job;
}

/** What create reads from its command line: the words after it, and the flags it knows. */
export interface CreateInput {
  readonly words: readonly string[];
  readonly parent: FlagInput;
  readonly ticket: FlagInput;
  readonly title: FlagInput;
  readonly body: FlagInput;
  readonly noSetup: FlagInput;
}

/** create's first decision: a ticket of a local split (then decideTicketJob), a tracker ticket (then decideCreateIssue), a local job to start, or a refusal. */
export type CreateStart =
  | Refusal
  | { readonly kind: 'ticket'; readonly parent: string; readonly key: string }
  | { readonly kind: 'issue'; readonly issue: TicketId }
  | { readonly kind: 'start'; readonly start: StartRequest };

const CREATE_USAGE = 'Usage: create <issue-number>  |  create --title "..." [--body "..."]  |  create --parent <job> --ticket <key>';

/** The job create starts for a title and body (a tracker ticket's, or the flags'), or the usage refusal when there is no title. */
function startFrom(issue: TicketId | null, ticket: { readonly title: unknown; readonly body: unknown; readonly url: unknown }, setup: boolean, planned: PlannedStart | null): Refusal | { readonly kind: 'start'; readonly start: StartRequest } {
  const { title, body, url } = ticket;
  if (!title || typeof title !== 'string') return { kind: 'refuse', message: CREATE_USAGE };
  return { kind: 'start', start: { issue, url, title, issueText: `# ${title}\n\n${url ? `${url}\n\n` : ''}${String(body || '(no description)')}`, setup, planned } };
}

/**
 * Decides what create does from its command line: --parent or --ticket names a ticket of a local split (both must be
 * text, with no other word); a word must be a ticket id, whose ticket is read next; otherwise --title (and --body)
 * make a local job.
 */
export function decideCreate(input: CreateInput): CreateStart {
  if (input.parent !== undefined || input.ticket !== undefined) {
    const { parent, ticket } = input;
    if (input.words.length || typeof parent !== 'string' || typeof ticket !== 'string') return { kind: 'refuse', message: CREATE_USAGE };
    return { kind: 'ticket', parent, key: ticket };
  }
  const [word] = input.words;
  if (word) {
    const id = ticketId(word);
    return id === null ? { kind: 'refuse', message: CREATE_USAGE } : { kind: 'issue', issue: id };
  }
  // --body with no value names no description (#596).
  if (input.body === true) return { kind: 'refuse', message: CREATE_USAGE };
  return startFrom(null, { title: input.title, body: input.body || '', url: null }, !input.noSetup, null);
}

/** Decides whether a tracker ticket already has a job that is not finished (which is reported, nothing made), or its ticket is read next. */
export function decideCreateIssue(issue: TicketId, input: { readonly jobs: readonly ListedCommandJob[] }): { readonly kind: 'exists'; readonly job: ListedCommandJob; readonly message: string } | { readonly kind: 'read-ticket' } {
  const existing = input.jobs.find((j) => j.issue === issue && !isOneOf(TERMINAL, j.stage));
  return existing ? { kind: 'exists', job: existing, message: `Job already exists for issue ${ticketRef(issue)}.` } : { kind: 'read-ticket' };
}

/** What create read for a tracker ticket: the ticket, every job, whether setup runs (--no-setup), the config and the time. */
export interface CreateTicketInput {
  readonly ticket: { readonly title: unknown; readonly body: unknown; readonly url: unknown };
  readonly jobs: readonly ListedCommandJob[];
  readonly noSetup: FlagInput;
  readonly cfg: Config;
  readonly now: number;
}

/** A start that may first say why the job runs intake after all (`say`, null: nothing to say), then starts it or refuses. */
export interface SaidStart {
  readonly say: string | null;
  readonly then: Refusal | { readonly kind: 'start'; readonly start: StartRequest };
}

/**
 * Decides the job for a tracker ticket: a split's child is planned from the classification its parent job recorded
 * (decideTrackerChildIntake), and any other ticket runs intake, said with the problems when there are any. The issue
 * body gives only its Factory-Source key (sourceKeyOf) for the recurrence check. A ticket with no title is refused.
 */
export function decideCreateTicket(issue: TicketId, input: CreateTicketInput): SaidStart {
  const { title, body } = input.ticket;
  const { jobs } = input;
  const history = { self: { id: null, issue, sourceKey: sourceKeyOf(body) }, jobs, at: new Date(input.now).toISOString() };
  const decided = decideTrackerChildIntake(issue, jobs, input.cfg, history);
  let planned: PlannedStart | null = null;
  let say: string | null = null;
  if (!decided.skip) {
    if (decided.problems) say = `Issue ${ticketRef(issue)} starts at intake: ${decided.problems.join(' ')}`;
  } else {
    const { key, parent } = decided;
    planned = {
      stage: decided.stage,
      fields: decided.fields,
      note: `intake skipped: ticket "${key}" was pre-scoped by job ${parent.id}`,
      intakeText: renderPrescopedIntake({ title, key, parentId: parent.id, parentTitle: parent.title, parentIssue: parent.issue, issue, classification: decided.classification }),
    };
  }
  return { say, then: startFrom(issue, input.ticket, !input.noSetup, planned) };
}

/** What create --parent read: the ticket's key, every job, whether setup runs (--no-setup), the config and the time. */
export interface TicketJobInput {
  readonly key: string;
  readonly jobs: readonly ListedCommandJob[];
  readonly noSetup: FlagInput;
  readonly cfg: Config;
  readonly now: number;
}

/**
 * create --parent's decision: a refusal, an error in the facts (`throw`), a job the ticket already has (`lead`, then
 * that job's NEXT hint, is said), or the ticket's job to start.
 */
export type TicketJobStart =
  | Refusal
  | { readonly kind: 'throw'; readonly message: string }
  | { readonly kind: 'say-hinted'; readonly lead: string; readonly child: ListedCommandJob }
  | ({ readonly kind: 'start' } & SaidStart);

/**
 * Decides create --parent <job> --ticket <key>: a local split's ticket starts its own local job once its dependencies
 * merged. A ticket that has a job, waits on another, or was dropped with one it depends on starts nothing. A ticket the
 * decompose agent rated is planned now (decideTicketIntake); one without a usable rating runs intake, said with the
 * problems when there are any.
 */
export function decideTicketJob(parent: ListedCommandJob, input: TicketJobInput): TicketJobStart {
  const { key, jobs } = input;
  const status = localSplitStatus(parent, jobs);
  if (!status) return { kind: 'refuse', message: `Job ${parent.id} is not split into local tickets.` };
  const byKey = new Map(status.tickets.map((t) => [t.key, t]));
  const t = byKey.get(key);
  if (!t) return { kind: 'refuse', message: `Job ${parent.id} has no ticket "${key}". Its tickets: ${status.tickets.map((x) => x.key).join(', ')}.` };
  if (t.child) {
    const child = jobs.find((j) => j.id === t.child);
    // localSplitStatus names a child only when it found that job among these.
    if (child === undefined) return { kind: 'throw', message: `Ticket "${key}"'s job ${t.child} is not among the jobs.` };
    const retry = child.stage === 'rejected' ? ' A rejected ticket is not retried; start a new job with create --title if it is still wanted.' : '';
    return { kind: 'say-hinted', lead: `Job already exists for ticket "${key}": ${child.id} (stage ${child.stage}).${retry}\n`, child };
  }
  if (t.state === 'waiting') {
    const deps = t.waitingOn.map((d) => { const dep = byKey.get(d); return dep?.child ? `${d} (${dep.child}, ${jobs.find((j) => j.id === dep.child)?.stage})` : `${d} (not started)`; });
    return { kind: 'refuse', message: `Ticket "${key}" cannot start yet: it waits on ${deps.join(', ')}.` };
  }
  if (t.state === 'dropped') return { kind: 'refuse', message: `Ticket "${key}" will not start: it depends on "${t.droppedBecause}", which was ${byKey.get(String(t.droppedBecause))?.state}.` };
  const entry = parent.tickets?.find((x) => x.key === key);
  // localSplitStatus read the ticket from these same tickets.
  if (entry === undefined) return { kind: 'throw', message: `Job ${parent.id} has no ticket "${key}".` };
  const issueText = `# ${t.title}\n\n${entry.body}\n\n---\nPart of job ${parent.id} (${parent.title}), ticket "${key}".`;
  // A ticket the decompose agent rated is planned now; one without a usable rating runs intake.
  const history = { self: { id: null, issue: null, sourceKey: sourceKeyOf(issueText) }, jobs, at: new Date(input.now).toISOString() };
  const decided = decideTicketIntake(entry, input.cfg, history);
  const say = !decided.skip && decided.problems ? `Ticket "${key}" starts at intake: ${decided.problems.join(' ')}` : null;
  const planned: PlannedStart | null = decided.skip ? {
    stage: decided.stage,
    fields: decided.fields,
    note: `intake skipped: ticket "${key}" was pre-scoped by job ${parent.id}`,
    intakeText: renderPrescopedIntake({ title: t.title, key, parentId: parent.id, parentTitle: parent.title, classification: entry.classification }),
  } : null;
  return {
    kind: 'start',
    say,
    then: {
      kind: 'start',
      start: {
        issue: null, url: null, title: t.title, setup: !input.noSetup, planned, issueText,
        extra: { parent: parent.id, ticket: key, dependsOn: (entry.dependsOn ?? []).map((d) => byKey.get(d)?.child) },
      },
    },
  };
}

/** What starting a job reads first: its ticket (null: a local job), title, plan, every job, whether the code host is on, the config and the time. */
export interface JobStartInput {
  readonly issue: TicketId | null;
  readonly title: string | undefined;
  readonly planned: PlannedStart | null;
  readonly jobs: readonly ListedCommandJob[];
  readonly codeHostEnabled: boolean;
  readonly cfg: Config;
  readonly now: number;
}

/**
 * How a job starts, in this order: the lesson set made from the memory (`freeze`, null: none), the ticket claimed
 * (`claim`, null: none), the id named (a ticket's id, or the next local id from the job folders' names, decideJobId),
 * and whether origin is asked for (`asksOrigin`: only a ticket's job on an enabled code host may get a pull request).
 */
export interface JobStart {
  readonly kind: 'start';
  readonly freeze: AcceptedFields | null;
  readonly claim: TicketId | null;
  readonly id: { readonly kind: 'issue'; readonly base: string } | { readonly kind: 'local'; readonly slug: string };
  readonly asksOrigin: boolean;
}

/**
 * Decides whether a job may start: not while the instance is over its spending cap (instanceBudget). A planned job's
 * lesson set is made before its directory is claimed, and a ticket's job claims its ticket.
 */
export function decideJobStart(input: JobStartInput): Refusal | JobStart {
  const spent = instanceStop(instanceBudget(input.jobs, input.cfg, input.now));
  if (spent) return { kind: 'refuse', message: spent };
  const { issue } = input;
  const slug = slugify(input.title);
  return {
    kind: 'start',
    freeze: input.planned ? input.planned.fields : null,
    claim: issue || null,
    id: issue ? { kind: 'issue', base: `${issue}-${slug}` } : { kind: 'local', slug },
    asksOrigin: Boolean(issue && input.codeHostEnabled),
  };
}

/** The id tried `n`-th (from 2) when the directory of `base`, and of each earlier try, is already there. */
export function rerunJobId(base: string, n: number): string {
  return `${base}-r${n}`;
}

/** A start that stops: the claimed directory removed first (`removeDir`), the ticket's claim released (`release`), then the message. */
export interface StartStop {
  readonly kind: 'refuse';
  readonly removeDir: boolean;
  readonly release: boolean;
  readonly message: string;
}

/**
 * Decides what making the job's directory did (`error`: the code it failed with, null when it was made): the directory
 * is the claim, so two creates that picked the same id cannot both write it. A failure releases the ticket's claim.
 */
export function decideJobDirClaim(input: { readonly id: string; readonly error: string | null; readonly holdsClaim: boolean }): { readonly kind: 'claimed' } | StartStop {
  const { id, error } = input;
  if (error === null) return { kind: 'claimed' };
  const message = error === 'EEXIST' ? `Job ${id} is being created by another command. Run queue again.` : `Could not claim the job directory for ${id}: ${error}`;
  return { kind: 'refuse', removeDir: false, release: input.holdsClaim, message };
}

/**
 * Decides how the job's base is read once the base branch is picked: a job with origin (`remote`) fetches the base and
 * verifies origin/<base>, which it then merges into; a local job reads nothing more.
 */
export function decideStartBase(input: { readonly remote: boolean; readonly base: string }): { readonly kind: 'remote'; readonly fetch: readonly string[]; readonly verify: readonly string[] } | { readonly kind: 'local' } {
  const { base } = input;
  return input.remote ? { kind: 'remote', fetch: ['fetch', 'origin', base], verify: ['rev-parse', '--verify', '--quiet', `origin/${base}`] } : { kind: 'local' };
}

/** The job's branch, the ref it merges into, and the git arguments that cut its worktree from that ref. */
export interface StartWorktree {
  readonly branch: string;
  readonly baseRef: string;
  readonly add: readonly string[];
}

/**
 * Decides the job's branch and the ref it merges into (baseRef): origin/<base> for a job whose origin/<base> was
 * verified (one that gets a pull request), the local base otherwise; its worktree is cut from there.
 */
export function decideStartWorktree(input: { readonly id: string; readonly base: string; readonly verified: boolean; readonly worktree: string }): StartWorktree {
  const baseRef = input.verified ? `origin/${input.base}` : input.base;
  const branch = `factory/${input.id}`;
  return { branch, baseRef, add: ['worktree', 'add', '-b', branch, input.worktree, baseRef] };
}

/** Decides what a failed `git worktree add` (its error) does: the claimed directory is removed (best effort), the claim released, and the start stops. */
export function decideWorktreeAdded(input: { readonly ok: boolean; readonly err: string; readonly holdsClaim: boolean }): { readonly kind: 'made' } | StartStop {
  return input.ok ? { kind: 'made' } : { kind: 'refuse', removeDir: true, release: input.holdsClaim, message: `Could not create worktree: ${input.err}` };
}

/** A job as startJob saves it first: every field a job.json the job program writes has from its first save. */
export type StartedJob = Job & {
  id: string; history: HistoryEntry[]; stage: string; worktree: string | null; branch: string; base: string; baseRef: string; round: number; specRound: number; gateFailures: number;
  verdicts: Record<string, Record<string, JobVerdict>>; reviewers: { name: string; model?: unknown }[]; usage: unknown[]; surfaces: unknown[];
};

/** What the new job is made of: the start, its id, branch, base and worktree, the claim it holds, the worker running it (byWorker), the labels, the picked base's note, the config and the time. */
export interface NewJobInput {
  readonly id: string;
  readonly issue: TicketId | null;
  readonly url: unknown;
  readonly title: string | undefined;
  readonly issueText: string;
  readonly setup: boolean;
  readonly planned: PlannedStart | null;
  readonly extra: Job;
  readonly wait: { readonly waitingFor: string; readonly reason: string } | null;
  readonly branch: string;
  readonly base: string;
  readonly baseRef: string;
  readonly worktree: string;
  readonly claim: JobClaim | null;
  readonly worker: { readonly by?: string };
  readonly labels: { readonly running: string; readonly human: string };
  readonly pickNote: string | null;
  readonly cfg: Config;
  readonly now: number;
}

/**
 * A new job, applied in this order: its lesson set written (when one was made), the files written, the job saved,
 * setup run (none, the commands detectSetup finds in the worktree, or the configured ones), the labels added, the
 * comment posted, and the report: `lead`, then the atlas refresh's note, then `tail`.
 */
export interface NewJob {
  readonly job: StartedJob;
  readonly files: readonly JobFileWrite[];
  readonly setup: { readonly kind: 'none' } | { readonly kind: 'detect' } | { readonly kind: 'run'; readonly commands: readonly string[] };
  readonly labels: readonly string[];
  readonly comment: string;
  readonly report: { readonly lead: string; readonly tail: string };
}

/** A ticket's url as job.json keeps it: a string or null as the tracker gave it, and nothing (no key) for any other value. */
const urlOf = (v: unknown): string | null | undefined => (typeof v === 'string' || v === null ? v : undefined);

/**
 * Decides the job startJob saves: in intake, or for a pre-scoped ticket planned at design or spec, or with `wait` in
 * needs-human from its first save (prevStage intake: a planner pick waiting for approval). It records the issue text's
 * Factory-Source key as sourceKey (sourceKeyOf) and the claim it holds.
 */
export function decideNewJob(input: NewJobInput): NewJob {
  const { id, issue, title, issueText, planned, wait, branch, base, baseRef, worktree, claim, cfg } = input;
  const now = new Date(input.now).toISOString();
  const stage = wait ? 'needs-human' : planned ? planned.stage : 'intake';
  const job: StartedJob = {
    id, issue, url: urlOf(input.url), title, source: issue ? 'issue' : 'local', sourceKey: sourceKeyOf(issueText), branch, base, baseRef, worktree,
    stage, prevStage: wait ? 'intake' : null, waitingFor: wait ? wait.waitingFor : null, ...(wait ? { blockedReason: wait.reason } : {}), round: 1, baseRounds: 0, specRound: 1, risk: null, pain: null, surfaces: [], reviewers: [],
    type: null, plan: null, mistakes: [], learn: null, verdicts: {}, gateFailures: 0, gateSignatures: [], specSignatures: [], settledSpecRounds: [], specCheckRounds: [], reviewSignatures: [], sloppyWork: [], usage: [], pr: null, attribution: { exemptHead: null }, createdAt: now, updatedAt: now,
    history: [{ ...(wait ? { stage, at: now, note: wait.reason } : planned ? { stage, at: now, note: planned.note } : { stage, at: now }), ...input.worker }], ...planned?.fields, ...input.extra,
    ...(claim ? { claim } : {}),
  };
  const prefix = cfg.tracker.commandPrefix;
  return {
    job,
    files: [{ name: 'issue.md', content: issueText }, ...(planned ? [{ name: 'intake.md', content: planned.intakeText }] : [])],
    setup: !input.setup ? { kind: 'none' } : cfg.setup === null ? { kind: 'detect' } : { kind: 'run', commands: cfg.setup },
    labels: wait ? [input.labels.running, input.labels.human] : [input.labels.running],
    comment: `picked up. ${wait ? 'Waiting for a person before intake.' : `Starting ${job.stage}.`} To answer the factory while it waits on you, comment here starting with \`${prefix}\`: \`${prefix} approve\`, \`${prefix} reject <why>\`, or \`${prefix} <your answer or feedback>\`.`,
    report: { lead: `Created job ${id} on branch ${branch}.`, tail: input.pickNote ? `\n${input.pickNote}` : '' },
  };
}

/** One setup command as it ran: the command, its exit code, and the last 60 lines of its output (tail(out, 60)). */
export interface SetupRun {
  readonly cmd: string;
  readonly code: number;
  readonly outTail: string;
}

/** Decides what setup leaves behind: setup-failed.md naming each command that failed with its output, or nothing when every one passed. */
export function decideSetupFailed(runs: readonly SetupRun[]): JobFileWrite | null {
  const failed = runs.filter((r) => r.code !== 0);
  if (!failed.length) return null;
  return { name: 'setup-failed.md', content: failed.map((f) => `## \`${f.cmd}\` exited ${f.code}\n\n\`\`\`\n${f.outTail}\n\`\`\``).join('\n\n') };
}
