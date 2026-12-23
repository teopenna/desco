// Part of factory/lib/core.mts, split by area: the commands area (#588), what the team, adopt, restore and record
// commands of the job program decide. Each function takes the facts its command gathered, and returns what the
// command must do, in order; the command (factory/cli/job/team.mts) only applies it. A command that learns a fact
// only from an effect (the shared jobs on origin, a ticket's comments, a git fetch) decides in phases, one function
// per phase. Callers import from core.mts.
import { TERMINAL } from '../config/index.mts';
import { ticketRef } from '../base.mts';
import { WORK_REF, claimHolder, isJobId, shareDecision, teamRows } from '../team.mts';
import { isOneOf } from '../values.mts';
import type { Claim } from '../team.mts';
import type { TicketId } from '../tickets.mts';
import type { Job, JobClaim } from '../types.mts';
import type { FlagInput, Refusal } from './feedback.mts';

/** One shared job record as the team commands read it from origin: its job and who shared it, each null when unreadable. */
export interface SharedJob<J extends Job = Job> {
  readonly id: string;
  readonly ref: string;
  readonly job: J | null;
  readonly shared: { readonly instance?: unknown } | null;
}

/** A first phase that only lets its command go on to read the jobs shared on origin, or refuses. */
export type ReadSharedStart = Refusal | { readonly kind: 'read-shared' };

/** What a git step of the command gave: whether it worked, and its error text. */
export interface StepResult {
  readonly ok: boolean;
  readonly err: string;
}

/** A command that says `lines`, one by one, and ends. */
export interface SayLines {
  readonly kind: 'say';
  readonly lines: readonly string[];
}

const terminal = (stage: unknown): boolean => isOneOf(TERMINAL, stage);
const noOrigin = (command: 'team' | 'adopt' | 'restore'): Refusal =>
  ({ kind: 'refuse', message: `${command} reads the jobs shared on origin, and this checkout has no origin remote.` });

// ---------------------------------------------------------------- team

/** Decides whether team can list the shared jobs: only from a checkout with an origin remote. */
export function decideTeamStart(input: { readonly originExists: boolean }): ReadSharedStart {
  return input.originExists ? { kind: 'read-shared' } : noOrigin('team');
}

/**
 * Decides what team shows of the shared jobs: every row (teamRows) as JSON with --json, a note when no job is
 * shared, and otherwise one line per job with its stage, id, instance, last update and whether it is here.
 */
export function decideTeam(input: { readonly records: readonly SharedJob[]; readonly localIds: readonly string[]; readonly json: FlagInput }): SayLines {
  const rows = teamRows([...input.records], input.localIds);
  if (input.json) return { kind: 'say', lines: [JSON.stringify(rows, null, 2)] };
  if (!rows.length) return { kind: 'say', lines: [`No job is shared yet. Each instance shares its jobs with team.share on.`] };
  return { kind: 'say', lines: rows.map((r) => `${String(r.stage ?? 'unreadable').padEnd(12)} ${r.id.padEnd(44)} ${String(r.instance ?? '?').padEnd(20)} ${r.updatedAt ?? ''}${r.here ? '  (here)' : ''}`) };
}

// ---------------------------------------------------------------- adopt

/** The first phase of adopt: a refusal, or go on to read the shared jobs for the job `id`. */
export type AdoptStart = Refusal | { readonly kind: 'read-shared'; readonly id: string };

/**
 * Decides whether adopt can look for the job: `id` must be a job id, the job must not be here already (`here`:
 * its job.json exists), and the checkout must have an origin remote.
 */
export function decideAdoptStart(id: string | undefined, input: { readonly here: boolean; readonly originExists: boolean }): AdoptStart {
  if (!isJobId(id)) return { kind: 'refuse', message: 'adopt takes the id of a shared job, as team lists it.' };
  if (input.here) return { kind: 'refuse', message: `Job ${id} is already here.` };
  if (!input.originExists) return noOrigin('adopt');
  return { kind: 'read-shared', id };
}

/** Whether adopt checks the ticket's claim before it takes the job: not at all, or by reading `issue`'s comments. */
export type AdoptClaimCheck = { readonly kind: 'none' } | { readonly kind: 'read-comments'; readonly issue: TicketId };

/** The second phase of adopt: a refusal, or the shared record and its job, and whether the ticket's claim is checked. */
export type AdoptFound<R extends SharedJob> =
  | Refusal
  | { readonly kind: 'adopt'; readonly record: R; readonly job: NonNullable<R['job']>; readonly claim: AdoptClaimCheck };

