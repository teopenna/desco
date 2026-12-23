// Azure DevOps behind the tracker and code host interfaces (hosts.mts): Azure Boards work items as tickets, Azure Repos
// pull requests as pull requests, both through REST API 7.1 and the shared REST client (rest.mts). The account is a
// personal access token, read only from FACTORY_AZURE_TOKEN; FACTORY_AZURE names a Node script that stands in for the
// request, so tests play Azure DevOps on every OS. The factory's labels are work item tags, bodies are written as
// Markdown, a work item moves between states its type's own categories name (pickAzureState), and a pull request with
// its policy evaluations comes back in the shape decideHostMerge reads (azurePullView).
import {
  AZURE_CLOSED_CATEGORIES,
  azurePullView,
  azureQueries,
  azureText,
  pickAzureState,
} from './core.mts';
import { dig, isObject, isOneOf, isWhole, lookup } from './core/values.mts';
import type { PullView } from './core/types.mts';
import { HostError, answerList, attempt, field } from './hosts.mts';
import type { CodeHost, Tracker } from './hosts.mts';
import { restClient } from './rest.mts';
import type { Env, Fail, RestClient } from './rest.mts';

export const AZURE_TOKEN = 'FACTORY_AZURE_TOKEN';
const V = 'api-version=7.1';
const COMMENTS_V = 'api-version=7.1-preview.4';
const PATCH = 'application/json-patch+json';
const BATCH = 200;
const PAGES_MAX = 50;
// Azure Repos refuses a pull request description longer than this.
const DESCRIPTION_MAX = 4000;
const FIELDS = ['System.Id', 'System.Title', 'System.Description', 'System.Tags', 'System.State', 'System.WorkItemType'];

/** Azure DevOps's own words from an error answer, on one line, cut short. */
function errorDetail(body: unknown): string {
  const message = isObject(body) ? body.message : undefined;
  const text = typeof message === 'string' ? message.replace(/\s+/g, ' ').trim() : '';
  return text ? `: ${text.slice(0, 200)}` : '';
}

/** What both adapters share: the azure block, the organization's address, the project as a path segment, the client and quiet. */
interface Connection extends RestClient {
  azure: unknown;
  org: string;
  project: string;
  quiet: <T>(fn: () => T) => T | null;
}

/** The connection both adapters share, for a config hostChoice accepted. `env` is read when it is made. */
function connect(cfg: unknown, env: Env): Connection {
  const azure = field(cfg, 'azure');
  const organization = field(azure, 'organization');
  if (typeof organization !== 'string') throw new TypeError('azure.organization is not a string');
  const org = organization.replace(/\/+$/, '');
  const project = encodeURIComponent(String(field(azure, 'project')));
  const client = restClient({ name: 'Azure DevOps', base: org, env, user: null, token: AZURE_TOKEN, stub: 'FACTORY_AZURE', detail: errorDetail });
  const quiet = <T,>(fn: () => T): T | null => { try { return fn(); } catch (e) { if (e instanceof HostError) return null; throw e; } };
  return { azure, org, project, ...client, quiet };
}

const tagsOf = (fields: unknown): string[] => String(dig(fields, 'System.Tags') ?? '').split(';').map((t) => t.trim()).filter(Boolean);
const set = (field: string, value: unknown): { op: string; path: string; value: unknown } => ({ op: 'add', path: `/fields/${field}`, value });
const markdown = (field: string): { op: string; path: string; value: string } => ({ op: 'add', path: `/multilineFieldsFormat/${field}`, value: 'Markdown' });


