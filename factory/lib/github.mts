// GitHub behind the tracker and code host interfaces (hosts.mts): each method issues exactly the gh call the factory
// made before the interfaces existed, so a FACTORY_GH stub logs the same arguments, bodies and order.
import {
  GH_ENABLED,
  gh,
  ghTry,
} from './env.mts';
import type { GhOptions } from './env.mts';
import { dig } from './core/values.mts';
import { HostError, answerList, field } from './hosts.mts';
import type { CodeHost, Tracker } from './hosts.mts';

/** Runs gh, turning a disabled GitHub or a failing gh into a HostError that keeps gh's message and stderr. */
function run(args: readonly string[], opts?: GhOptions): string {
  if (!GH_ENABLED) throw new HostError('GitHub is disabled (FACTORY_NO_GH is set)', 'GitHub disabled');
  try {
    return gh(args, opts);
  } catch (e) {
    const stderr = dig(e, 'stderr');
    const message = String(dig(e, 'message'));
    throw new HostError(message, String(stderr || message).trim(), stderr);
  }
}

/** gh's printed JSON, unread. */
const parse = (text: string): unknown => JSON.parse(text);
const labelNames = (labels: unknown): unknown => (Array.isArray(labels) ? labels.map((l) => field(l, 'name')) : labels);
const lastLine = (out: string): string => out.split(/\r?\n/).pop() ?? '';
/** A comment author's login; an author that is not there (null, or any falsy value) is passed on as it is. */
const loginOf = (author: unknown): unknown => author && field(author, 'login');

/** GitHub Issues as the factory's tracker. */
export function githubTracker(cfg: unknown): Tracker {
  // gh is given the label as its text, as execFileSync turns any argument into text.
  const label = (): string => String(field(cfg, 'label'));
  return {
    name: 'github',
    enabled: GH_ENABLED,
    readyTickets: () => answerList(parse(run(['issue', 'list', '--label', label(), '--state', 'open', '--limit', '200', '--json', 'number,title,body,labels'])))
      .map((i) => ({ id: field(i, 'number'), title: field(i, 'title'), body: field(i, 'body'), labels: labelNames(field(i, 'labels')) })),
    openTicketIds: () => answerList(parse(run(['issue', 'list', '--state', 'open', '--limit', '1000', '--json', 'number']))).map((i) => field(i, 'number')),
    openTickets: () => answerList(parse(run(['issue', 'list', '--state', 'open', '--limit', '1000', '--json', 'number,title,body,labels,url'])))
      .map((i) => ({ id: field(i, 'number'), title: field(i, 'title'), body: field(i, 'body'), labels: labelNames(field(i, 'labels')), url: field(i, 'url') })),
    ticket: (id) => {
      const t = parse(run(['issue', 'view', String(id), '--json', 'number,title,body,url']));
      return { id: field(t, 'number'), title: field(t, 'title'), body: field(t, 'body'), url: field(t, 'url') };
    },
    ticketStatus: (id) => {
      const t = parse(run(['issue', 'view', String(id), '--json', 'state,labels']));
      return { open: field(t, 'state') === 'OPEN', labels: labelNames(field(t, 'labels')) };
    },
    comments: (id) => answerList(field(parse(run(['issue', 'view', String(id), '--json', 'comments'])), 'comments'))
      .map((c) => ({ id: field(c, 'id'), body: field(c, 'body'), createdAt: field(c, 'createdAt'), author: loginOf(field(c, 'author')), role: field(c, 'authorAssociation') })),
    comment: (id, body) => { ghTry(['issue', 'comment', String(id), '--body', body]); },
    addLabel: (id, name) => {
      if (ghTry(['issue', 'edit', String(id), '--add-label', name]).ok) return;
      ghTry(['label', 'create', name, '--color', name === `${label()}:needs-human` ? 'D93F0B' : 'FBCA04']);
      ghTry(['issue', 'edit', String(id), '--add-label', name]);
    },
    removeLabel: (id, name) => { ghTry(['issue', 'edit', String(id), '--remove-label', name]); },
    ensureLabel: (name) => { ghTry(['label', 'create', name, '--color', 'BFD4F2']); },
    create: ({ title, body, labels }) => {
      const url = lastLine(run(['issue', 'create', '--title', title, '--label', labels.join(','), '--body-file', '-'], { input: body }));
      const last = url.split('/').pop() ?? '';
      return { id: /^\d+$/.test(last) ? Number(last) : null, url };
    },
    edit: (id, { title, body }) => { run(['issue', 'edit', String(id), '--title', title, '--body-file', '-'], { input: body }); },
    reopen: (id, comment) => { run(['issue', 'reopen', String(id), '--comment', comment]); },
    // The pull request body's Closes #<n> links the issue and closes it on merge, so neither needs a gh call.
    linkPull: () => {},
    resolve: () => {},
    assignedToMe: () => answerList(parse(run(['issue', 'list', '--assignee', '@me', '--state', 'open', '--limit', '1000', '--json', 'number']))).map((i) => field(i, 'number')),
    findBySource: (key, state) => {
      const found = parse(run(['issue', 'list', '--state', state, '--search', `"Factory-Source: ${key}" in:body`, '--json', 'number,state', '--limit', '1']));
      if (!Array.isArray(found)) throw new Error('the search did not return a list');
      if (!found.length) return null;
      const first: unknown = found[0];
      return { id: dig(first, 'number'), open: dig(first, 'state') === 'OPEN' };
    },
  } satisfies Tracker;
}

