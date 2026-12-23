// A tracker kept in one JSON file, `{ next, tickets, calls, keyPrefix? }`, for tests and for trying the factory without a
// tracker. With a keyPrefix such as "PROJ" it files tickets with keys (PROJ-101), as Jira does, instead of numbers.
// Every call reads the file afresh and writes it back whole, with the call appended to `calls`. It holds no lock, so it
// serves one process at a time.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { dig, isPlain } from './core/values.mts';
import { HostError, field } from './hosts.mts';
import type { Tracker } from './hosts.mts';
import type { TicketId } from './core/tickets.mts';

/** A ticket in the file as it was written: labels and comments, when present, are lists. */
type FileTicket = Record<string, unknown> & { labels?: unknown[]; comments?: unknown[] };

/** A ticket once load has filled in its lists. */
type FakeTicket = Record<string, unknown> & { labels: unknown[]; comments: unknown[] };

/** The file as it was written: each part, when present, of the type load needs. */
type FileState = Record<string, unknown> & { next?: number; keyPrefix?: string; calls?: unknown[]; tickets?: FileTicket[] };

/** The state with its absent parts filled in. */
type FakeState = Record<string, unknown> & { next: number; keyPrefix?: string; tickets: FakeTicket[]; calls: unknown[] };

const absentOr = (v: unknown, ok: (x: unknown) => boolean): boolean => v === undefined || ok(v);
const isTicket = (t: unknown): t is FileTicket => isPlain(t) && absentOr(t.labels, Array.isArray) && absentOr(t.comments, Array.isArray);
const isState = (s: unknown): s is FileState => isPlain(s) && absentOr(s.next, (n) => typeof n === 'number')
  && absentOr(s.keyPrefix, (k) => typeof k === 'string' && /^[A-Z][A-Z0-9_]*$/.test(k))
  && absentOr(s.calls, Array.isArray) && absentOr(s.tickets, (t) => Array.isArray(t) && t.every(isTicket));

/** The state in `file`, with absent parts filled in; a missing file is an empty tracker. Throws when the file cannot be used. */
function load(file: string): FakeState {
  const unusable = (why: unknown): Error => new Error(`The fake tracker's file ${file} cannot be read: ${String(why)}`);
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (e) {
    if (dig(e, 'code') === 'ENOENT') return { next: 100, tickets: [], calls: [] };
    throw unusable(dig(e, 'message'));
  }
  let state: unknown;
  try {
    state = JSON.parse(text);
  } catch (e) {
    throw unusable(dig(e, 'message'));
  }
  if (!isState(state)) throw unusable('it is not { next, tickets, calls }');
  const tickets = (state.tickets ?? []).map((t) => ({ ...t, labels: t.labels ?? [], comments: t.comments ?? [] }));
  return { ...state, next: state.next ?? 100, tickets, calls: state.calls ?? [] };
}

function save(file: string, state: FakeState): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(tmp, file);
}

/** Whether `body` has a line equal to the source line for `key`, or, for a key ending in `:`, a line starting with it. */
function holdsSource(body: unknown, key: string): boolean {
  const line = `Factory-Source: ${key}`;
  return (typeof body === 'string' ? body : '').split(/\r?\n/).some((l) => l === line || (key.endsWith(':') && l.startsWith(line)));
}

