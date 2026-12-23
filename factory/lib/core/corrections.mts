// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
// Human corrections (#469): a person changing lines a factory job added, soon after it merged, is the plainest sign of
// what the factory got wrong on this project. job.mjs reads git; these functions judge what it read.
import { DEFAULT_CONFIG } from './config/index.mts';
import { parseDiff } from './diff.mts';
import type { DiffFile } from './diff.mts';
import { dig, isCount, isOneOf, isPlain } from './values.mts';

/** The lines a job added, by path: distinct trimmed lines, first-seen order. */
export type AddedLines = Record<string, string[]>;

/** A later commit that changed the job's lines: the paths it touched among the job's, and how many of the job's lines. */
export interface Correction {
  sha: string;
  at: string | null;
  files: string[];
  lines: number;
  focus: number;
}

/** Why a commit that touched the job's lines is not a correction. */
export type CorrectionSkipReason = 'factory' | 'revert' | 'incidental';

export interface CorrectionSkip {
  sha: string;
  why: CorrectionSkipReason;
}

export interface CorrectionScan {
  corrections: Correction[];
  skipped: CorrectionSkip[];
}

/** A window after a job ended: since and until are ISO times, or both null when no end time is read. */
export interface ReadWindow {
  open: boolean;
  since: string | null;
  until: string | null;
}

export interface CorrectionStats {
  merged: number;
  corrected: number;
  commits: number;
  lines: number;
}

export type FeedbackKind = 'comment' | 'review' | 'line';

/** One piece of a person's feedback on a pull request, as pullFeedback keeps it. */
export interface PullFeedback {
  id: string;
  kind: FeedbackKind;
  state: string | null;
  path: string | null;
  line: number | null;
  at: string | null;
  text: string;
}

export interface ReviewCommentStats {
  ended: number;
  commented: number;
  comments: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
// A line with fewer non-space characters than this (a brace, `});`, `end`) proves nothing when it matches.
const MIN_CHARS = 4;
// A commit that takes out this share or more of the job's lines undoes the job: a revert, not a correction.
const REVERT_SHARE = 0.9;
const REVERT_SUBJECT = /^Revert "/;
// A commit is about the job when at least this share of the lines it changed are the job's, and at least MIN_LINES of
// them: a feature or a refactor that passes through two of the job's lines among hundreds is not a correction. Set on
// this repository's own history (#469): every commit under 0.25 was a later feature or a move.
const MIN_FOCUS = 0.5;
const MIN_LINES = 2;

const isSafeInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);

/**
 * How many days after a merge a person's change still counts as a correction of the job.
 * Requires: cfg anything.
 * Ensures: cfg.learning.correctionWindowDays when it is a safe integer of 0 or more, else DEFAULT_CONFIG's (14); 0 turns
 * the scan off. Never throws.
 */
export function correctionWindowDays(cfg: unknown): number {
  const v = dig(cfg, 'learning', 'correctionWindowDays');
  return isCount(v) ? v : DEFAULT_CONFIG.learning.correctionWindowDays;
}

/**
 * The problems of cfg.learning, for the config check.
 * Ensures: [] when cfg is not a plain object, learning is undefined, or learning is a plain object whose
 * correctionWindowDays is absent or a safe integer of 0 or more and whose ignoreAuthors is absent or a list of strings;
 * else one string per problem. Never throws.
 */
export function learningConfigProblems(cfg: unknown): string[] {
  if (!isPlain(cfg) || cfg.learning === undefined) return [];
  const learning = cfg.learning;
  if (!isPlain(learning)) return ['learning must be an object.'];
  const v = learning.correctionWindowDays;
  const problems = v === undefined || isCount(v) ? [] : [`learning.correctionWindowDays must be a whole number of days, 0 or more (it is ${JSON.stringify(v)}).`];
  const a = learning.ignoreAuthors;
  if (a !== undefined && !(Array.isArray(a) && a.every((x) => typeof x === 'string'))) problems.push('learning.ignoreAuthors must be a list of account names.');
  return problems;
}

