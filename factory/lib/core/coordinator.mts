// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
// The shared coordinator (E6.5): one service owns the queue, and workers (developer machines, containers) lease
// tickets from it, keep the lease alive with heartbeats, and release it when their run ends. A worker that dies stops
// sending heartbeats; its lease lapses and the next worker to ask gets the ticket, told to resume the job from the
// shared refs (team.share). These functions are the coordinator's whole state machine: they take the state and return
// the new state, and never read a clock or a file.
import { createHash, timingSafeEqual } from 'node:crypto';
import { compareTicketIds } from './tickets.mts';
import type { TicketId } from './tickets.mts';
import { isObject, isOneOf, isPlain, isWhole, lookup, wholeIn } from './values.mts';

export const COORDINATOR_DEFAULTS = { port: 8090, host: '127.0.0.1', leaseSeconds: 300, refreshSeconds: 60, recheckMinutes: 30 };
const TERMINAL_STAGES = ['merged', 'rejected', 'split'];

/**
 * What a worker may do (E6.6): the stages it may run, the models it may use and the labels a ticket needs for it to
 * take it. An unset list means any. The lists hold names as the config or the environment gave them.
 */
export interface WorkerPermissions {
  stages?: unknown[];
  models?: unknown[];
  labels?: unknown[];
}

/**
 * One ticket in the queue, keyed in `CoordinatorState.tickets` by its id as text. The coordinator writes the fields
 * named here (`state` is queued, leased, waiting or done), but the state file is read back checking only that each
 * entry is an object, so a stored entry may lack any of them or hold something else there: each is `unknown` until
 * the code that reads it narrows it. Any other field an entry carries is kept.
 */
export interface CoordinatorTicket {
  id?: unknown;
  state?: unknown;
  since?: unknown;
  jobId?: unknown;
  worker?: unknown;
  lease?: unknown;
  until?: unknown;
  labels?: unknown;
  lapsedFrom?: unknown;
  stage?: unknown;
  lastWorker?: unknown;
  [field: string]: unknown;
}

/** The coordinator's state: each ticket by its id as text, and the number the next lease takes. */
export interface CoordinatorState {
  tickets: Record<string, CoordinatorTicket>;
  nextLease: number;
}

/** A lease handed to a worker: its name, the ticket, the job to resume (when set) and when it lapses. */
export interface TicketLease {
  lease: string;
  ticket: unknown;
  jobId: unknown;
  until: number;
}

/** One row of the queue as the status endpoint shows it. */
interface QueueRow {
  ticket: unknown;
  state: unknown;
  jobId: unknown;
  worker: unknown;
  until: unknown;
  stage: unknown;
  lastWorker: unknown;
}

/** What workerAuth says about a caller. */
export type WorkerAuth = { ok: true; permissions: WorkerPermissions | null } | { ok: false; reason: string };

/** The id a stored ticket sorts by: compareTicketIds reads anything but a number as text, so this is the same order. */
const sortId = (id: unknown): TicketId => (typeof id === 'number' ? id : String(id));

/** What is wrong with the `coordinator` block (the server's settings and the workers' url). */
export function coordinatorConfigProblems(cfg: unknown): string[] {
  const c = isPlain(cfg) ? cfg.coordinator : undefined;
  if (c === undefined) return [];
  if (!isPlain(c)) return ['coordinator must be an object with url, port, host, leaseSeconds, refreshSeconds and recheckMinutes.'];
  const problems: string[] = [];
  const range = (key: string, lo: number, hi: number, what: string): void => {
    const v = c[key];
    if (v !== undefined && !wholeIn(v, lo, hi)) problems.push(`coordinator.${key} must be a whole number of ${what} from ${lo} to ${hi} (it is ${JSON.stringify(v)}).`);
  };
  range('port', 1, 65535, 'a port');
  range('leaseSeconds', 5, 3600, 'seconds');
  range('refreshSeconds', 10, 3600, 'seconds');
  range('recheckMinutes', 1, 1440, 'minutes');
  const { url, host } = c;
  if (url !== undefined && !(typeof url === 'string' && /^https?:\/\/[^\s/]+(\/\S*)?$/.test(url))) problems.push(`coordinator.url must be the coordinator's http or https address (it is ${JSON.stringify(url)}).`);
  if (host !== undefined && !(typeof host === 'string' && /^[A-Za-z0-9.:-]{1,253}$/.test(host))) problems.push(`coordinator.host must be a host name or address (it is ${JSON.stringify(host)}).`);
  if (c.workers !== undefined) problems.push(...workersProblems(c.workers));
  const known = ['url', 'port', 'host', 'leaseSeconds', 'refreshSeconds', 'recheckMinutes', 'workers'];
  for (const key of Object.keys(c)) if (!known.includes(key)) problems.push(`coordinator has an unknown key ${JSON.stringify(key)}; it takes ${known.join(', ')}.`);
  return problems;
}

