// GitLab behind the tracker and code host interfaces (hosts.mts): issues as tickets, merge requests as pull requests.
// Every call is one `glab api` request to GitLab's REST API v4, so glab holds the account and finds the project from
// the checkout's remote (the :id placeholder); FACTORY_GLAB names a Node script that stands in for glab, so tests play
// GitLab on every OS, and FACTORY_NO_GLAB turns GitLab off. A merge request comes back in the shape decideHostMerge
// reads (gitlabPullView), and a comment's author carries the role its project access level maps to (gitlabRole).
import { execFileSync } from 'node:child_process';
import {
  gitlabPullFeedback,
  gitlabPullView,
  gitlabRole,
} from './core.mts';
import { ROOT } from './env.mts';
import { dig, isWhole } from './core/values.mts';
import type { PullView } from './core/types.mts';
import { HostError, attempt, field } from './hosts.mts';
import type { CodeHost, Tracker } from './hosts.mts';

const enabled = (): boolean => !process.env.FACTORY_NO_GLAB;
const PER_PAGE = '100';

/** Runs glab, turning a disabled GitLab or a failing glab into a HostError that keeps glab's message and stderr. */
function glab(args: readonly string[], input: string | undefined): string {
  if (!enabled()) throw new HostError('GitLab is disabled (FACTORY_NO_GLAB is set)', 'GitLab disabled');
  const stub = process.env.FACTORY_GLAB;
  const [cmd, pre]: [string, string[]] = stub ? [process.execPath, [stub]] : ['glab', []];
  try {
    return execFileSync(cmd, [...pre, ...args], { cwd: ROOT, encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024, timeout: 120_000 });
  } catch (e) {
    const stderr = dig(e, 'stderr');
    const message = String(dig(e, 'message'));
    const err = String(stderr || message).trim().split(/\r?\n/)[0] ?? '';
    throw new HostError(message, err, stderr);
  }
}

/** api's options: `body` sent as JSON, `query` as GET fields, and `all` to follow every page. */
interface ApiOptions {
  body?: unknown;
  query?: Record<string, unknown>;
  all?: boolean;
}

/**
 * One REST request: `body` is sent as JSON on stdin, `query` as GET fields (glab turns them into the query string),
 * and `all` follows every page. Returns the parsed answer, or null for an empty one.
 */
function api(method: string, path: string, { body, query = {}, all = false }: ApiOptions = {}): unknown {
  const fields = Object.entries(query).flatMap(([k, v]) => ['-f', `${k}=${String(v)}`]);
  const args = ['api', '-X', method, path, ...fields, ...(all ? ['--paginate'] : []), ...(body === undefined ? [] : ['--input', '-'])];
  const out = glab(args, body === undefined ? undefined : JSON.stringify(body)).trim();
  if (!out) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(out); } catch { throw new HostError(`glab api ${method} ${path} printed no JSON`); }
  return parsed;
}

/** Like api, but a failure is swallowed: for the calls the GitHub adapter makes through ghTry. */
const tryApi = (method: string, path: string, opts?: ApiOptions): unknown => { try { return api(method, path, opts); } catch (e) { if (e instanceof HostError) return null; throw e; } };

const issuePath = (id: unknown): string => `projects/:id/issues/${encodeURIComponent(String(id))}`;
const pullPath = (number: unknown): string => `projects/:id/merge_requests/${encodeURIComponent(String(number))}`;
const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const ticketOf = (i: unknown): { id: unknown; title: unknown; body: unknown; labels: unknown[] } => ({ id: field(i, 'iid'), title: field(i, 'title'), body: field(i, 'description') ?? '', labels: listOf(field(i, 'labels')) });

/** Whether `body` has a line equal to the source line for `key`, or, for a key ending in `:`, a line starting with it. */
function holdsSource(body: unknown, key: string): boolean {
  const line = `Factory-Source: ${key}`;
  return (typeof body === 'string' ? body : '').split(/\r?\n/).some((l) => l === line || (key.endsWith(':') && l.startsWith(line)));
}