/** The default branch `gh repo view` names, or null when it names none; a gh that fails or prints no JSON throws a HostError. */
function defaultBranch(): unknown {
  const out = run(['repo', 'view', '--json', 'defaultBranchRef'], { timeout: 30_000 });
  let view: unknown;
  try { view = parse(out); } catch { throw new HostError('gh repo view printed no JSON'); }
  return dig(view, 'defaultBranchRef', 'name') ?? null;
}

/**
 * GitHub pull requests as the factory's code host. `merge` merges only the head it is given (--match-head-commit).
 * Ensures (AC4): `defaultBranch()` returns the repository's default branch as gh names it (unchecked), or null, and
 * throws a HostError when gh fails, times out after 30 seconds or prints no JSON.
 */
export function githubCodeHost(): CodeHost {
  return {
    name: 'github',
    enabled: GH_ENABLED,
    openPull: ({ head, base, title, body }) => {
      const url = lastLine(run(['pr', 'create', '--head', head, '--base', base, '--title', title, '--body-file', '-'], { input: body }));
      return { url, number: Number(url.split('/').pop()) };
    },
    updatePull: (number, { body }) => { run(['pr', 'edit', String(number), '--body-file', '-'], { input: body }); },
    pull: (number) => {
      const r = ghTry(['pr', 'view', String(number), '--json', 'state,headRefOid,mergeable,mergeStateStatus,reviewDecision,statusCheckRollup']);
      try { return r.ok ? parse(r.out) : null; } catch { return null; }
    },
    merge: (number, { method, head, body }) => {
      if (method === 'rebase') run(['pr', 'merge', String(number), '--rebase', '--match-head-commit', head]);
      else run(['pr', 'merge', String(number), `--${method}`, '--match-head-commit', head, '--body-file', '-'], { input: body });
    },
    watchChecks: (number, { intervalSeconds, timeoutMs }) => {
      ghTry(['pr', 'checks', String(number), '--required', '--watch', '--fail-fast', '--interval', String(intervalSeconds)], { timeout: timeoutMs });
    },
    closePull: (number) => {
      const closed = ghTry(['pr', 'close', String(number)]);
      return closed.ok ? { ok: true, value: null } : { ok: false, err: closed.err };
    },
    // What people said on the pull request (#502): its comments and reviews, and its line comments from the REST API
    // (the first 100; an empty list when that call fails). Throws a HostError when gh cannot read the pull request.
    pullFeedback: (number) => {
      const view = parse(run(['pr', 'view', String(number), '--json', 'comments,reviews']));
      const comments = field(view, 'comments');
      const reviews = field(view, 'reviews');
      const r = ghTry(['api', `repos/{owner}/{repo}/pulls/${String(number)}/comments?per_page=100`]);
      let lines: unknown = [];
      try { lines = r.ok ? parse(r.out) : []; } catch { lines = []; }
      return { comments, reviews, lines };
    },
    // A GitHub release on an existing tag; returns its url.
    publishRelease: ({ tag, title, notes }) => ({ url: lastLine(run(['release', 'create', tag, '--verify-tag', '--title', title, '--notes-file', '-'], { input: notes })) }),
    defaultBranch,
  } satisfies CodeHost;
}