/** The settings adopt and takeClaim read before they touch a ticket's claim. */
export interface ClaimSettings {
  /** team.claim in the config, as set. */
  readonly claimOn: boolean;
  readonly trackerEnabled: boolean;
  /** Whether a coordinator's lease (FACTORY_LEASE) is set: the coordinator then owns the ticket. */
  readonly leased: boolean;
}

/**
 * Decides which shared record adopt takes: the one named `id`, refused when none is shared or its job cannot be
 * read. Its ticket's claim is checked when the job has a ticket, team.claim is on with a tracker, no coordinator's
 * lease is set and the job is still running.
 */
export function decideAdoptRecord<R extends SharedJob>(id: string, records: readonly R[], input: ClaimSettings & { readonly self: string }): AdoptFound<R> {
  const record = records.find((r) => r.id === id);
  const job = record?.job;
  if (!record || !job) return { kind: 'refuse', message: `No job ${id} is shared on origin${record ? ' in a readable form' : ''}. Run: ${input.self} team` };
  const issue = job.issue;
  const claim: AdoptClaimCheck = issue && input.claimOn && input.trackerEnabled && !input.leased && !terminal(job.stage) ? { kind: 'read-comments', issue } : { kind: 'none' };
  return { kind: 'adopt', record, job, claim };
}

/** What adopt does about the ticket's claim once it read the comments: a refusal, or take it, releasing `release` first when set. */
export type AdoptClaimStep = Refusal | { readonly kind: 'take'; readonly issue: TicketId; readonly release: Claim | null };

/** The facts adopt has once it read the ticket's comments. */
export interface AdoptClaimInput {
  readonly id: string;
  readonly issue: TicketId;
  /** This instance's name. */
  readonly me: string;
  readonly force: FlagInput;
  /** The tracker's answer: the comments, or the error. */
  readonly read: { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly err: string };
  /** The time the claim is judged at, in ms, and team.claimHours. */
  readonly now: number;
  readonly claimHours: number;
}

/**
 * Decides whether adopt may take the ticket's claim: refused when the comments cannot be read, or when another
 * instance holds a live claim and --force is not given; a live claim (this instance's own, or forced) is released
 * before this instance takes the ticket.
 */
export function decideAdoptClaim(input: AdoptClaimInput): AdoptClaimStep {
  const { id, issue, read } = input;
  if (!read.ok) return { kind: 'refuse', message: `Could not read ticket ${ticketRef(issue)}'s comments to take its claim: ${read.err}` };
  const holder = claimHolder(read.value, { now: input.now, claimHours: input.claimHours });
  if (holder && holder.instance !== input.me && !input.force) {
    return { kind: 'refuse', message: `Ticket ${ticketRef(issue)} is claimed by the factory instance ${holder.instance}. If it has stopped, run adopt ${id} --force to take the job over.` };
  }
  return { kind: 'take', issue, release: holder };
}

/** The last phase of adopt, in order: job.adoptedFrom, then the claim set or deleted, then the job saved and `message` reported. */
export interface AdoptFinish {
  readonly adoptedFrom: { readonly instance: unknown; readonly at: string };
  readonly claim: { readonly kind: 'set'; readonly claim: JobClaim } | { readonly kind: 'delete' };
  readonly message: string;
}

/**
 * Decides how an adopted job is marked once its files and worktree are in place: adopted from the instance that
 * shared it at `at` (an ISO time), holding the claim adopt took or none, and reported with its branch when it runs.
 */
export function decideAdoptFinish(input: { readonly id: string; readonly shared: { readonly instance?: unknown } | null; readonly live: boolean; readonly branch: unknown; readonly claim: JobClaim | null; readonly at: string }): AdoptFinish {
  const adoptedFrom = { instance: input.shared?.instance ?? null, at: input.at };
  return {
    adoptedFrom,
    claim: input.claim ? { kind: 'set', claim: input.claim } : { kind: 'delete' },
    message: `Adopted job ${input.id} from ${adoptedFrom.instance ?? 'another instance'}${input.live ? `, on branch ${input.branch}` : ''}.`,
  };
}

// ---------------------------------------------------------------- placing a shared job (adopt, restore)

/** Where a shared job goes: a running one fetches its work with `fetch` (git's arguments) and gets a worktree; a finished one gets none. */
export type Placement = { readonly kind: 'live'; readonly fetch: readonly string[] } | { readonly kind: 'finished' };

/** Decides whether a shared job is placed with its work: only while it is running, its work fetched into its branch. */
export function decidePlacement(id: string, job: { readonly stage: string; readonly branch: string }): Placement {
  return terminal(job.stage) ? { kind: 'finished' } : { kind: 'live', fetch: ['fetch', '-q', 'origin', `+${WORK_REF}${id}:refs/heads/${job.branch}`] };
}