// The line as compared: trimmed, and only when it holds enough to mean something.
const meaningful = (text: unknown): string | null => {
  const t = typeof text === 'string' ? text.trim() : '';
  return t.replace(/\s/g, '').length >= MIN_CHARS ? t : null;
};

const isText = (t: string | null): t is string => Boolean(t);

/**
 * The lines a job added, by file, as the correction scan compares them.
 * Requires: diff the job's diff, base...head, as git writes it.
 * Ensures: returns a plain object mapping each path to the distinct trimmed added lines with at least four non-space
 * characters, in first-seen order; a file with none is left out. A non-string diff gives {}. Never throws.
 */
export function jobAddedLines(diff: unknown): AddedLines {
  const out: AddedLines = {};
  if (typeof diff !== 'string') return out;
  try {
    for (const file of parseDiff(diff)) {
      const lines = [...new Set(file.added.map((a) => meaningful(a.text)).filter(isText))];
      if (lines.length) Object.defineProperty(out, file.path, { value: lines, enumerable: true, writable: true, configurable: true });
    }
  } catch { /* a diff parseDiff cannot read adds nothing */ }
  return out;
}

/**
 * Which later commits corrected a merged job's lines.
 * Requires: added as jobAddedLines gives it; commits the base branch's commits after the merge, oldest first, each
 * `{ sha, at, subject, factoryJob, diff }`, factoryJob the commit's Factory-Job trailer or null; factoryRefs the issue
 * and pull request numbers of the factory's own jobs (a Set or a list), for commits made before jobs carried trailers.
 * Ensures: returns `{ corrections, skipped }`. A commit with a Factory-Job trailer (the job's own landing commit, another
 * job, a follow-up job), or whose subject names one of factoryRefs as `(#N)`, is skipped as 'factory'. Otherwise its
 * removed lines are compared, trimmed, with the job's added lines of the same path; a removed line the same commit adds
 * back in any file is a move, not a change, and does not count. A commit that changes none is left out of both lists.
 * focus is the share of the lines the commit changed (moves left out, each path and trimmed text once) that are the
 * job's, to three places; a commit under 0.5, or changing fewer than two of the job's lines, is skipped as 'incidental'. A commit whose subject starts with
 * `Revert "`, or that removes at least 90% of the job's lines, is skipped as 'revert'. Every other is a correction
 * `{ sha, at, files, lines, focus }`: the paths it touched among the job's, in diff order, and how many of the job's lines it
 * removed or rewrote. Commits keep their order. Any malformed commit is left out. Never throws.
 */