/**
 * The coordinator.workers block (E6.6): each worker by name, with tokenSha256 (the SHA-256 of its token, in hex, so the
 * config holds no secret) and, optionally, the stages it may run, the models it may use and the labels a ticket needs
 * for it to take it. Unlisted means any.
 */
function workersProblems(workers: unknown): string[] {
  if (!isPlain(workers) || !Object.keys(workers).length) return ['coordinator.workers must map each worker name to { tokenSha256, stages, models, labels }.'];
  const problems: string[] = [];
  for (const [name, w] of Object.entries(workers)) {
    const at = `coordinator.workers.${name}`;
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(name)) problems.push(`${at}: a worker name is 1 to 64 letters, digits, ".", "_" or "-".`);
    if (!isPlain(w)) { problems.push(`${at} must be an object with tokenSha256.`); continue; }
    if (!(typeof w.tokenSha256 === 'string' && /^[0-9a-f]{64}$/.test(w.tokenSha256))) problems.push(`${at}.tokenSha256 must be the token's SHA-256 in lower-case hex (64 characters).`);
    for (const key of ['stages', 'models', 'labels']) {
      const v = w[key];
      if (v !== undefined && !(Array.isArray(v) && v.length && v.every((x) => typeof x === 'string' && x))) problems.push(`${at}.${key} must be a non-empty list of names.`);
    }
    for (const key of Object.keys(w)) if (!['tokenSha256', 'stages', 'models', 'labels'].includes(key)) problems.push(`${at} has an unknown key ${JSON.stringify(key)}; it takes tokenSha256, stages, models and labels.`);
  }
  return problems;
}

const sameText = (a: unknown, b: unknown): boolean => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};

/**
 * Who is calling (E6.6): with coordinator.workers set, the named worker must send its own token, whose SHA-256 matches
 * its entry; without it, every worker sends the shared token. Returns `{ ok: true, permissions }` (null permissions
 * meaning any) or `{ ok: false, reason }`.
 */
export function workerAuth({ workers, shared }: { workers?: unknown; shared?: unknown }, worker: unknown, bearer: unknown): WorkerAuth {
  if (typeof bearer !== 'string' || !bearer) return { ok: false, reason: 'a bearer token is needed' };
  if (workers === undefined) return sameText(bearer, shared ?? '') ? { ok: true, permissions: null } : { ok: false, reason: 'the token does not match' };
  const w = isPlain(workers) && typeof worker === 'string' && Object.hasOwn(workers, worker) ? workers[worker] : null;
  if (!w) return { ok: false, reason: `no worker ${JSON.stringify(worker)} is configured` };
  // A field of the entry, read as `w.<key>` would read it: an entry that is not an object (true, a number, a string) has none.
  const field = (key: string): unknown => (isObject(w) ? w[key] : undefined);
  const hash = createHash('sha256').update(bearer).digest('hex');
  if (!sameText(hash, field('tokenSha256'))) return { ok: false, reason: `the token is not ${worker}'s` };
  const permissions: WorkerPermissions = {};
  for (const k of ['stages', 'models', 'labels'] as const) {
    const list = field(k);
    if (Array.isArray(list)) permissions[k] = [...list];
  }
  return { ok: true, permissions: Object.keys(permissions).length ? permissions : null };
}

/** May a worker with these permissions take this queued ticket? Its stage (intake when new) and its labels decide. */
export function ticketAllowed(permissions: WorkerPermissions | null | undefined, ticket: { stage?: unknown; labels?: unknown }): boolean {
  if (!permissions) return true;
  const { stages, labels } = permissions;
  if (stages && !stages.includes(ticket.stage ?? 'intake')) return false;
  if (labels && !(Array.isArray(ticket.labels) && ticket.labels.some((l) => labels.includes(l)))) return false;
  return true;
}