/** Azure Boards work items as the factory's tracker. Ticket ids are work item ids. */
export function azureTracker(cfg: unknown, env: Env = process.env): Tracker {
  const connection = connect(cfg, env);
  const { azure, org, project, enabled, call, quiet } = connection;
  const fail: Fail = connection.fail;
  const itemPath = (id: unknown): string => `/${project}/_apis/wit/workitems/${encodeURIComponent(String(id))}`;
  const urlOf = (id: unknown): string => `${org}/${project}/_workitems/edit/${String(id)}`;

  // The project's work item types with their states, read once per tracker.
  let types: unknown = null;
  const typeList = (): unknown[] => {
    if (types === null) types = dig(call('GET', `/${project}/_apis/wit/workitemtypes?${V}`), 'value') ?? [];
    return Array.isArray(types) ? types : [];
  };
  const statesOf = (type: unknown): unknown => dig(typeList().find((t) => dig(t, 'name') === type), 'states') ?? [];
  // The names are made text where the WIQL quotes them (wiqlString), after the duplicates are dropped, as before.
  const closedStates = (): string[] => [...new Set(typeList().flatMap((t) => { const states = dig(t, 'states'); return Array.isArray(states) ? states : []; })
    .filter((s) => isOneOf(AZURE_CLOSED_CATEGORIES, dig(s, 'category'))).map((s) => dig(s, 'name')))].map(String);
  const isOpen = (fields: unknown): boolean => !isOneOf(AZURE_CLOSED_CATEGORIES, dig(answerList(statesOf(dig(fields, 'System.WorkItemType'))).find((s) => dig(s, 'name') === dig(fields, 'System.State')), 'category'));
  const queries = (): ReturnType<typeof azureQueries> => azureQueries(String(field(cfg, 'label')), closedStates());
  /** The ids of the work items a WIQL query finds; none when the answer has no list. */
  const idsOf = (wiql: string): unknown[] => {
    const workItems = dig(call('POST', `/${project}/_apis/wit/wiql?${V}`, { query: wiql }), 'workItems');
    return workItems === undefined || workItems === null ? [] : answerList(workItems).map((w) => field(w, 'id'));
  };

  /** The work items a WIQL query finds, with their fields, read 200 at a time. */
  function query(wiql: string): unknown[] {
    const workItems = dig(call('POST', `/${project}/_apis/wit/wiql?${V}`, { query: wiql }), 'workItems');
    if (!Array.isArray(workItems)) fail('Azure DevOps query failed: the answer has no work item list');
    const ids = workItems.map((w: unknown) => field(w, 'id')).filter(isWhole);
    const items: unknown[] = [];
    for (let i = 0; i < ids.length; i += BATCH) {
      items.push(...answerList(dig(call('POST', `/${project}/_apis/wit/workitemsbatch?${V}`, { ids: ids.slice(i, i + BATCH), fields: FIELDS }), 'value') ?? []));
    }
    return items;
  }
  const ticketOf = (item: unknown): { id: unknown; title: unknown; body: string; labels: string[]; url: string } => {
    const f = field(item, 'fields') ?? {};
    const id = field(item, 'id');
    return { id, title: field(f, 'System.Title') ?? '', body: azureText(field(f, 'System.Description'), dig(field(item, 'multilineFieldsFormat'), 'System.Description') ?? null), labels: tagsOf(f), url: urlOf(id) };
  };
  const item = (id: unknown, expand = ''): unknown => call('GET', `${itemPath(id)}?${V}${expand}`);
  const patch = (id: unknown, ops: unknown[]): unknown => call('PATCH', `${itemPath(id)}?${V}`, ops, PATCH);
  /** Moves the work item to the state azure.states names, or the first of `category` for its type. */
  function moveTo(id: unknown, which: 'reopen' | 'done', category: string): void {
    const fields = dig(item(id), 'fields') ?? {};
    const pick = pickAzureState(statesOf(field(fields, 'System.WorkItemType')), { name: dig(azure, 'states', which) ?? null, category });
    if ('problem' in pick) fail(`Azure DevOps work item ${String(id)}: ${pick.problem}`);
    else patch(id, [set('System.State', pick.name)]);
  }
  /** Rewrites the tags with `change` applied; as with gh, a failure is not thrown. */
  const retag = (id: unknown, change: (tags: string[]) => string[]): unknown => quiet(() => patch(id, [set('System.Tags', change(tagsOf(dig(item(id), 'fields'))).join('; '))]));

  const tracker = {
    name: 'azure',
    enabled,
    readyTickets: () => query(queries().ready).map((i) => { const t = ticketOf(i); return { id: t.id, title: t.title, body: t.body, labels: t.labels }; }),
    openTicketIds: () => idsOf(queries().open),
    openTickets: () => query(queries().open).map(ticketOf),
    ticket: (id) => { const t = ticketOf(item(id)); return { id: t.id, title: t.title, body: t.body, url: t.url }; },
    ticketStatus: (id) => { const f = dig(item(id), 'fields') ?? {}; return { open: isOpen(f), labels: tagsOf(f) }; },
    // Each comment's author is only its user id: trust needs no more (trustedComment), and no name or email is kept.
    // Azure DevOps has no author association, so role is null. Pages by continuation token, oldest first.
    comments: (id) => {
      const out: { id: string; body: string; createdAt: string | null; author: string | null; role: null }[] = [];
      let token: unknown = null;
      for (let page = 0; page < PAGES_MAX; page++) {
        const body = call('GET', `${itemPath(id)}/comments?${COMMENTS_V}&order=asc&$top=200${token ? `&continuationToken=${encodeURIComponent(String(token))}` : ''}`);
        const comments = dig(body, 'comments');
        const list = Array.isArray(comments) ? comments : fail('Azure DevOps comments failed: the answer has no comments list');
        for (const c of list) {
          if (field(c, 'isDeleted') === true) continue;
          const when = Date.parse(String(field(c, 'createdDate')));
          const author = dig(field(c, 'createdBy'), 'id');
          out.push({ id: String(field(c, 'id')), body: azureText(field(c, 'text'), field(c, 'format') ?? null), createdAt: Number.isNaN(when) ? null : new Date(when).toISOString(), author: typeof author === 'string' ? author : null, role: null });
        }
        token = field(body, 'continuationToken');
        if (!token) break;
      }
      return out;
    },
    // As gh's comment, a failure is not thrown: a comment is a courtesy, and the job goes on without it.
    comment: (id, body) => { quiet(() => call('POST', `${itemPath(id)}/comments?format=markdown&${COMMENTS_V}`, { text: body })); },
    addLabel: (id, name) => { retag(id, (tags) => (tags.includes(name) ? tags : [...tags, name])); },
    removeLabel: (id, name) => { retag(id, (tags) => tags.filter((t) => t !== name)); },
    // A tag exists once a work item carries it: there is nothing to create.
    ensureLabel: () => {},
    // A split's child is a child of its parent work item (a Hierarchy link); the type is azure.workItemType, or Task.
    create: ({ title, body, labels, parent }) => {
      const type = encodeURIComponent(String(field(azure, 'workItemType') ?? 'Task'));
      const ops: unknown[] = [set('System.Title', title), set('System.Description', body), markdown('System.Description'), set('System.Tags', labels.join('; '))];
      if (parent !== undefined && parent !== null) ops.push({ op: 'add', path: '/relations/-', value: { rel: 'System.LinkTypes.Hierarchy-Reverse', url: `${org}/_apis/wit/workItems/${encodeURIComponent(String(parent))}` } });
      const made = call('POST', `/${project}/_apis/wit/workitems/$${type}?${V}`, ops, PATCH);
      const madeId = dig(made, 'id');
      if (!isWhole(madeId)) return fail('Azure DevOps create failed: the answer has no work item id');
      return { id: madeId, url: urlOf(madeId) };
    },
    edit: (id, { title, body }) => { patch(id, [set('System.Title', title), set('System.Description', body), markdown('System.Description')]); },
    reopen: (id, comment): void => {
      moveTo(id, 'reopen', 'Proposed');
      tracker.comment(id, comment);
    },
    // A Hyperlink relation to the pull request, added once per url.
    linkPull: (id, { url }) => {
      const relations = dig(item(id, '&$expand=relations'), 'relations');
      if (Array.isArray(relations) && relations.some((r: unknown) => dig(r, 'rel') === 'Hyperlink' && dig(r, 'url') === url)) return;
      patch(id, [{ op: 'add', path: '/relations/-', value: { rel: 'Hyperlink', url, attributes: { comment: 'Pull request' } } }]);
    },
    // Into azure.states.done, or the first Completed state of the item's type; a closed work item is left alone.
    resolve: (id): void => {
      if (!tracker.ticketStatus(id).open) return;
      moveTo(id, 'done', 'Completed');
    },
    assignedToMe: () => idsOf(queries().mine),
    findBySource: (key, state) => {
      const line = `Factory-Source: ${key}`;
      const hit = query(queries().source(key, state)).find((i) => ticketOf(i).body.split('\n').some((l) => l.trim() === line));
      return hit ? { id: field(hit, 'id'), open: isOpen(field(hit, 'fields')) } : null;
    },
  } satisfies Tracker;
  return tracker;
}

