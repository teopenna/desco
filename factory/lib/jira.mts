// Jira Cloud (REST v3) behind the tracker interface (hosts.mts). Requests go through the shared REST client (rest.mts);
// FACTORY_JIRA names a Node script that stands in for the request, so tests play Jira on every OS. The account comes only from FACTORY_JIRA_EMAIL and FACTORY_JIRA_TOKEN, read
// from the environment, and no error message repeats either. This adapter reads tickets and their comments and posts
// comments, sets the factory's labels as Jira labels, reopens through a workflow transition, files and edits tickets
// (a split's children as sub-tasks of their parent), links a ticket to its pull request and finishes it on merge.
import {
  adfToText,
  jiraQueries,
  markdownToAdf,
  pickIssueType,
  pickTransition,
} from './core.mts';
import { dig, isObject, isWhole } from './core/values.mts';
import { HostError, field } from './hosts.mts';
import type { Tracker } from './hosts.mts';
import { restClient } from './rest.mts';
import type { Env, Fail } from './rest.mts';

export const JIRA_EMAIL = 'FACTORY_JIRA_EMAIL';
export const JIRA_TOKEN = 'FACTORY_JIRA_TOKEN';
const PAGE = 100;
const PAGES_MAX = 50;
const DETAIL_MAX = 200;
const SOURCE_FIELDS = ['description', 'status'];
const TICKET_FIELDS = ['summary', 'description', 'labels'];

/** Jira's own words from an error answer: errorMessages and the values of errors, on one line, cut short. */
function errorDetail(body: unknown): string {
  if (!isObject(body)) return '';
  const errors = body.errors;
  const words: unknown[] = [...(Array.isArray(body.errorMessages) ? body.errorMessages : []), ...Object.values(isObject(errors) ? errors : {})];
  const text = words.filter((w) => typeof w === 'string').join(' ').replace(/\s+/g, ' ').trim();
  return text ? `: ${text.slice(0, DETAIL_MAX)}` : '';
}

