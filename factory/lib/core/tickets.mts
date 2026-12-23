// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
import {
  RISKS,
  SURFACES,
  TERMINAL,
  TYPES,
} from './config/index.mts';
import type { Job } from './types.mts';
import { isObject, isOneOf, isPlain } from './values.mts';
import { ticketRef } from './base.mts';
import { fenced, sectionLines } from './markdown.mts';

// ---------------------------------------------------------------- tickets, dependencies and the tracker

// A ticket id is a positive integer (a GitHub or GitLab issue number) or a project key and number (a Jira key such as
// PROJ-123). Numbers stay numbers in job state, so jobs written before keys existed read unchanged.
/** A ticket's id: an issue number, or a key such as PROJ-123. */
export type TicketId = number | string;

/** One ticket of a split, as tickets.json holds it once it is checked. */
export interface SplitTicket {
  key: string;
  title?: string;
  dependsOn?: string[];
}

/** A ticket of a local split that is ready to start. */
export interface ReadyTicket {
  parent: string;
  key: string;
  files?: string[];
  title?: string;
}

/** An issue waiting in the queue. */
export interface PendingIssue {
  number: TicketId;
  files?: string[];
  title?: string;
}

/** What planStarts says to start: a split's ticket or an issue. */
export type StartRef = { parent: string; key: string } | { number: TicketId };

/** Who holds files a candidate would touch: a running job, or one this same plan starts. */
type Holder = { job: string } | { startingNow: StartRef };

/** A candidate planStarts holds back, and the holders it waits on with the paths they share. */
export type HeldBack = StartRef & { title?: string; waitsOn: (Holder & { paths: string[] })[] };

/** One ticket of a local split and how far it got. */
export interface TicketState {
  key: string;
  title: string | undefined;
  state: string;
  child: string | null | undefined;
  waitingOn: string[];
  droppedBecause: string | null;
}

/** How far a local split got. */
export interface SplitStatus {
  tickets: TicketState[];
  ready: string[];
  open: boolean;
  summary: string;
}

const TICKET_KEY = /^[A-Z][A-Z0-9_]*-[1-9][0-9]*$/;
const TICKET_NUMBER = /^[1-9][0-9]*$/;

/** Is `value` a ticket id as job state stores it: a positive safe integer, or a key string such as PROJ-123? */
export function isTicketId(value: unknown): value is TicketId {
  return (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) || (typeof value === 'string' && TICKET_KEY.test(value));
}

/**
 * The ticket id a person or a command line wrote (`12`, `#12`, `PROJ-123`): a number for digits, the key string for
 * a key, else null. Keys are case-sensitive, as Jira prints them, so `proj-7` is not one; `0`, `012` and `PROJ-` are not ids.
 */
export function ticketId(value: unknown): TicketId | null {
  if (isTicketId(value)) return value;
  if (typeof value !== 'string') return null;
  const s = value.startsWith('#') ? value.slice(1) : value;
  if (TICKET_NUMBER.test(s)) {
    const n = Number(s);
    return Number.isSafeInteger(n) ? n : null;
  }
  return value.startsWith('#') ? null : (TICKET_KEY.test(s) ? s : null);
}

/**
 * The order of ticket ids in the queue: numbers first, ascending as before; then keys by project, then by number, so
 * PROJ-9 comes before PROJ-10. A total order, so a mixed queue always sorts the same way.
 */
export function compareTicketIds(a: TicketId, b: TicketId): number {
  if (typeof a === 'number' || typeof b === 'number') return typeof a === 'number' && typeof b === 'number' ? a - b : typeof a === 'number' ? -1 : 1;
  const [pa, na] = splitKey(a);
  const [pb, nb] = splitKey(b);
  return pa < pb ? -1 : pa > pb ? 1 : na - nb;
}

const splitKey = (key: string): [string, number] => {
  const at = String(key).lastIndexOf('-');
  return [String(key).slice(0, at), Number(String(key).slice(at + 1))];
};

/**
 * The pull request lines for a job's ticket. Only a number gets `Closes #12` and ` (#12)` in the title, which GitHub
 * acts on; a key gets `Refs PROJ-123` and ` (PROJ-123)`, which GitHub leaves alone and a Jira integration can link.
 */
