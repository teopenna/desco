// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
// The pure side of the GitLab adapter (factory/lib/gitlab.mts): a merge request read from GitLab's REST API v4 turned
// into the view decideHostMerge reads (GitHub's field names), a project member's access level turned into the
// role tracker.trusted lists, and a merge request's notes turned into the comments pullFeedback reads, so the merge
// rules, the comment trust rule and the learning filter stay the same on either host.
import type { PullView, RollupCheck } from './types.mts';
import { isPlain, isWhole, lookup } from './values.mts';

/** Who wrote a note, in GitHub's words. */
export interface NoteAuthor {
  login: string;
  type: 'Bot' | 'User';
}

/** A merge request's notes in the shape GitHub gives a pull request's feedback. `id`, `body` and the times are passed on as GitLab sent them. */
export interface PullFeedback {
  comments: { id: unknown; body: unknown; createdAt: unknown; author: NoteAuthor | null }[];
  reviews: never[];
  lines: { id: unknown; body: unknown; created_at: unknown; path: string | null; line: number | null; user: NoteAuthor | null }[];
}

// detailed_merge_status values (GitLab 15.6+) and what decideHostMerge should make of each. Any other value blocks,
// so an unknown rule waits for a person rather than merging.
const SETTLING = ['checking', 'unchecked', 'preparing', 'approvals_syncing'];
const PIPELINE_RUNNING = ['created', 'waiting_for_resource', 'preparing', 'pending', 'running', 'scheduled'];

/** A head pipeline as one rollup entry: success and skipped are green, a running one is running, the rest is red. */
function pipelineCheck(p: Record<string, unknown>): RollupCheck {
  const status = typeof p.status === 'string' ? p.status : '';
  const name = `pipeline ${isWhole(p.id) ? p.id : ''}`.trim();
  if (status === 'success') return { name, status: 'COMPLETED', conclusion: 'SUCCESS' };
  if (status === 'skipped') return { name, status: 'COMPLETED', conclusion: 'SKIPPED' };
  if (PIPELINE_RUNNING.includes(status)) return { name, status: 'IN_PROGRESS' };
  // failed, canceled and manual (a pipeline waiting for someone to start a job) all need a person.
  return { name, status: 'COMPLETED', conclusion: status ? status.toUpperCase() : 'UNKNOWN' };
}

/**
 * A GitLab merge request (GET /projects/:id/merge_requests/:iid) as `{ state, headRefOid, mergeable,
 * mergeStateStatus, reviewDecision, statusCheckRollup }`, the view decideHostMerge reads; null when `mr` is not an
 * object. A field GitLab leaves out maps to a value decideHostMerge treats as unreadable or blocked, never as clean.
 */
export function gitlabPullView(mr: unknown): PullView | null {
  if (!isPlain(mr)) return null;
  const state = lookup({ opened: 'OPEN', merged: 'MERGED', closed: 'CLOSED', locked: 'CLOSED' }, mr.state) ?? '';
  const detail = typeof mr.detailed_merge_status === 'string' ? mr.detailed_merge_status : '';
  const conflict = mr.has_conflicts === true || detail === 'conflict';
  let status = 'BLOCKED';
  if (mr.draft === true || mr.work_in_progress === true || detail === 'draft_status') status = 'DRAFT';
  else if (conflict) status = 'DIRTY';
  else if (detail === 'need_rebase') status = 'BEHIND';
  else if (detail === 'mergeable') status = 'CLEAN';
  else if (SETTLING.includes(detail)) status = 'UNKNOWN';
  const reviewDecision = lookup({ not_approved: 'REVIEW_REQUIRED', requested_changes: 'CHANGES_REQUESTED' }, detail) ?? '';
  return {
    state,
    headRefOid: typeof mr.sha === 'string' ? mr.sha : null,
    mergeable: conflict ? 'CONFLICTING' : 'MERGEABLE',
    mergeStateStatus: status,
    reviewDecision,
    statusCheckRollup: isPlain(mr.head_pipeline) ? [pipelineCheck(mr.head_pipeline)] : [],
  };
}

/**
 * The role tracker.trusted compares for a GitLab project member's access level: Owner (50) is OWNER, Maintainer (40)
 * MEMBER, Developer (30) COLLABORATOR, as on GitHub the owner, an organization member and a collaborator with write
 * access; anyone else, a member below Developer or not a member at all, is NONE.
 */
export function gitlabRole(accessLevel: unknown): 'OWNER' | 'MEMBER' | 'COLLABORATOR' | 'NONE' {
  if (!isWhole(accessLevel)) return 'NONE';
  if (accessLevel >= 50) return 'OWNER';
  if (accessLevel >= 40) return 'MEMBER';
  if (accessLevel >= 30) return 'COLLABORATOR';
  return 'NONE';
}

// The user name GitLab gives a project or group access token's bot user: `project_<id>_bot_<32 hex>`, or on older
// GitLab `project_<id>_bot`, either with an optional counter (research note N25). A note's author carries no bot
// flag, so this name is the only bot GitLab lets us recognise.
const TOKEN_BOT = /^(?:project|group)_\d+_bot(?:_[0-9a-f]+|\d*)$/i;

/** A note's author as GitHub's `{ login, type }`, or null when it names no user. */
function noteAuthor(author: unknown): NoteAuthor | null {
  if (!isPlain(author) || typeof author.username !== 'string' || !author.username) return null;
  return { login: author.username, type: TOKEN_BOT.test(author.username) ? 'Bot' : 'User' };
}

// A path from GitLab's reply is shown inside backticks in pr-comments.md and kept in a recorded mistake, so only a
// bounded one without control characters or backticks counts; anything else could break the heading it sits in.
const USABLE_PATH = /^[^\u0000-\u001f\u007f`]{1,300}$/;

/** The file and line a diff note sits on: the new side when usable, else the old (a removed line), else null. */
function notePlace(position: unknown): { path: string | null; line: number | null } {
  const p = isPlain(position) ? position : {};
  const path = [p.new_path, p.old_path].find((v): v is string => typeof v === 'string' && USABLE_PATH.test(v)) ?? null;
  const line = [p.new_line, p.old_line].find((v): v is number => Number.isSafeInteger(v)) ?? null;
  return { path, line };
}

/**
 * A merge request's notes (GET /projects/:id/merge_requests/:iid/notes) as the `{ comments, reviews, lines }` GitHub
 * gives, the shape core's pullFeedback reads, so the same filter keeps a person's words on either host.
 * Requires: notes any JSON value; entries that are not objects are skipped.
 * Ensures (AC1): a system note is left out; a DiffNote becomes a line comment `{ id, body, created_at, path, line,
 * user }` and any other note a comment `{ id, body, createdAt, author }`, each list in input order; `reviews` is [].
 * Ensures (AC3): never throws; anything not an array gives `{ comments: [], reviews: [], lines: [] }`.
 * Ensures: a line comment's path is 1 to 300 characters with no control character or backtick, else the other side's,
 * else null.
 */
export function gitlabPullFeedback(notes: unknown): PullFeedback {
  const comments: PullFeedback['comments'] = [];
  const lines: PullFeedback['lines'] = [];
  for (const n of Array.isArray(notes) ? notes : []) {
    if (!isPlain(n) || n.system === true) continue;
    const who = noteAuthor(n.author);
    if (n.type === 'DiffNote') lines.push({ id: n.id, body: n.body, created_at: n.created_at, ...notePlace(n.position), user: who });
    else comments.push({ id: n.id, body: n.body, createdAt: n.created_at, author: who });
  }
  return { comments, reviews: [], lines };
}