/** A Jira project's issues as the factory's tracker, for a config hostChoice accepted. `env` is read on each call. */
export function jiraTracker(cfg: unknown, env: Env = process.env): Tracker {
  const jira = field(field(cfg, 'tracker'), 'jira');
  const baseUrl = field(jira, 'baseUrl');
  if (typeof baseUrl !== 'string') throw new TypeError('tracker.jira.baseUrl is not a string');
  const base = baseUrl.replace(/\/+$/, '');
  // jiraQueries quotes the project and the label as their text, and puts a jql it is given in as its text.
  const jql = field(jira, 'jql');
  const queries = jiraQueries({ project: String(field(jira, 'project')), jql: jql ? String(jql) : null }, String(field(cfg, 'label')));
  const client = restClient({ name: 'Jira', base, env, user: JIRA_EMAIL, token: JIRA_TOKEN, stub: 'FACTORY_JIRA', detail: errorDetail });
  const { enabled, call } = client;
  const fail: Fail = client.fail;

  /** Every issue a JQL query finds, page by page (the /search/jql endpoint pages by token), up to 50 pages. */
  function search(jql: string, fields: readonly string[]): unknown[] {
    const issues: unknown[] = [];
    let nextPageToken: unknown;
    for (let page = 0; page < PAGES_MAX; page++) {
      const body = call('POST', '/rest/api/3/search/jql', { jql, fields, maxResults: PAGE, ...(nextPageToken ? { nextPageToken } : {}) });
      const list = dig(body, 'issues');
      if (!Array.isArray(list)) fail('Jira search failed: the answer has no issues list');
      issues.push(...list);
      nextPageToken = field(body, 'nextPageToken');
      if (!nextPageToken || field(body, 'isLast') === true) break;
    }
    return issues;
  }

  const fieldsOf = (issue: unknown): Record<string, unknown> => { const f = field(issue, 'fields'); return isObject(f) ? f : {}; };
  const open = (issue: unknown): boolean => dig(fieldsOf(issue).status, 'statusCategory', 'key') !== 'done';
  const labels = (issue: unknown): unknown[] => { const l = fieldsOf(issue).labels; return Array.isArray(l) ? l : []; };
  const ticket = (issue: unknown): { id: unknown; title: unknown; body: string; labels: unknown[]; url: string } => {
    const key = field(issue, 'key');
    return { id: key, title: fieldsOf(issue).summary ?? '', body: adfToText(fieldsOf(issue).description), labels: labels(issue), url: `${base}/browse/${String(key)}` };
  };
  const keyPath = (id: unknown): string => `/rest/api/3/issue/${encodeURIComponent(String(id))}`;
  const issuePath = (id: unknown, fields: readonly string[]): string => `${keyPath(id)}?fields=${fields.join(',')}`;

  const quiet = (fn: () => unknown): void => { try { fn(); } catch (e) { if (!(e instanceof HostError)) throw e; } };
  /** Sends the transition pickTransition chooses from those the issue offers now; throws a HostError when none fits. */
  function transition(id: unknown, want: { name: unknown; toDone: boolean }): void {
    const offered = call('GET', `${keyPath(id)}/transitions`);
    const pick = pickTransition(dig(offered, 'transitions'), want);
    if ('problem' in pick) fail(`Jira ${String(id)}: ${pick.problem}`);
    else call('POST', `${keyPath(id)}/transitions`, { transition: { id: pick.id } });
  }

  // The project's issue types, read once per tracker and only when a ticket is filed.
  let types: unknown = null;
  const issueTypes = (): unknown => {
    if (types === null) types = dig(call('GET', `/rest/api/3/issue/createmeta/${encodeURIComponent(String(field(jira, 'project')))}/issuetypes`), 'issueTypes') ?? [];
    return types;
  };

  const tracker = {
    name: 'jira',
    enabled,
    readyTickets: () => search(queries.ready, TICKET_FIELDS).map((i) => { const t = ticket(i); return { id: t.id, title: t.title, body: t.body, labels: t.labels }; }),
    openTicketIds: () => search(queries.open, []).map((i) => field(i, 'key')),
    openTickets: () => search(queries.open, TICKET_FIELDS).map(ticket),
    ticket: (id) => { const t = ticket(call('GET', issuePath(id, TICKET_FIELDS))); return { id: t.id, title: t.title, body: t.body, url: t.url }; },
    ticketStatus: (id) => { const i = call('GET', issuePath(id, ['status', 'labels'])); return { open: open(i), labels: labels(i) }; },
    // Each comment's author is only its account id: trust needs no more (trustedComment), and no email or name is kept.
    // Jira has no author association, so role is null. Pages by startAt, oldest first, up to 50 pages.
    comments: (id) => {
      const out: { id: string; body: string; createdAt: string | null; author: string | null; role: null }[] = [];
      for (let page = 0; page < PAGES_MAX; page++) {
        const body = call('GET', `${keyPath(id)}/comment?orderBy=created&maxResults=${PAGE}&startAt=${out.length}`);
        const comments = dig(body, 'comments');
        const list = Array.isArray(comments) ? comments : fail('Jira comments failed: the answer has no comments list');
        for (const c of list) {
          const when = Date.parse(String(field(c, 'created')));
          const author = dig(field(c, 'author'), 'accountId');
          out.push({ id: String(field(c, 'id')), body: adfToText(field(c, 'body')), createdAt: Number.isNaN(when) ? null : new Date(when).toISOString(), author: typeof author === 'string' ? author : null, role: null });
        }
        const total = field(body, 'total');
        if (!list.length || out.length >= (isWhole(total) ? total : 0)) break;
      }
      return out;
    },
    // As gh's comment, a failure is not thrown: a comment is a courtesy, and the job goes on without it.
    comment: (id, body) => {
      try {
        call('POST', `${keyPath(id)}/comment`, { body: markdownToAdf(body) });
      } catch (e) {
        if (!(e instanceof HostError)) throw e;
      }
    },
    // The factory's labels are Jira labels, changed in place; as with gh, a failure is not thrown.
    addLabel: (id, name) => quiet(() => call('PUT', keyPath(id), { update: { labels: [{ add: name }] } })),
    removeLabel: (id, name) => quiet(() => call('PUT', keyPath(id), { update: { labels: [{ remove: name }] } })),
    // A Jira label exists once an issue carries it: there is nothing to create.
    ensureLabel: () => {},
    // Back to an open status through the workflow transition tracker.jira.transitions.reopen names (or, with none
    // named, the first that leads outside Done), then the comment. A missing transition throws, naming what is available.
    reopen: (id, comment): void => {
      transition(id, { name: dig(jira, 'transitions', 'reopen') ?? null, toDone: false });
      tracker.comment(id, comment);
    },
    // A ticket with a parent (a split's child) is a sub-task of it; any other (a lesson's ticket) a plain issue. The
    // issue type comes from tracker.jira.issueType or subtaskType, or else from the project's own list (pickIssueType).
    create: ({ title, body, labels, parent }) => {
      const subtask = parent !== undefined && parent !== null;
      const type = pickIssueType(issueTypes(), { name: subtask ? field(jira, 'subtaskType') ?? null : field(jira, 'issueType') ?? null, subtask });
      if ('problem' in type) return fail(`Jira create failed: ${type.problem}`);
      const fields = { project: { key: field(jira, 'project') }, summary: title, description: markdownToAdf(body), labels: [...labels], issuetype: { id: type.id }, ...(subtask ? { parent: { key: String(parent) } } : {}) };
      const made = call('POST', '/rest/api/3/issue', { fields });
      const key = dig(made, 'key');
      if (typeof key !== 'string') return fail('Jira create failed: the answer has no issue key');
      return { id: key, url: `${base}/browse/${key}` };
    },
    edit: (id, { title, body }) => { call('PUT', keyPath(id), { fields: { summary: title, description: markdownToAdf(body) } }); },
    // A remote link to the pull request. Its globalId is derived from the url, so linking twice updates one link.
    linkPull: (id, { url, title }) => {
      call('POST', `${keyPath(id)}/remotelink`, { globalId: `factory-pull:${url}`, object: { url, title: title ?? url } });
    },
    // Into Done through tracker.jira.transitions.done (or the first transition into Done); a ticket already done is left alone.
    resolve: (id): void => {
      if (!tracker.ticketStatus(id).open) return;
      transition(id, { name: dig(jira, 'transitions', 'done') ?? null, toDone: true });
    },
    assignedToMe: () => search(queries.mine, []).map((i) => field(i, 'key')),
    findBySource: (key, state) => {
      const line = `Factory-Source: ${key}`;
      const hit = search(queries.source(key, state), SOURCE_FIELDS).find((i) => adfToText(fieldsOf(i).description).split('\n').some((l) => l.trim() === line));
      return hit ? { id: field(hit, 'key'), open: open(hit) } : null;
    },
  } satisfies Tracker;
  return tracker;
}
