// The tracker (where tickets live) and the code host (where pull requests are opened, read and merged): which
// implementation a config chooses, and the one error their methods throw. Adapters live one file per provider.
import { join } from 'node:path';
import {
  hostChoice,
  pickBaseBranch,
} from './core.mts';
import {
  ROOT,
  gitTry,
} from './env.mts';
import { dig } from './core/values.mts';
import type { CodeHostType, TrackerType } from './core/config-types.mts';
import type { BaseBranchPick } from './core/host.mts';
import type { TicketId } from './core/tickets.mts';
import { azureCodeHost, azureTracker } from './azure.mts';
import { fakeTracker } from './fake-tracker.mts';
import { githubCodeHost, githubTracker } from './github.mts';
import { gitlabCodeHost, gitlabTracker } from './gitlab.mts';
import { jiraTracker } from './jira.mts';

/** A ticket as readyTickets lists it. Every field is passed on as the tracker sent it. */
export interface ListedTicket {
  id: unknown;
  title: unknown;
  body: unknown;
  labels: unknown;
}

/** A ticket as openTickets lists it: a listed ticket with its url. */
export interface OpenTicket extends ListedTicket {
  url: unknown;
}

/** One ticket as `ticket(id)` reads it. */
export interface TicketView {
  id: unknown;
  title: unknown;
  body: unknown;
  url: unknown;
}

/** Whether a ticket is open, and its labels. */
export interface TicketStatus {
  open: boolean;
  labels: unknown;
}

/** One comment on a ticket: `author` is who trustedComment checks, `role` their association (null where the tracker has none). */
export interface TicketComment {
  id: unknown;
  body: unknown;
  createdAt: unknown;
  author: unknown;
  role: unknown;
}

/** A ticket to file. `parent` is the ticket a split's child belongs to. */
export interface NewTicket {
  title: string;
  body: string;
  labels: readonly string[];
  parent?: TicketId | null;
}

/** A ticket's new title and body. */
export interface TicketEdit {
  title: string;
  body: string;
}

/** A filed ticket: its id and url, each as the tracker gave it (null when it gave none). */
export interface FiledTicket {
  id: unknown;
  url: unknown;
}

/** The ticket findBySource found. */
export interface SourceHit {
  id: unknown;
  open: boolean;
}

/** The pull request linkPull ties a ticket to. */
export interface PullLink {
  url: string;
  number?: unknown;
  title?: string | null;
}

/** What resolve is told of the merge that finished the ticket. */
export interface Resolution {
  url: string | null;
}

/** The tracker interface: what openTracker hands out, whichever tracker the config chooses. */
export interface Tracker {
  name: TrackerType;
  enabled: boolean;
  readyTickets(): ListedTicket[];
  openTicketIds(): unknown[];
  openTickets(): OpenTicket[];
  ticket(id: TicketId): TicketView;
  ticketStatus(id: TicketId): TicketStatus;
  comments(id: TicketId): TicketComment[];
  comment(id: TicketId, body: string): void;
  addLabel(id: TicketId, name: string): void;
  removeLabel(id: TicketId, name: string): void;
  ensureLabel(name: string): void;
  create(ticket: NewTicket): FiledTicket;
  edit(id: TicketId, change: TicketEdit): void;
  reopen(id: TicketId, comment: string): void;
  linkPull(id: TicketId, pull: PullLink): void;
  resolve(id: TicketId, resolution: Resolution): void;
  assignedToMe(): unknown[];
  findBySource(key: string, state: string): SourceHit | null;
}

/** A pull request to open. */
export interface NewPull {
  head: string;
  base: string;
  title: string;
  body: string;
}

/** An opened pull request: its url and number, as the host gave them. */
export interface OpenedPull {
  url: unknown;
  number: unknown;
}

/** How to merge: the method (squash, merge or rebase), the only head that may be merged, and the message. */
export interface MergeOrder {
  method: string;
  head: string;
  body: string;
}

/** How long watchChecks polls, and how often. */
export interface CheckWatch {
  intervalSeconds: number;
  timeoutMs: number;
}

/** A release to publish on an existing tag. */
export interface Release {
  tag: string;
  title: string;
  notes: string;
}

/** What people said on a pull request, as pullFeedback reads it, or null where the host is not read. */
export type HostFeedback = { comments: unknown; reviews: unknown; lines: unknown } | null;

/** The code host interface: what openCodeHost hands out, whichever code host the config chooses. */
export interface CodeHost {
  name: CodeHostType;
  enabled: boolean;
  openPull(pull: NewPull): OpenedPull;
  updatePull(number: unknown, change: { body: string }): void;
  /** The pull request as decideHostMerge reads it, or null when it cannot be read. */
  pull(number: unknown): unknown;
  merge(number: unknown, order: MergeOrder): void;
  watchChecks(number: unknown, watch: CheckWatch): void;
  /** Closes the pull request without merging it; a host that refuses is answered with why, never thrown. */
  closePull(number: unknown): Attempt<null>;
  pullFeedback(number: unknown): HostFeedback;
  publishRelease(release: Release): { url: unknown };
  defaultBranch(): unknown;
}