/** The fake tracker over `file`. Tickets are an array matched by id with ===; with two of one id, the first is used. */
export function fakeTracker(cfg: unknown, file: string): Tracker {
  /** Applies `apply` to the state, records the call and writes the state back. */
  const record = <T,>(state: FakeState, method: string, args: unknown[], apply: (s: FakeState) => T): T => {
    const value = apply(state);
    const copy: unknown = JSON.parse(JSON.stringify(args));
    state.calls.push({ method, args: copy });
    save(file, state);
    return value;
  };
  /** Reads the state and records the call; a file it cannot use throws. */
  const call = <T,>(method: string, args: unknown[], apply: (s: FakeState) => T): T => record(load(file), method, args, apply);
  /** As call, for a method that ignores failures: it never throws on the file, and leaves a file it cannot use alone. */
  const ignoring = (method: string, args: unknown[], apply: (s: FakeState) => void): void => {
    let state: FakeState;
    try {
      state = load(file);
    } catch {
      return;
    }
    record(state, method, args, apply);
  };
  const find = (state: FakeState, id: TicketId): FakeTicket | undefined => state.tickets.find((t) => t.id === id);
  const need = (state: FakeState, id: TicketId): FakeTicket => {
    const t = find(state, id);
    if (!t) throw new HostError(`No ticket ${id} in the fake tracker.`);
    return t;
  };
  const addComment = (t: FakeTicket, body: string): void => {
    t.comments.push({ id: `c${t.comments.length + 1}`, body, createdAt: new Date().toISOString(), author: null, role: 'NONE' });
  };
  return {
    name: 'fake',
    enabled: true,
    readyTickets: () => call('readyTickets', [], (s) => s.tickets.filter((t) => t.open === true && t.labels.includes(field(cfg, 'label')))
      .map((t) => ({ id: t.id, title: t.title, body: t.body, labels: [...t.labels] }))),
    openTicketIds: () => call('openTicketIds', [], (s) => s.tickets.filter((t) => t.open === true).map((t) => t.id)),
    openTickets: () => call('openTickets', [], (s) => s.tickets.filter((t) => t.open === true)
      .map((t) => ({ id: t.id, title: t.title, body: t.body, labels: [...t.labels], url: t.url }))),
    ticket: (id) => call('ticket', [id], (s) => {
      const t = need(s, id);
      return { id: t.id, title: t.title, body: t.body, url: t.url };
    }),
    ticketStatus: (id) => call('ticketStatus', [id], (s) => {
      const t = need(s, id);
      return { open: t.open === true, labels: [...t.labels] };
    }),
    comments: (id) => call('comments', [id], (s) => need(s, id).comments
      .map((c) => ({ id: field(c, 'id'), body: field(c, 'body'), createdAt: field(c, 'createdAt'), author: field(c, 'author'), role: field(c, 'role') }))),
    comment: (id, body) => {
      ignoring('comment', [id, body], (s) => { const t = find(s, id); if (t) addComment(t, body); });
    },
    addLabel: (id, name) => {
      ignoring('addLabel', [id, name], (s) => { const t = find(s, id); if (t && !t.labels.includes(name)) t.labels.push(name); });
    },
    removeLabel: (id, name) => {
      ignoring('removeLabel', [id, name], (s) => { const t = find(s, id); if (t) t.labels = t.labels.filter((l) => l !== name); });
    },
    ensureLabel: (name) => { ignoring('ensureLabel', [name], () => undefined); },
    // A parent (a split's child) is recorded on the ticket and in the call, and only when given, so other calls log as before.
    create: ({ title, body, labels, parent }) => call('create', [{ title, body, labels, ...(parent === undefined ? {} : { parent }) }], (s) => {
      s.next += 1;
      const id = s.keyPrefix === undefined ? s.next : `${s.keyPrefix}-${s.next}`;
      s.tickets.push({ id, title, body, url: null, open: true, labels: [...labels], comments: [], ...(parent === undefined ? {} : { parent }) });
      return { id, url: null };
    }),
    edit: (id, { title, body }) => {
      call('edit', [id, { title, body }], (s) => Object.assign(need(s, id), { title, body }));
    },
    reopen: (id, comment) => {
      call('reopen', [id, comment], (s) => { const t = need(s, id); t.open = true; addComment(t, comment); });
    },
    // The pull request is kept on the ticket once per url; resolve closes the ticket, as a merge closes a GitHub issue.
    linkPull: (id, { url, number, title }) => {
      call('linkPull', [id, { url, number, title }], (s) => {
        const t = need(s, id);
        const pulls: unknown[] = Array.isArray(t.pulls) ? t.pulls : [];
        t.pulls = [...new Set([...pulls, url])];
      });
    },
    resolve: (id, { url }) => {
      call('resolve', [id, { url }], (s) => { need(s, id).open = false; });
    },
    // The tickets assigned to state.me, the person this fake tracker plays.
    assignedToMe: () => call('assignedToMe', [], (s) => s.tickets.filter((t) => t.open === true && s.me !== undefined && t.assignee === s.me).map((t) => t.id)),
    findBySource: (key, state) => call('findBySource', [key, state], (s) => {
      const t = s.tickets.find((x) => (state !== 'open' || x.open === true) && holdsSource(x.body, key));
      return t ? { id: t.id, open: t.open === true } : null;
    }),
  } satisfies Tracker;
}