/** The line of git's stderr that says what went wrong: the first that starts `fatal:` or `error:`, else the last line; git prints progress before it. */
function gitErrorLine(err: string): string {
  const lines = err.split('\n').map((l) => l.trim()).filter(Boolean);
  return lines.find((l) => l.startsWith('fatal:') || l.startsWith('error:')) ?? lines.at(-1) ?? 'git gave no reason';
}

/** Decides whether placing a running shared job goes on after its fetch or its worktree add: refused, with git's error line, when the step failed. */
export function decidePlacementStep(id: string, step: 'fetch' | 'worktree', result: StepResult): Refusal | { readonly kind: 'go' } {
  if (result.ok) return { kind: 'go' };
  return { kind: 'refuse', message: `${step === 'fetch' ? 'Could not fetch the work of' : 'Could not create the worktree for'} ${id}: ${gitErrorLine(result.err)}` };
}

/**
 * Decides which files of a shared record are written into the job folder, from git's list of its names (one per
 * line), in that order: not job.json (the command saves the job), not shared.json, and none shareDecision refuses
 * by its name.
 */
export function sharedJobFiles(listing: string): readonly string[] {
  return listing.split('\n').filter((name) => name && name !== 'job.json' && name !== 'shared.json' && shareDecision(name, '', () => []).share);
}

// ---------------------------------------------------------------- restore

/** Decides whether restore can read the shared jobs: team.share must be on, and the checkout must have an origin remote. */
export function decideRestoreStart(input: { readonly shareOn: boolean; readonly originExists: boolean }): ReadSharedStart {
  if (!input.shareOn) return { kind: 'refuse', message: 'restore needs team.share on: it reads the jobs this instance shared on origin.' };
  return input.originExists ? { kind: 'read-shared' } : noOrigin('restore');
}

/** What restore does: place and save each record's job, in order, then say `message`. */
export interface RestoreDecision<R extends SharedJob> {
  readonly kind: 'restore';
  readonly jobs: readonly { readonly record: R; readonly job: NonNullable<R['job']> }[];
  readonly message: string;
}

/**
 * Decides which shared jobs restore brings back: every readable one this instance (`me`) shared whose id this
 * checkout lacks (`here`, the ids under factory/jobs), in the order origin lists them.
 */
export function decideRestore<R extends SharedJob>(input: { readonly records: readonly R[]; readonly me: string; readonly here: readonly string[] }): RestoreDecision<R> {
  const here = new Set(input.here);
  const jobs = input.records.flatMap((record) => {
    const job = record.job;
    return job && record.shared?.instance === input.me && !here.has(record.id) ? [{ record, job }] : [];
  });
  const { me } = input;
  return {
    kind: 'restore',
    jobs,
    message: jobs.length ? `Restored ${jobs.length} job(s) of ${me}: ${jobs.map((j) => j.record.id).join(', ')}.` : `Nothing to restore: every job ${me} shared is here.`,
  };
}

// ---------------------------------------------------------------- record

/** The first phase of record: report that records are off, or read every job (for --pending) or the one named. */
export type RecordStart =
  | { readonly kind: 'report'; readonly message: string }
  | { readonly kind: 'list-pending' }
  | { readonly kind: 'load-one' };

/** Decides what record reads: nothing when records are off, every job with --pending, the job named otherwise. */
export function decideRecordStart(input: { readonly enabled: boolean; readonly pending: FlagInput }): RecordStart {
  if (!input.enabled) return { kind: 'report', message: 'Job records are off (records.enabled in factory/factory.config.json). Nothing published.' };
  return input.pending ? { kind: 'list-pending' } : { kind: 'load-one' };
}

/** The second phase of record: a refusal, a report that nothing is pending, or publish each job's record in order. */
export type RecordDecision<J extends Job> =
  | Refusal
  | { readonly kind: 'report'; readonly message: string }
  | { readonly kind: 'publish'; readonly jobs: readonly J[] };

/**
 * Decides whose records are published: with --pending, every job whose last publish is pending, of `jobs` (every
 * job here); otherwise `jobs` (the job `ref` named), refused when no job was named.
 */
export function decideRecord<J extends Job>(input: { readonly pending: FlagInput; readonly ref: string | undefined; readonly jobs: readonly J[]; readonly self: string }): RecordDecision<J> {
  const jobs = input.pending ? input.jobs.filter((j) => j.record?.pending) : input.jobs;
  if (!input.pending && !input.ref) return { kind: 'refuse', message: `Usage: ${input.self} record <job> | record --pending` };
  if (!jobs.length) return { kind: 'report', message: 'No record is pending.' };
  return { kind: 'publish', jobs };
}

/** The line record says for one job: its id, then what publishing its record gave. */
export const recordLine = (id: string, outcome: string): string => `[${id}] ${outcome}`;