/** Waits `ms` without a busy loop, so the adapter can poll synchronously. */
const pause = (ms: number): void => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

const STRATEGY: Readonly<Record<string, string>> = { squash: 'squash', merge: 'noFastForward', rebase: 'rebase' };

/**
 * Azure Repos pull requests as the factory's code host. `merge` completes only at the head it is given.
 * Ensures (AC4): `defaultBranch()` returns the repository's `defaultBranch` without its `refs/heads/` (unchecked), or
 * null when the field is missing or is not under `refs/heads/`, and throws a HostError when the request fails.
 */
export function azureCodeHost(cfg: unknown, env: Env = process.env): CodeHost {
  const { azure, org, project, enabled, call, quiet } = connect(cfg, env);
  const repo = encodeURIComponent(String(field(azure, 'repository')));
  const pullPath = (number: unknown): string => `/${project}/_apis/git/repositories/${repo}/pullrequests/${encodeURIComponent(String(number))}?${V}`;
  const CUT = `\n\n(cut: Azure Repos keeps ${DESCRIPTION_MAX} characters)`;
  const cut = (body: string): string => (body.length > DESCRIPTION_MAX ? `${body.slice(0, DESCRIPTION_MAX - CUT.length)}${CUT}` : body);
  const read = (number: unknown): PullView | null => {
    const pr = call('GET', pullPath(number));
    const projectId = dig(pr, 'repository', 'project', 'id');
    const artifact = encodeURIComponent(`vstfs:///CodeReview/CodeReviewId/${String(projectId)}/${String(number)}`);
    const evaluations = dig(call('GET', `/${project}/_apis/policy/evaluations?artifactId=${artifact}&api-version=7.1-preview.1`), 'value') ?? [];
    return azurePullView(pr, evaluations);
  };
  const host = {
    name: 'azure',
    enabled,
    openPull: ({ head, base, title, body }) => {
      const pr = call('POST', `/${project}/_apis/git/repositories/${repo}/pullrequests?${V}`, { sourceRefName: `refs/heads/${head}`, targetRefName: `refs/heads/${base}`, title, description: cut(body) });
      const number = field(pr, 'pullRequestId');
      return { url: `${org}/${project}/_git/${repo}/pullrequest/${String(number)}`, number };
    },
    updatePull: (number, { body }) => { call('PATCH', pullPath(number), { description: cut(body) }); },
    pull: (number): PullView | null => quiet(() => read(number)),
    // Completing is asynchronous on Azure Repos: wait up to 30 seconds for it, so a merge that lands at once is
    // recorded at once; one still running is read later, as a queued merge on GitHub is.
    merge: (number, { method, head, body }): void => {
      call('PATCH', pullPath(number), {
        status: 'completed',
        lastMergeSourceCommit: { commitId: head },
        completionOptions: { mergeStrategy: lookup(STRATEGY, method) ?? 'squash', mergeCommitMessage: body, deleteSourceBranch: false, transitionWorkItems: false },
      });
      const end = Date.now() + 30_000;
      while (Date.now() < end && host.pull(number)?.state === 'OPEN') pause(2000);
    },
    // Polls the blocking policies until none is still queued or running, as gh pr checks --watch does.
    watchChecks: (number, { intervalSeconds, timeoutMs }): void => {
      const end = Date.now() + timeoutMs;
      while (Date.now() < end) {
        const checks = host.pull(number)?.statusCheckRollup ?? [];
        if (!checks.some((c) => c.status === 'IN_PROGRESS')) return;
        pause(Math.min(intervalSeconds * 1000, Math.max(0, end - Date.now())));
      }
    },
    closePull: (number) => attempt(() => { call('PATCH', pullPath(number), { status: 'abandoned' }); return null; }),
    // People's comments on a pull request (#502) are not read on Azure DevOps yet: null, which the scan reads as nothing.
    pullFeedback: () => null,
    // Azure Repos has no releases: the annotated tag, which carries the notes, is the release.
    publishRelease: () => ({ url: null }),
    defaultBranch: () => {
      const ref = dig(call('GET', `/${project}/_apis/git/repositories/${repo}?${V}`), 'defaultBranch');
      return typeof ref === 'string' && ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : null;
    },
  } satisfies CodeHost;
  return host;
}