/**
 * May this worker take a step of a job (the headless orchestrator asks before each step)? `stage` the step's stage,
 * `model` the model an agent would run on (null for a command). Returns null, or the reason it may not.
 */
export function stepRefusal(permissions: WorkerPermissions | null | undefined, { stage, model = null }: { stage: unknown; model?: unknown }): string | null {
  if (!permissions) return null;
  if (permissions.stages && !permissions.stages.includes(stage)) return `this worker may not run the ${stage} stage`;
  if (model !== null && permissions.models && !permissions.models.includes(model)) return `this worker may not use the model ${model}`;
  return null;
}

/** The permissions a worker hands its runs, from FACTORY_ALLOWED_STAGES and FACTORY_ALLOWED_MODELS (comma lists); null when neither is set. */
export function permissionsFromEnv(env: unknown): WorkerPermissions | null {
  const list = (v: unknown): string[] | null => (typeof v === 'string' && v.trim() ? v.split(',').map((x) => x.trim()).filter(Boolean) : null);
  const stages = list(isObject(env) ? env.FACTORY_ALLOWED_STAGES : undefined);
  const models = list(isObject(env) ? env.FACTORY_ALLOWED_MODELS : undefined);
  return stages || models ? { ...(stages ? { stages } : {}), ...(models ? { models } : {}) } : null;
}

/**
 * A coordinator state read from disk, or a fresh one: `{ tickets: { <id>: entry }, nextLease }`. A stored entry that is
 * not an object, or is not filed under its id as text, is dropped (#534).
 */
export function coordinatorState(value: unknown): CoordinatorState {
  const stored = isObject(value) ? value : {};
  const given = stored.tickets;
  const tickets = isPlain(given) ? Object.fromEntries(Object.entries(given).filter((e): e is [string, Record<string, unknown>] => isPlain(e[1]) && String(e[1].id) === e[0])) : {};
  const nextLease = stored.nextLease;
  return { tickets, nextLease: isWhole(nextLease) && nextLease > 0 ? nextLease : 1 };
}

const copy = (state: CoordinatorState): CoordinatorState => ({ tickets: Object.fromEntries(Object.entries(state.tickets).map(([k, t]) => [k, { ...t }])), nextLease: state.nextLease });

/**
 * The entry a ticket is filed under in a copy of the state. The coordinator files each ticket under its id as text, so
 * it is there; a state file that files one under another key fails here, as the property write on undefined did.
 */
function entry(state: CoordinatorState, id: unknown): CoordinatorTicket {
  const t = lookup(state.tickets, String(id));
  if (t === undefined) throw new TypeError(`the coordinator state has no ticket under ${String(id)}`);
  return t;
}

/**
 * The queue after a read of the tracker: each ready ticket not known yet is queued. A queued ticket no longer ready
 * (closed, or its label taken off) is dropped; a leased or waiting one is kept, since its worker or a person still owes
 * it something. A finished ticket is never queued again.
 */
export function refreshQueue(state: CoordinatorState, readyTickets: readonly unknown[], now: number): CoordinatorState {
  const next = copy(state);
  // Each ready ticket is an id or { id, labels }. Keyed by the id as text; each entry keeps the id as the tracker gave
  // it, a number or a key such as PROJ-7, and its labels as last read (for coordinator.workers.<name>.labels).
  const given = readyTickets.map((t): { id: unknown; labels: unknown[] } => (isPlain(t) ? { id: t.id, labels: Array.isArray(t.labels) ? [...t.labels] : [] } : { id: t, labels: [] }));
  const ready = new Set(given.map((t) => String(t.id)));
  for (const { id, labels } of given) {
    // Own entries only, and defined rather than assigned: an id of `constructor` must not find the prototype's member,
    // and `__proto__` must not set the prototype (#534).
    const known = lookup(next.tickets, String(id));
    if (!known) Object.defineProperty(next.tickets, String(id), { value: { id, state: 'queued', since: now, jobId: null, worker: null, lease: null, until: null, labels }, enumerable: true, writable: true, configurable: true });
    else known.labels = labels;
  }
  for (const [id, t] of Object.entries(next.tickets)) if (t.state === 'queued' && !ready.has(id)) delete next.tickets[id];
  return next;
}

/**
 * Leases whose time ran out go back to the queue, marked with the worker that lost them (lapsedFrom), so the next lease
 * says to resume the job rather than start it. A ticket waiting on a person is queued again after recheckMinutes,
 * so a worker looks for the person's reply on the ticket.
 */