/** GitLab issues as the factory's tracker. Ticket ids are issue iids, so `Closes #<n>` in a merge request closes them. */
export function gitlabTracker(cfg: unknown): Tracker {
  const openIssues = (query: Record<string, unknown> = {}): unknown[] => listOf(api('GET', 'projects/:id/issues', { query: { state: 'opened', per_page: PER_PAGE, ...query }, all: true }));
  const tracker = {
    name: 'gitlab',
    enabled: enabled(),
    readyTickets: () => openIssues({ labels: field(cfg, 'label') }).map(ticketOf),
    openTicketIds: () => openIssues().map((i) => field(i, 'iid')),
    openTickets: () => openIssues().map((i) => ({ ...ticketOf(i), url: field(i, 'web_url') })),
    ticket: (id) => {
      const i = api('GET', issuePath(id));
      return { id: field(i, 'iid'), title: field(i, 'title'), body: field(i, 'description') ?? '', url: field(i, 'web_url') };
    },
    ticketStatus: (id) => {
      const i = api('GET', issuePath(id));
      return { open: field(i, 'state') === 'opened', labels: listOf(field(i, 'labels')) };
    },
    // System notes (label changes and the like) are not comments. Each author's role comes from the project's members,
    // inherited ones included, read once per call; an author who is not a member is NONE.
    comments: (id) => {
      const notes = listOf(api('GET', `${issuePath(id)}/notes`, { query: { sort: 'asc', order_by: 'created_at', per_page: PER_PAGE }, all: true }));
      const members = new Map(listOf(api('GET', 'projects/:id/members/all', { query: { per_page: PER_PAGE }, all: true })).map((m) => [field(m, 'username'), field(m, 'access_level')]));
      return notes.filter((n) => field(n, 'system') !== true).map((n) => {
        const author = dig(field(n, 'author'), 'username') ?? null;
        return { id: field(n, 'id'), body: field(n, 'body'), createdAt: field(n, 'created_at'), author, role: gitlabRole(members.get(author)) };
      });
    },
    comment: (id, body) => { tryApi('POST', `${issuePath(id)}/notes`, { body: { body } }); },
    // GitLab creates a label it does not know when an issue is given it, so addLabel needs no fallback.
    addLabel: (id, name) => { tryApi('PUT', issuePath(id), { body: { add_labels: name } }); },
    removeLabel: (id, name) => { tryApi('PUT', issuePath(id), { body: { remove_labels: name } }); },
    ensureLabel: (name) => { tryApi('POST', 'projects/:id/labels', { body: { name, color: '#BFD4F2' } }); },
    // A split's children are plain issues, as on GitHub: `parent` is shown by the "Part of #<n>" line in the body.
    create: ({ title, body, labels }) => {
      const i = api('POST', 'projects/:id/issues', { body: { title, description: body, labels: labels.join(',') } });
      const iid = dig(i, 'iid');
      return { id: isWhole(iid) ? iid : null, url: dig(i, 'web_url') ?? null };
    },
    edit: (id, { title, body }) => { api('PUT', issuePath(id), { body: { title, description: body } }); },
    reopen: (id, comment): void => {
      api('PUT', issuePath(id), { body: { state_event: 'reopen' } });
      tracker.comment(id, comment);
    },
    // The merge request body's Closes #<n> links the issue; resolve closes it only when that did not, such as when the
    // code is not on GitLab or the target branch is not the default one.
    linkPull: () => {},
    resolve: (id): void => {
      if (tracker.ticketStatus(id).open) api('PUT', issuePath(id), { body: { state_event: 'close' } });
    },
    assignedToMe: () => openIssues({ scope: 'assigned_to_me' }).map((i) => field(i, 'iid')),
    findBySource: (key, state) => {
      const found = listOf(api('GET', 'projects/:id/issues', { query: { search: `Factory-Source: ${key}`, in: 'description', state: state === 'open' ? 'opened' : 'all', per_page: PER_PAGE } }));
      const hit = found.find((i) => holdsSource(field(i, 'description'), key));
      return hit ? { id: field(hit, 'iid'), open: field(hit, 'state') === 'opened' } : null;
    },
  } satisfies Tracker;
  return tracker;
}

/** Waits `ms` without a busy loop, so watchChecks can poll synchronously. */
const pause = (ms: number): void => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

/**
 * GitLab merge requests as the factory's code host. `merge` merges only the head it is given (sha).
 * Ensures (AC4): `defaultBranch()` returns the project's `default_branch` (unchecked), or null when the answer has none,
 * and throws a HostError when glab fails.
 */
export function gitlabCodeHost(): CodeHost {
  const host = {
    name: 'gitlab',
    enabled: enabled(),
    openPull: ({ head, base, title, body }) => {
      const mr = api('POST', 'projects/:id/merge_requests', { body: { source_branch: head, target_branch: base, title, description: body } });
      return { url: field(mr, 'web_url'), number: field(mr, 'iid') };
    },
    updatePull: (number, { body }) => { api('PUT', pullPath(number), { body: { description: body } }); },
    pull: (number): PullView | null => gitlabPullView(tryApi('GET', pullPath(number))),
    // squash and merge send the factory's message; rebase sends none and leaves it to the project's merge method,
    // since GitLab rebases through the project setting, not a per-merge choice.
    merge: (number, { method, head, body }) => {
      const message = method === 'squash' ? { squash: true, squash_commit_message: body } : method === 'merge' ? { squash: false, merge_commit_message: body } : {};
      api('PUT', `${pullPath(number)}/merge`, { body: { sha: head, should_remove_source_branch: false, ...message } });
    },
    // Polls the head pipeline until it stops running or the time is up, as gh pr checks --watch does.
    watchChecks: (number, { intervalSeconds, timeoutMs }): void => {
      const end = Date.now() + timeoutMs;
      while (Date.now() < end) {
        const checks = host.pull(number)?.statusCheckRollup ?? [];
        if (!checks.some((c) => c.status === 'IN_PROGRESS')) return;
        pause(Math.min(intervalSeconds * 1000, Math.max(0, end - Date.now())));
      }
    },
    closePull: (number) => attempt(() => { api('PUT', pullPath(number), { body: { state_event: 'close' } }); return null; }),
    // What people said on the merge request (#502, #506): its notes, oldest first, every page, shaped as GitHub's comments
    // and line comments (gitlabPullFeedback). Throws a HostError when glab cannot read them.
    pullFeedback: (number) => gitlabPullFeedback(listOf(api('GET', `${pullPath(number)}/notes`, { query: { sort: 'asc', order_by: 'created_at', per_page: PER_PAGE }, all: true }))),
    // A GitLab release on an existing tag; returns its url.
    publishRelease: ({ tag, title, notes }) => {
      const made = api('POST', 'projects/:id/releases', { body: { tag_name: tag, name: title, description: notes } });
      return { url: dig(made, '_links', 'self') ?? null };
    },
    defaultBranch: () => dig(api('GET', 'projects/:id'), 'default_branch') ?? null,
  } satisfies CodeHost;
  return host;
}