export const closingLine = (id: unknown): string => (typeof id === 'number' ? `Closes #${id}` : `Refs ${id}`);
export const pullTitle = (title: unknown, id: unknown): string => `${title} (${ticketRef(id)})`;

/** Ticket ids this ticket waits on, from "Depends on #12, #13", "Depends on PROJ-12 and #4" or "Blocked by #7" lines. */
export function parseDependencies(body: unknown): TicketId[] {
  const out = new Set<TicketId>();
  for (const m of String(body || '').matchAll(/(?:depends on|blocked by)[:\s]+((?:(?:#\d+|[A-Za-z][A-Za-z0-9_]*-\d+)(?:\s*(?:,|and|&)\s*)?)+)/gi)) {
    for (const n of (m[1] ?? '').matchAll(/#(\d+)|([A-Za-z][A-Za-z0-9_]*-\d+)/g)) {
      // A number keeps today's reading; a key counts only in its exact case, as ticketId reads it.
      if (n[1] !== undefined) out.add(Number(n[1]));
      else if (n[2] !== undefined && TICKET_KEY.test(n[2])) out.add(n[2]);
    }
  }
  return [...out];
}

/** What a human asked for in a ticket comment, or null if the comment is not addressed to the factory. */
export function parseTrackerCommand(body: unknown, prefix = '/factory'): { action: 'approve' | 'reject' | 'feedback'; text: string } | null {
  const text = String(body || '').trim();
  if (!text.toLowerCase().startsWith(prefix.toLowerCase())) return null;
  const rest = text.slice(prefix.length).trim();
  const word = (rest.split(/\s+/)[0] || '').toLowerCase().replace(/[^a-z]/g, '');
  const after = rest.slice((rest.split(/\s+/)[0] ?? '').length).trim();
  if (['approve', 'approved', 'lgtm', 'go'].includes(word) && !after) return { action: 'approve', text: '' };
  if (['reject', 'drop', 'close'].includes(word)) return { action: 'reject', text: after };
  if (!rest) return null;
  return { action: 'feedback', text: rest };
}

const CLASSIFICATION_KEYS: readonly string[] = ['type', 'risk', 'pain', 'surfaces'];
const PAINS: readonly string[] = ['low', 'high'];

/** A value read from tickets.json as JSON writes it, cut to 40 characters, for a problem message. */
function writtenValue(v: unknown): string {
  let s: string;
  try { s = JSON.stringify(v) ?? String(v); } catch { s = typeof v; }
  return s.length > 40 ? `${s.slice(0, 40)}...` : s;
}

/** Each distinct written text of the values once, in first-seen order, joined by ", ". */
const writtenOnce = (values: readonly unknown[]): string => [...new Set(values.map(writtenValue))].join(', ');

/**
 * What is wrong with a ticket's classification ({ type, risk, pain, surfaces }, nothing else, all four required, values
 * compared exactly). Own properties only. [] when it is valid.
 */
export function classificationProblems(value: unknown): string[] {
  if (!isPlain(value)) return ['"classification" must be an object with type, risk, pain and surfaces, or be left out.'];
  const problems: string[] = [];
  const unknown = Object.keys(value).filter((k) => !CLASSIFICATION_KEYS.includes(k));
  if (unknown.length) problems.push(`"classification" has unknown key(s): ${writtenOnce(unknown)}. It takes only type, risk, pain and surfaces.`);
  const has = (k: string): boolean => Object.hasOwn(value, k) && value[k] !== undefined;
  for (const k of CLASSIFICATION_KEYS) if (!has(k)) problems.push(`"classification" is missing "${k}".`);
  const lists: readonly (readonly [string, readonly string[]])[] = [['type', TYPES], ['risk', RISKS], ['pain', PAINS]];
  for (const [k, allowed] of lists) {
    if (has(k) && !isOneOf(allowed, value[k])) problems.push(`"classification.${k}" must be one of: ${allowed.join(', ')}.`);
  }
  if (!has('surfaces')) return problems;
  const surfaces: unknown = value.surfaces;
  if (!Array.isArray(surfaces)) return [...problems, `"classification.surfaces" must be a list (empty if none) drawn from: ${SURFACES.join(', ')}.`];
  const listed: unknown[] = surfaces;
  const strange = listed.filter((s) => !isOneOf(SURFACES, s));
  if (strange.length) problems.push(`"classification.surfaces" has unknown surface(s): ${writtenOnce(strange)}. Allowed: ${SURFACES.join(', ')}.`);
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const s of listed) if (isOneOf(SURFACES, s)) (seen.has(s) ? repeated : seen).add(s);
  for (const s of seen) if (repeated.has(s)) problems.push(`"classification.surfaces" lists "${s}" more than once.`);
  return problems;
}

/**
 * Checks the tickets a decompose run proposes, and puts them in an order where every ticket
 * comes after the ones it depends on. A ticket may carry a classification, checked as decideTicketIntake checks it.
 */
export function validateTickets(tickets: unknown): { problems: string[]; order: unknown[] } {
  const problems: string[] = [];
  if (!Array.isArray(tickets)) return { problems: ['tickets.json must be a JSON array of tickets.'], order: [] };
  if (tickets.length < 2) problems.push('A split needs at least two tickets. If the work fits in one, do not split it.');
  if (tickets.length > 12) problems.push('More than twelve tickets. Split into fewer, larger pieces, or split the request itself first.');
  const keys = new Set<unknown>();
  const list: unknown[] = tickets;
  // Each ticket's key and the keys it depends on, once its shape is checked.
  const checked: { key: unknown; dependsOn: unknown[] }[] = [];
  for (const [i, t] of list.entries()) {
    const where = `Ticket ${i + 1}`;
    if (!isObject(t)) { problems.push(`${where} is not an object.`); continue; }
    if (typeof t.key !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(t.key)) problems.push(`${where}: "key" must be a short lowercase name such as "api" or "settings-page".`);
    else if (keys.has(t.key)) problems.push(`${where}: key "${t.key}" is used twice.`);
    else keys.add(t.key);
    if (String(t.title || '').trim().length < 5) problems.push(`${where}: needs a title.`);
    if (String(t.body || '').trim().length < 40) problems.push(`${where}: the body must say what to build and how to tell it is done.`);
    if (!Array.isArray(t.dependsOn)) problems.push(`${where}: "dependsOn" must be an array of keys (empty if none).`);
    else checked.push({ key: t.key, dependsOn: t.dependsOn });
    if (Object.hasOwn(t, 'classification') && t.classification !== undefined) problems.push(...classificationProblems(t.classification).map((p) => `${where}: ${p}`));
  }
  if (problems.length) return { problems, order: [] };
  for (const t of checked) for (const d of t.dependsOn) {
    if (!keys.has(d)) problems.push(`"${t.key}" depends on "${d}", which is not one of the tickets.`);
    if (d === t.key) problems.push(`"${t.key}" depends on itself.`);
  }
  if (problems.length) return { problems, order: [] };
  const order: unknown[] = [];
  const left = new Map(checked.map((t) => [t.key, new Set(t.dependsOn)]));
  while (left.size) {
    const ready = [...left].filter(([, deps]) => [...deps].every((d) => order.includes(d))).map(([k]) => k);
    if (!ready.length) return { problems: [`These tickets depend on each other in a circle: ${[...left.keys()].join(', ')}.`], order: [] };
    for (const k of ready) { order.push(k); left.delete(k); }
  }
  return { problems: [], order };
}

/**
 * The ticket id a tracker split filed for ticket `key`: the own property `children[key]` when `children` is a plain
 * object and the value is a ticket id (isTicketId); otherwise null, so the ticket is filed (again). An inherited member
 * such as `constructor` is never a filed ticket. Pure; never throws, and a throw anywhere gives null; takes its arguments whole.
 */
export function filedChild(children: unknown, key: unknown): TicketId | null {
  try {
    if (!isPlain(children) || typeof key !== 'string') return null;
    if (!Object.hasOwn(children, key)) return null;
    const value = children[key];
    return isTicketId(value) ? value : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- local splits: a local job's tickets become local jobs

/** A job that holds a slot: not finished and not waiting on a person. */
export function countsAsRunning(job: Job): boolean {
  return !isOneOf(TERMINAL, job.stage) && job.stage !== 'needs-human';
}

/** The next local job id: one past the highest L<n> among the job directory names, so a deleted job's number is not reused. */
export function nextLocalId(ids: Iterable<string>, slug: string): string {
  let max = 0;
  for (const id of ids) {
    const m = /^L(\d+)-/.exec(id);
    const n = m ? Number(m[1]) : NaN;
    if (Number.isSafeInteger(n) && n > max) max = n;
  }
  return `L${max + 1}-${slug}`;
}

const PATH_SEPARATORS = /[\s`()[\]{}<>"',;*|]+/;
const PATH_CHARS = /^[A-Za-z0-9._\-/@+]+$/;
const LINE_SUFFIX = /:\d+(?::\d+)?$/;
const EXTENSION = /^[A-Za-z0-9]{1,10}$/;

/** A token as a repository-relative file path, or null. Index loops trim its ends, so a long run of `./` or dots stays linear. */
function asPath(token: string): string | null {
  const s = token.replaceAll('\\', '/');
  let from = 0;
  while (s.startsWith('./', from)) from += 2;
  let to = s.length;
  while (to > from && '.:!?'.includes(s.charAt(to - 1))) to -= 1;
  const path = s.slice(from, to).replace(LINE_SUFFIX, '');
  if (!PATH_CHARS.test(path) || path.startsWith('/')) return null;
  const segments = path.split('/');
  if (segments.some((seg) => seg === '' || seg === '..')) return null;
  const name = segments.at(-1) ?? '';
  const dot = name.lastIndexOf('.');
  const ext = name.slice(dot + 1);
  if (dot < 0 || !EXTENSION.test(ext) || !/[A-Za-z]/.test(ext)) return null;
  if (segments.length === 1 && (!/^[A-Za-z0-9]/.test(path) || dot < 2)) return null;
  return path;
}

/**
 * The repository-relative file paths a text names: `factory/lib/core.mts`, `./README.md`, `core.mts:12`. Directories,
 * extensionless names, URLs and absolute paths are not paths. In order of first appearance and first spelling, with
 * case-insensitive duplicates dropped. Linear in the length of the text.
 */
export function pathsIn(text: unknown): string[] {
  if (typeof text !== 'string') return [];
  const seen = new Set<string>();
  const paths: string[] = [];
  for (const token of text.split(PATH_SEPARATORS)) {
    const path = token && asPath(token);
    if (!path || seen.has(path.toLowerCase())) continue;
    seen.add(path.toLowerCase());
    paths.push(path);
  }
  return paths;
}

/**
 * The files a job is expected to touch: the paths in its intake's `## Where it lands` section when the intake has one,
 * even if it names none; otherwise the paths in its issue.
 */
export function jobFiles({ intake, issue }: { intake?: unknown; issue?: unknown } = {}): string[] {
  const section = typeof intake === 'string' ? sectionLines(fenced(intake), 'Where it lands') : null;
  return section ? pathsIn(section.map((l) => l.line).join('\n')) : pathsIn(issue);
}

/** The paths of `a` that `b` also holds, compared case-insensitively, in a's order and spelling. */
export function sharedPaths(a: readonly string[], b: readonly string[]): string[] {
  const inB = new Set(b.map((p) => p.toLowerCase()));
  return a.filter((p) => inB.has(p.toLowerCase()));
}

/**
 * What to start in the free slots: ready local tickets first, since they continue work already begun, then tracker issues.
 * A candidate that names a file a running job, or a start chosen earlier in this plan, also names is held back with
 * what it waits on, and the next one is tried. Planning stops when the slots are full, so `heldBack` lists only
 * candidates skipped while a slot was free.
 */
export function planStarts({ readyTickets, pendingIssues, slots, running = [] }: { readyTickets: ReadyTicket[]; pendingIssues: PendingIssue[]; slots: number; running?: { id: string; files?: string[] }[] }): { starts: StartRef[]; heldBack: HeldBack[] } {
  const candidates: [ReadyTicket | PendingIssue, StartRef][] = [
    ...readyTickets.map((c): [ReadyTicket, StartRef] => [c, { parent: c.parent, key: c.key }]),
    ...pendingIssues.map((c): [PendingIssue, StartRef] => [c, { number: c.number }]),
  ];
  const holders: [Holder, string[]][] = running.map(({ id, files = [] }): [Holder, string[]] => [{ job: id }, files]);
  const starts: StartRef[] = [];
  const heldBack: HeldBack[] = [];
  for (const [c, ref] of candidates) {
    if (starts.length >= slots) break;
    const files = c.files ?? [];
    const waitsOn = holders.map(([who, held]) => ({ ...who, paths: sharedPaths(files, held) })).filter((w) => w.paths.length);
    if (waitsOn.length) {
      heldBack.push({ ...ref, ...(Object.hasOwn(c, 'title') ? { title: c.title } : {}), waitsOn });
      continue;
    }
    starts.push(ref);
    holders.push([{ startingNow: { ...ref } }, files]);
  }
  return { starts, heldBack };
}

const SETTLED_TICKET: readonly string[] = ['merged', 'rejected', 'dropped'];

/** The child that counts for a ticket: the latest claimant by createdAt, then by id, so a race that made two picks one. */
/** Is `a` after `b`, as text compares? A missing one is never after and never before. */
const after = (a: string | undefined, b: string | undefined): boolean => a !== undefined && b !== undefined && a > b;

function ticketChild(jobs: readonly Job[], parentId: string | undefined, key: string): Job | null {
  let child: Job | null = null;
  for (const j of jobs) {
    if (j.parent !== parentId || j.ticket !== key) continue;
    if (!child || after(j.createdAt, child.createdAt) || (j.createdAt === child.createdAt && after(j.id, child.id))) child = j;
  }
  return child;
}

function childTicketState(child: Job, jobs: readonly Job[], visited: Set<string | undefined>): string {
  if (child.stage !== undefined && ['merged', 'rejected', 'needs-human'].includes(child.stage)) return child.stage;
  if (child.stage !== 'split') return 'running';
  if (visited.has(child.id)) return 'running';
  const s = localSplitStatus(child, jobs, visited);
  if (!s) return 'rejected';
  if (s.open) return 'running';
  return s.tickets.every((t) => t.state === 'merged') ? 'merged' : 'rejected';
}

/**
 * Where a local split stands, computed from its children every time; nothing is stored on the parent after the split.
 * null unless the job is a split with local tickets. Ticket states live in a Map: a key such as "constructor" must
 * never read an inherited member.
 */
export function localSplitStatus(parent: Job | null | undefined, jobs: readonly Job[], visited = new Set<string | undefined>()): SplitStatus | null {
  if (parent?.stage !== 'split' || !Array.isArray(parent.tickets)) return null;
  visited.add(parent.id);
  const states = new Map<string, string>();
  const stateOf = (key: string): string => states.get(key) ?? '';
  const tickets = parent.tickets.map(({ key, title, dependsOn = [] }) => {
    const child = ticketChild(jobs, parent.id, key);
    const t: TicketState & { childStage: string | undefined } = { key, title, state: 'running', child: child ? child.id : null, waitingOn: [], droppedBecause: null, childStage: child?.stage };
    if (child) t.state = childTicketState(child, jobs, visited);
    else {
      const gone = dependsOn.find((d) => ['rejected', 'dropped'].includes(stateOf(d)));
      if (gone !== undefined) Object.assign(t, { state: 'dropped', droppedBecause: gone });
      else {
        t.waitingOn = dependsOn.filter((d) => stateOf(d) !== 'merged');
        t.state = t.waitingOn.length ? 'waiting' : 'ready';
      }
    }
    states.set(key, t.state);
    return t;
  });
  const keysIn = (...wanted: string[]): string[] => tickets.filter((t) => wanted.includes(t.state)).map((t) => t.key);
  const waitingOn = tickets.filter((t) => ['running', 'needs-human'].includes(t.state)).map((t) => `${t.child} (${t.childStage})`);
  const notStarted = keysIn('ready', 'waiting').length;
  const parts = [
    `${keysIn('merged').length} of ${tickets.length} merged`,
    waitingOn.length ? `waiting on ${waitingOn.join(', ')}` : '',
    notStarted ? `${notStarted} not started` : '',
    keysIn('rejected').length ? `rejected: ${keysIn('rejected').join(', ')}` : '',
    keysIn('dropped').length ? `dropped: ${keysIn('dropped').join(', ')}` : '',
  ];
  return {
    tickets: tickets.map(({ childStage: _stage, ...t }) => t),
    ready: keysIn('ready'),
    open: tickets.some((t) => !SETTLED_TICKET.includes(t.state)),
    summary: parts.filter(Boolean).join('; '),
  };
}