export function expireLeases(state: CoordinatorState, now: number, recheckMinutes: number = COORDINATOR_DEFAULTS.recheckMinutes): CoordinatorState {
  const next = copy(state);
  for (const t of Object.values(next.tickets)) {
    // Number() reads a stored value as `<=` (against a number) and `-` would.
    if (t.state === 'leased' && Number(t.until) <= now) Object.assign(t, { state: 'queued', since: now, lapsedFrom: t.worker, worker: null, lease: null, until: null });
    else if (t.state === 'waiting' && now - Number(t.since) >= recheckMinutes * 60_000) Object.assign(t, { state: 'queued', since: now });
  }
  return next;
}

/**
 * Leases the oldest queued ticket (by ticket id) to `worker`, or nothing when none is queued or `allow` refuses them
 * all. Returns `{ state, lease }`, lease being `{ lease, ticket, jobId, until }` or null; jobId set means resume it.
 */
export function leaseNext(state: CoordinatorState, worker: unknown, now: number, leaseSeconds: number, allow: (t: CoordinatorTicket) => unknown = () => true): { state: CoordinatorState; lease: TicketLease | null } {
  const queued = Object.values(state.tickets).filter((t) => t.state === 'queued' && allow(t)).sort((a, b) => compareTicketIds(sortId(a.id), sortId(b.id)));
  const first = queued[0];
  if (!first) return { state, lease: null };
  const next = copy(state);
  const t = entry(next, first.id);
  const lease = `L${next.nextLease}`;
  next.nextLease += 1;
  const until = now + leaseSeconds * 1000;
  Object.assign(t, { state: 'leased', worker, lease, until, since: now });
  delete t.lapsedFrom;
  return { state: next, lease: { lease, ticket: t.id, jobId: t.jobId, until } };
}

/** The ticket a lease holds, when `worker` holds it; otherwise an error saying why. */
function held(state: CoordinatorState, lease: unknown, worker: unknown): { error: string } | { ticket: CoordinatorTicket } {
  const t = Object.values(state.tickets).find((x) => x.lease === lease);
  if (!t || t.state !== 'leased') return { error: `lease ${lease} is not live: it lapsed or was released` };
  if (t.worker !== worker) return { error: `lease ${lease} belongs to another worker` };
  return { ticket: t };
}

/** A heartbeat: extends the lease by leaseSeconds and records the job's id once known. Returns `{ state, until }` or `{ error }`. */
export function heartbeat(state: CoordinatorState, lease: unknown, worker: unknown, now: number, leaseSeconds: number, jobId: unknown = null): { error: string } | { state: CoordinatorState; until: number } {
  const found = held(state, lease, worker);
  if ('error' in found) return found;
  const next = copy(state);
  const t = entry(next, found.ticket.id);
  const until = now + leaseSeconds * 1000;
  t.until = until;
  if (jobId) t.jobId = jobId;
  return { state: next, until };
}

/**
 * A worker ends its run on a lease: a finished job's ticket is done; one waiting on a person waits (and is rechecked
 * later); any other stage means the run stopped partway (an outage, a limit), and the ticket is queued again to resume.
 */
export function releaseLease(state: CoordinatorState, lease: unknown, worker: unknown, now: number, { stage, jobId }: { stage?: unknown; jobId?: unknown }): { error: string } | { state: CoordinatorState; to: 'done' | 'waiting' | 'queued' } {
  const found = held(state, lease, worker);
  if ('error' in found) return found;
  const next = copy(state);
  const t = entry(next, found.ticket.id);
  const to = isOneOf(TERMINAL_STAGES, stage) ? 'done' : stage === 'needs-human' ? 'waiting' : 'queued';
  Object.assign(t, { state: to, since: now, worker: null, lease: null, until: null, stage: typeof stage === 'string' ? stage : null, jobId: jobId || t.jobId, lastWorker: worker });
  return { state: next, to };
}

/** The queue as the status endpoint shows it: one row per ticket, by ticket id. */
export function coordinatorView(state: CoordinatorState): QueueRow[] {
  return Object.values(state.tickets).sort((a, b) => compareTicketIds(sortId(a.id), sortId(b.id)))
    .map((t) => ({ ticket: t.id, state: t.state, jobId: t.jobId, worker: t.worker, until: t.until, stage: t.stage ?? null, lastWorker: t.lastWorker ?? null }));
}