/** What baseBranchOf needs of a code host. */
export type BranchHost = Pick<CodeHost, 'enabled' | 'defaultBranch'>;

/** attempt's answer: the value, or the short text of the HostError. */
export type Attempt<T> = { ok: true; value: T } | { ok: false; err: string };

/** A tracker or code host call that failed. `err` is the short text a caller shows; `stderr` is the tool's own, when it had one. */
export class HostError extends Error {
  declare err: string;
  declare stderr: unknown;

  constructor(message: string, err?: string, stderr?: unknown) {
    super(message);
    this.name = 'HostError';
    this.err = err === undefined ? message : err;
    this.stderr = stderr;
  }
}

/** `{ ok: true, value }` from `fn()`, or `{ ok: false, err }` when it throws a HostError. Anything else is rethrown. */
export function attempt<T>(fn: () => T): Attempt<T> {
  try {
    return { ok: true, value: fn() };
  } catch (e) {
    if (e instanceof HostError) return { ok: false, err: e.err };
    throw e;
  }
}

/**
 * `value[key]` as reading a property of a parsed answer gives it: a TypeError, worded as Node words it, when `value`
 * is null or undefined, and undefined from anything that is not a plain object. The adapters read answers with it, so
 * an answer missing where they expect an object throws as it did before they were typed.
 */
export function field(value: unknown, key: string): unknown {
  if (value === null || value === undefined) throw new TypeError(`Cannot read properties of ${value} (reading '${key}')`);
  return dig(value, key);
}

/** `value` when it is a list; anything else throws a TypeError, as calling a list method on it did before the adapters were typed. */
export function answerList(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new TypeError('the answer is not a list');
  return value;
}

/** The name hostChoice accepts for `key`; throws the problems when the config names an implementation that does not exist. */
function chosen<K extends 'tracker' | 'codeHost'>(cfg: unknown, key: K): ReturnType<typeof hostChoice>[K] {
  const choice = hostChoice(cfg);
  if (choice.problems.length) throw new Error(choice.problems.join(' '));
  return choice[key];
}

/** The opener `make` has for `name`; hostChoice gives a name only from the lists the tables are built from. */
function opener<N extends string, T>(make: Map<N, () => T>, name: N | null): () => T {
  const open = name === null ? undefined : make.get(name);
  if (!open) throw new TypeError(`no implementation named ${String(name)}`);
  return open;
}

// The tables are Maps built on each call, so a name can never reach an inherited member, and the cycle with the
// adapters (which import HostError from here) is never read at load time.
export function openTracker(cfg: unknown): Tracker {
  const make = new Map<TrackerType, () => Tracker>([
    ['github', () => githubTracker(cfg)],
    ['fake', () => fakeTracker(cfg, join(ROOT, '.factory', 'fake-tracker.json'))],
    ['jira', () => jiraTracker(cfg)],
    ['gitlab', () => gitlabTracker(cfg)],
    ['azure', () => azureTracker(cfg)],
  ]);
  return opener(make, chosen(cfg, 'tracker'))();
}

export function openCodeHost(cfg: unknown): CodeHost {
  const make = new Map<CodeHostType, () => CodeHost>([['github', () => githubCodeHost()], ['gitlab', () => gitlabCodeHost()], ['azure', () => azureCodeHost(cfg)]]);
  return opener(make, chosen(cfg, 'codeHost'))();
}

/**
 * The branch a job is cut from or a release is tagged on: pickBaseBranch over the `baseBranch` setting, the code host's
 * default branch, origin/HEAD and the current branch. `ask`: whether this command may ask the host (a job from a ticket
 * with an origin, or a release cut with one).
 * Requires (AC5): `cfg` is a loaded config and `host` a code host from openCodeHost (or an object with `enabled` and
 * `defaultBranch`).
 * Ensures (AC5): with `cfg.baseBranch` set, returns it with no host call and no git command; otherwise asks the host only
 * when `ask` and `host.enabled` are true, reads any throw from it as no answer, and drops a host branch origin cannot
 * fetch, so the result is never worse than origin/HEAD, the current branch and `main`. Never throws for the host's sake.
 */
export function baseBranchOf(cfg: unknown, host: BranchHost | null | undefined, ask: boolean): BaseBranchPick {
  const configured = dig(cfg, 'baseBranch');
  if (typeof configured === 'string' && configured) return pickBaseBranch({ configured });
  let answer: unknown = null;
  if (ask && host?.enabled) {
    // Any failure, not only a HostError: an adapter bug must never stop a job start or a cut, which today's rule serves.
    try { answer = host.defaultBranch(); } catch { answer = null; }
  }
  const read = (args: readonly string[]): string | null => { const r = gitTry(args); return r.ok ? r.out : null; };
  const facts = { host: answer, originHead: read(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']), current: read(['branch', '--show-current']) };
  const pick = pickBaseBranch(facts);
  if (pick.source !== 'host' || gitTry(['fetch', '--quiet', 'origin', pick.branch]).ok) return pick;
  return pickBaseBranch({ ...facts, host: null });
}