export function findCorrections(added: unknown, commits: unknown, factoryRefs: unknown = []): CorrectionScan {
  const given: unknown[] = factoryRefs instanceof Set ? [...factoryRefs] : Array.isArray(factoryRefs) ? [...factoryRefs] : [];
  const refs = new Set(given.filter(isSafeInt));
  const corrections: Correction[] = [];
  const skipped: CorrectionSkip[] = [];
  const own = isPlain(added) ? added : {};
  const total = Object.values(own).reduce((n: number, lines) => n + (Array.isArray(lines) ? lines.length : 0), 0);
  if (!total) return { corrections, skipped };
  const sets = new Map<string, Set<unknown>>();
  for (const [path, lines] of Object.entries(own)) if (Array.isArray(lines)) sets.set(path, new Set<unknown>(lines));
  const list: unknown[] = Array.isArray(commits) ? commits : [];
  for (const c of list) {
    if (!isPlain(c)) continue;
    const sha = c.sha;
    if (typeof sha !== 'string' || !/^[0-9a-f]{7,64}$/.test(sha)) continue;
    const subject = c.subject;
    const factoryJob = c.factoryJob;
    const named = typeof subject === 'string' ? [...subject.matchAll(/\(#(\d{1,9})\)/g)].some((m) => refs.has(Number(m[1]))) : false;
    if ((typeof factoryJob === 'string' && factoryJob.trim()) || named) { skipped.push({ sha, why: 'factory' }); continue; }
    let files: DiffFile[];
    try { files = typeof c.diff === 'string' ? parseDiff(c.diff) : []; } catch { continue; }
    const readded = new Set(files.flatMap((f) => f.added.map((a) => meaningful(a.text)).filter(isText)));
    const touched: string[] = [];
    let lines = 0;
    // Every line the commit changed, moves left out: the share that is the job's says whether the commit is about the job.
    const changed = new Set(files.flatMap((f) => f.removed.map((r) => meaningful(r.text)).filter((t): t is string => isText(t) && !readded.has(t)).map((t) => `${f.path}\0${t}`))).size;
    for (const f of files) {
      const mine = sets.get(f.path);
      if (!mine) continue;
      const hit = new Set(f.removed.map((r) => meaningful(r.text)).filter((t) => t && mine.has(t) && !readded.has(t)));
      if (hit.size) { touched.push(f.path); lines += hit.size; }
    }
    if (!lines) continue;
    if ((typeof subject === 'string' && REVERT_SUBJECT.test(subject)) || lines >= REVERT_SHARE * total) { skipped.push({ sha, why: 'revert' }); continue; }
    const focus = changed ? Math.round((1000 * lines) / changed) / 1000 : 0;
    if (focus < MIN_FOCUS || lines < MIN_LINES) { skipped.push({ sha, why: 'incidental' }); continue; }
    corrections.push({ sha, at: typeof c.at === 'string' ? c.at : null, files: touched.slice(0, 20), lines, focus });
  }
  return { corrections, skipped };
}

/**
 * Whether a merged job is still inside the correction window, and the window's end.
 * Requires: job a job record; now an ISO time; cfg the config.
 * Ensures: `{ open, since, until }`: since the time of the job's last transition to merged, until since plus the window;
 * open is true when the window is not 0, the job is merged, has a gated base and head, and now is before until.
 * Otherwise open is false (since and until null when no merge time is read). Never throws.
 */
export function correctionScope(job: unknown, now: string, cfg: unknown): ReadWindow {
  const days = correctionWindowDays(cfg);
  const history = isPlain(job) && job.stage === 'merged' ? job.history : undefined;
  const merged = Array.isArray(history) ? history.findLast((h) => isPlain(h) && h.stage === 'merged') : null;
  const at = isPlain(merged) ? merged.at : undefined;
  const since = typeof at === 'string' && Number.isFinite(Date.parse(at)) ? at : null;
  if (!since) return { open: false, since: null, until: null };
  const until = new Date(Date.parse(since) + days * DAY_MS).toISOString();
  const lastGate = dig(job, 'lastGate');
  const gated = isPlain(lastGate) && typeof lastGate.base === 'string' && typeof lastGate.head === 'string';
  return { open: days > 0 && gated && Date.parse(now) < Date.parse(until), since, until };
}

/**
 * Corrections across jobs, for job.mjs stats.
 * Ensures: `{ merged, corrected, commits, lines }`: merged jobs, those with at least one recorded correction, and the
 * recorded corrections and lines over all of them. A malformed record counts as none. Never throws.
 */
export function correctionStats(jobs: unknown): CorrectionStats {
  let merged = 0, corrected = 0, commits = 0, lines = 0;
  const list: unknown[] = Array.isArray(jobs) ? jobs : [];
  for (const j of list) {
    if (!isPlain(j) || j.stage !== 'merged') continue;
    merged += 1;
    const recorded: unknown[] = Array.isArray(j.corrections) ? j.corrections : [];
    const counts = recorded.map((c) => (isPlain(c) ? c.lines : undefined)).filter(isSafeInt);
    if (counts.length) corrected += 1;
    commits += counts.length;
    lines += counts.reduce((n, l) => n + l, 0);
  }
  return { merged, corrected, commits, lines };
}

// ---------------------------------------------------------------- what people say on factory pull requests (#502)

// A comment with fewer non-space characters than this ("LGTM", "Tracked by #463.") carries no lesson.
const MIN_FEEDBACK_CHARS = 20;
// Accounts that review automatically: their comments are a tool's output, not a person's judgement.
const BOT_LOGIN = /\[bot\]$/i;
const FEEDBACK_KINDS: readonly FeedbackKind[] = ['comment', 'review', 'line'];

/**
 * The window in which people's comments on a job's pull request are read: from the job's merge or rejection for
 * learning.correctionWindowDays (the same window as human corrections). `open` only for a merged or rejected job with
 * a pull request number, inside the window, with a window above 0.
 * Requires: job, now (an ISO time) and cfg anything. Ensures: `{ open, since, until }`; never throws.
 */
export function reviewCommentScope(job: unknown, now: string, cfg: unknown): ReadWindow {
  const shut = { open: false, since: null, until: null };
  try {
    if (!isPlain(job)) return shut;
    const stage = job.stage;
    if ((stage !== 'merged' && stage !== 'rejected') || !isSafeInt(dig(job, 'pr', 'number'))) return shut;
    const ended = Array.isArray(job.history) ? job.history.findLast((h) => isPlain(h) && h.stage === stage) : null;
    const at = isPlain(ended) ? ended.at : undefined;
    const since = typeof at === 'string' && Number.isFinite(Date.parse(at)) ? at : null;
    if (!since) return shut;
    const days = correctionWindowDays(cfg);
    const until = new Date(Date.parse(since) + days * DAY_MS).toISOString();
    return { open: days > 0 && Date.parse(now) < Date.parse(until), since, until };
  } catch {
    return shut;
  }
}

// One comment, review or line comment as read from the code host, before pullFeedback judges it.
interface FeedbackEntry {
  id: unknown;
  kind: FeedbackKind;
  state: string | null;
  path: string | null;
  line: number | null;
  at: unknown;
  text: unknown;
  who: unknown;
}

/**
 * People's feedback on a pull request, from what the code host returned: `raw` is `{ comments, reviews, lines }` as
 * GitHub gives them (`gh pr view --json comments,reviews`, and the pull request's line comments from its REST API).
 * Keeps a comment, a review's text or a line comment when its author is not a bot (a login ending in `[bot]`, a REST
 * user of type Bot, or a login in cfg.learning.ignoreAuthors), it holds at least 20 non-space characters, and it is
 * not a `/factory` command. Gives `[{ id, kind, state, path, line, at, text }]` oldest first, each id once; authors
 * are left out, since the lesson is in what was said.
 * Requires: raw and cfg anything. Ensures: never throws; `[]` for anything it cannot read.
 */
export function pullFeedback(raw: unknown, cfg: unknown = DEFAULT_CONFIG): PullFeedback[] {
  try {
    if (!isPlain(raw)) return [];
    const learning = dig(cfg, 'learning');
    const authors: unknown[] = isPlain(learning) && Array.isArray(learning.ignoreAuthors) ? learning.ignoreAuthors : DEFAULT_CONFIG.learning.ignoreAuthors;
    const ignore = new Set(authors.filter((a) => typeof a === 'string').map((a) => a.toLowerCase()));
    const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isPlain) : []);
    const person = (who: unknown): boolean => {
      if (!isPlain(who)) return false;
      const login = typeof who.login === 'string' ? who.login : '';
      return Boolean(login) && !BOT_LOGIN.test(login) && who.type !== 'Bot' && !ignore.has(login.toLowerCase());
    };
    const entries: FeedbackEntry[] = [
      ...list(raw.comments).map((c): FeedbackEntry => ({ id: c.id, kind: 'comment', state: null, path: null, line: null, at: c.createdAt, text: c.body, who: c.author })),
      ...list(raw.reviews).map((r): FeedbackEntry => ({ id: r.id, kind: 'review', state: typeof r.state === 'string' ? r.state : null, path: null, line: null, at: r.submittedAt, text: r.body, who: r.author })),
      ...list(raw.lines).map((l): FeedbackEntry => ({ id: l.id, kind: 'line', state: null, path: typeof l.path === 'string' ? l.path : null, line: isSafeInt(l.line) ? l.line : null, at: l.created_at, text: l.body, who: l.user })),
    ];
    const seen = new Set<string>();
    const kept: PullFeedback[] = [];
    for (const e of entries) {
      const id = typeof e.id === 'string' || isSafeInt(e.id) ? String(e.id) : null;
      const text = typeof e.text === 'string' ? e.text.trim() : '';
      if (!id || seen.has(`${e.kind}:${id}`) || !person(e.who) || text.replace(/\s/g, '').length < MIN_FEEDBACK_CHARS || /^\/factory\b/i.test(text)) continue;
      seen.add(`${e.kind}:${id}`);
      kept.push({ id, kind: e.kind, state: e.state, path: e.path, line: e.line, at: typeof e.at === 'string' ? e.at : null, text });
    }
    return kept.sort((a, b) => (a.at ?? '').localeCompare(b.at ?? ''));
  } catch {
    return [];
  }
}

// A piece of feedback as renderPullFeedback shows it: a known kind and its text; the rest read only when present.
interface ShownFeedback {
  kind: FeedbackKind;
  text: string;
  state?: unknown;
  path?: unknown;
  line?: unknown;
  at?: unknown;
}

const isShown = (e: unknown): e is ShownFeedback => isPlain(e) && isOneOf(FEEDBACK_KINDS, e.kind) && typeof e.text === 'string';

/**
 * pr-comments.md: every piece of feedback pullFeedback kept, oldest first, each under a heading that says what it is
 * (a comment, a review and its state, or a line comment and its place), with its text quoted.
 * Requires: entries anything. Ensures: a string ending in one line break; never throws.
 */
export function renderPullFeedback(entries: unknown): string {
  try {
    const list = Array.isArray(entries) ? entries.filter(isShown) : [];
    const head = (e: ShownFeedback): string => {
      if (e.kind === 'review') return `Review${e.state ? ` (${String(e.state).toLowerCase().replaceAll('_', ' ')})` : ''}`;
      if (e.kind === 'line') return `Line comment${e.path ? ` on \`${String(e.path)}${e.line ? `:${String(e.line)}` : ''}\`` : ''}`;
      return 'Comment';
    };
    const date = (at: unknown): string => (typeof at === 'string' && at ? `, ${at.slice(0, 10)}` : '');
    const blocks = list.map((e, i) => `## ${i + 1}. ${head(e)}${date(e.at)}\n\n${e.text.split(/\r?\n/).map((l) => `> ${l}`).join('\n')}`);
    return `# What people said on the pull request\n\nRead by \`job.mjs corrections\` after the job ended. Each is a person's judgement of the factory's work: find what the factory missed.\n\n${blocks.join('\n\n') || 'None.'}\n`;
  } catch {
    return '# What people said on the pull request\n\nNone.\n';
  }
}

/**
 * Pull request feedback across jobs, for job.mjs stats: `{ ended, commented, comments }`: merged or rejected jobs with a
 * pull request, those with at least one recorded comment, and the recorded comments. Never throws.
 */
export function reviewCommentStats(jobs: unknown): ReviewCommentStats {
  let ended = 0, commented = 0, comments = 0;
  const list: unknown[] = Array.isArray(jobs) ? jobs : [];
  for (const j of list) {
    if (!isPlain(j) || (j.stage !== 'merged' && j.stage !== 'rejected') || !isPlain(j.pr)) continue;
    ended += 1;
    const recorded: unknown[] = Array.isArray(j.reviewComments) ? j.reviewComments : [];
    const ids = recorded.filter((c) => isPlain(c) && typeof c.id === 'string');
    if (ids.length) commented += 1;
    comments += ids.length;
  }
  return { ended, commented, comments };
}
