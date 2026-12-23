// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
import { LINE_BREAKERS } from './base.mts';
import { DEFAULT_CONFIG } from './config/index.mts';
import type { Config } from './config-types.mts';
import { countable, isCount, isPlain } from './values.mts';
import { trimSpaceTab } from './markdown.mts';

// ---------------------------------------------------------------- recurring bugs (#112)

/** The recurrence rules recurrenceRules gives. */
export type RecurrenceRules = Config['recurrence'];

/** The stages a recurrence entry can show: a fix is `merged`, an attempt `rejected` or `split`. */
export type RecurrenceOutcome = 'merged' | 'rejected' | 'split';

/** One earlier job as decideRecurrence records it, its title, url and paths bounded. */
export interface RecurrenceEntry {
  id: string;
  title: string;
  type: string | null;
  issue: number | null;
  pr: number | null;
  prUrl: string | null;
  outcome: RecurrenceOutcome;
  at: string | null;
  link: string[];
  paths: string[] | null;
}

/** What decideRecurrence decides about a bug: whether it was fixed before, and the earlier jobs it links. */
export interface Recurrence {
  at: string | null;
  status: 'checked' | 'unreadable';
  count: number;
  escalated: boolean;
  fixes: RecurrenceEntry[];
  attempts: RecurrenceEntry[];
  related: RecurrenceEntry[];
}

/** One job record read once into what decideRecurrence uses; `S` is what its stage is known to be. */
interface RecurrenceRecord<S = unknown> {
  id: string;
  stage: S;
  title: string;
  type: string | null;
  issue: number | null;
  key: string | null;
  pr: number | null;
  prUrl: string | null;
  changedPaths: string[] | null;
  at: string | null;
  children: number[];
  parent: string | null;
}

const SOURCE_LABEL = 'Factory-Source:';
// LINE_BREAKERS without its global flag, so test() keeps no lastIndex between calls.
const LINE_BREAKER = new RegExp(LINE_BREAKERS.source);
const RECURRENCE_KEY_MAX = 200;
export const RECURRENCE_PATHS_SHOWN = 20;
const RECURRENCE_RELATED_MAX = 5;
const MERGED_PATHS_KEPT = 300;
const RECURRENCE_TITLE_MAX = 200;
const RECURRENCE_URL_MAX = 300;
const RECURRENCE_PATH_MAX = 300;
// An issue number a recurrence reads: a safe integer from 1.
const recurrenceIssue = (v: unknown): number | null => (countable(v) ? v : null);
// A Factory-Source key a recurrence reads: what sourceKeyOf can return.
const recurrenceKey = (v: unknown): string | null => (typeof v === 'string' && v.length >= 1 && v.length <= RECURRENCE_KEY_MAX && !LINE_BREAKER.test(v) && trimSpaceTab(v) === v ? v : null);
// Titles, pull request urls and paths come from other jobs and are replayed into later briefs, so each is bounded:
// a title cut to 200 characters (never half a surrogate pair), an https url of at most 300 without spaces or a user
// part, and only the paths of at most 300 characters.
export const recurrenceTitle = (v: unknown): string => (typeof v === 'string' ? v.slice(0, RECURRENCE_TITLE_MAX).toWellFormed() : '');
const HTTPS_URL = /^https:\/\/[^\s@]+$/;
export const recurrenceUrl = (v: unknown): string | null => (typeof v === 'string' && v.length <= RECURRENCE_URL_MAX && HTTPS_URL.test(v) ? v : null);
export const recurrencePaths = (v: readonly unknown[]): string[] => v.filter((s): s is string => typeof s === 'string' && s.length <= RECURRENCE_PATH_MAX);

/**
 * The Factory-Source key a collected issue carries (collect.mjs writes `Factory-Source: <key>` as the body's last line), or
 * null. A line qualifies when it starts at its first character with exactly the label and its value, spaces and tabs
 * removed at both ends, is 1 to 200 characters with no LINE_BREAKERS character; the last qualifying line wins. Lines
 * are split at CRLF, LF and a lone CR only. Never throws.
 */
export function sourceKeyOf(issueText: unknown): string | null {
  if (typeof issueText !== 'string') return null;
  let key: string | null = null;
  for (const line of issueText.split(/\r\n|\n|\r/)) {
    if (!line.startsWith(SOURCE_LABEL)) continue;
    const value = recurrenceKey(trimSpaceTab(line.slice(SOURCE_LABEL.length)));
    if (value !== null) key = value;
  }
  return key;
}

/**
 * Usable recurrence rules: escalateAt a safe integer of 0 or more (0 never escalates), commonFileJobs one of 1 or more,
 * each else its default. Each value is read in its own try, and the whole body in one, since isPlain throws on a
 * revoked Proxy. Never throws.
 */
export function recurrenceRules(raw: unknown): RecurrenceRules {
  const defaults = (): RecurrenceRules => ({ ...DEFAULT_CONFIG.recurrence });
  try {
    const rules = defaults();
    if (!isPlain(raw)) return rules;
    try {
      const v = raw.escalateAt;
      if (isCount(v)) rules.escalateAt = v;
    } catch { /* the default stays */ }
    try {
      const v = raw.commonFileJobs;
      if (countable(v)) rules.commonFileJobs = v;
    } catch { /* the default stays */ }
    return rules;
  } catch {
    return defaults();
  }
}

/** What a merge records about the files it changed: their count, and the first 300 paths (decideRecurrence reads them). */
export function filesRecord(files: readonly string[]): { filesChanged: number; changedPaths: string[] } {
  return { filesChanged: files.length, changedPaths: files.slice(0, MERGED_PATHS_KEPT) };
}

/** The `at` of the last history entry at `stage`, or null. May throw on a hostile getter; the caller catches. */
function lastAtStage(history: unknown, stage: unknown): string | null {
  let at: string | null = null;
  if (!Array.isArray(history)) return at;
  for (const h of history) if (isPlain(h) && h.stage === stage && typeof h.at === 'string') at = h.at;
  return at;
}

/**
 * One job record read once into what decideRecurrence uses, its title, url and paths bounded, or null when it is not a
 * plain object, its id is not a string or a read throws.
 */
function recurrenceRecord(job: unknown): RecurrenceRecord | null {
  try {
    if (!isPlain(job)) return null;
    const { id, title, type, issue, sourceKey, stage, pr, changedPaths, history, children, parent } = job;
    if (typeof id !== 'string') return null;
    const plainPr = isPlain(pr);
    const number = plainPr ? pr.number : null;
    const url = plainPr ? pr.url : null;
    return {
      id, stage,
      title: recurrenceTitle(title),
      type: typeof type === 'string' ? type : null,
      issue: recurrenceIssue(issue),
      key: recurrenceKey(sourceKey),
      pr: recurrenceIssue(number),
      prUrl: recurrenceUrl(url),
      changedPaths: Array.isArray(changedPaths) ? recurrencePaths(changedPaths) : null,
      at: lastAtStage(history, stage),
      children: isPlain(children) ? Object.values(children).filter(countable) : [],
      parent: typeof parent === 'string' ? parent : null,
    };
  } catch {
    return null;
  }
}

/** Sorts by `at`, ascending or descending, with a null `at` last; the sort is stable, so equal values keep jobs order. */
const byAt = (descending: boolean) => (a: { at: string | null }, b: { at: string | null }): number => {
  if (a.at === b.at) return 0;
  if (a.at === null) return 1;
  if (b.at === null) return -1;
  return (a.at < b.at) === descending ? 1 : -1;
};

const unreadableRecurrence = (at: string | null): Recurrence => ({ at, status: 'unreadable', count: 0, escalated: false, fixes: [], attempts: [], related: [] });

const isMerged = (r: RecurrenceRecord): r is RecurrenceRecord<'merged'> => r.stage === 'merged';
const isAttempt = (r: RecurrenceRecord): r is RecurrenceRecord<'rejected' | 'split'> => r.stage === 'rejected' || r.stage === 'split';

/**
 * Has this bug been fixed before? `subject` is { id, type, issue, sourceKey, files } of the job being planned; `jobs` are
 * the job records of this machine. Null unless the subject is a bug. A record is linked when it shares a valid issue
 * number or Factory-Source key with the subject or with another linked record (followed until nothing changes), or is a
 * child of a linked split (its issue among the split's `children`, or its `parent` the split's id). Linked records at
 * `merged` are fixes, at `rejected` or `split` attempts, oldest first; merged records that are not linked but share a
 * file with the subject are related, newest first, at most 5, minus files at least commonFileJobs merged records
 * changed. It escalates at recurrenceRules' escalateAt fixes (0 never). Every input is read once into a snapshot, each
 * in its own try: a subject that cannot be read gives null, a cfg the defaults, a record is skipped, and a `jobs` that
 * is not an array or cannot be copied gives the unreadable record. The first record of each id is the one read, and
 * the subject's own id is left out. Never throws.
 */
export function decideRecurrence(subject: unknown, jobs: unknown, cfg: unknown = DEFAULT_CONFIG, at: unknown = null): Recurrence | null {
  const when = typeof at === 'string' ? at : null;
  try {
    let self: { id: unknown; type: unknown; issue: unknown; sourceKey: unknown; files: string[] };
    try {
      if (!isPlain(subject)) return null;
      const { id, type, issue, sourceKey, files } = subject;
      self = { id, type, issue, sourceKey, files: Array.isArray(files) ? recurrencePaths(files) : [] };
    } catch {
      return null;
    }
    if (self.type !== 'bug') return null;
    let rules: RecurrenceRules;
    try {
      rules = recurrenceRules(isPlain(cfg) ? cfg.recurrence : undefined);
    } catch {
      rules = recurrenceRules(undefined);
    }
    let list: unknown[];
    try {
      if (!Array.isArray(jobs)) return unreadableRecurrence(when);
      list = Array.from(jobs);
    } catch {
      return unreadableRecurrence(when);
    }
    const selfId = typeof self.id === 'string' ? self.id : null;
    const ids = new Set<string>();
    const records: RecurrenceRecord[] = [];
    for (const job of list) {
      const r = recurrenceRecord(job);
      if (!r || r.id === selfId || ids.has(r.id)) continue;
      ids.add(r.id);
      records.push(r);
    }
    // The closure: issues, keys and linked split ids grow until no record links.
    const selfIssue = recurrenceIssue(self.issue);
    const selfKey = recurrenceKey(self.sourceKey);
    const issues = new Set<number | null>(selfIssue === null ? [] : [selfIssue]);
    const keys = new Set<string | null>(selfKey === null ? [] : [selfKey]);
    const splits = new Set<string | null>();
    const childIssues = new Set<number | null>();
    const linked = new Set<RecurrenceRecord>();
    for (let grew = true; grew;) {
      grew = false;
      for (const r of records) {
        if (linked.has(r) || !(issues.has(r.issue) || keys.has(r.key) || splits.has(r.parent))) continue;
        linked.add(r);
        grew = true;
        if (r.issue !== null) issues.add(r.issue);
        if (r.key !== null) keys.add(r.key);
        if (r.stage !== 'split') continue;
        splits.add(r.id);
        for (const c of r.children) { issues.add(c); childIssues.add(c); }
      }
    }
    // How many of the subject and the linked records hold each issue and key, for the link words.
    const issueHolders = new Map<number | null, number>();
    const keyHolders = new Map<string | null, number>();
    const tally = <K,>(map: Map<K, number>, v: K): void => { if (v !== null) map.set(v, (map.get(v) ?? 0) + 1); };
    for (const r of [{ issue: selfIssue, key: selfKey }, ...linked]) { tally(issueHolders, r.issue); tally(keyHolders, r.key); }
    const linkOf = (r: RecurrenceRecord): string[] => [
      ...((issueHolders.get(r.issue) ?? 0) >= 2 ? ['issue'] : []),
      ...((keyHolders.get(r.key) ?? 0) >= 2 ? ['source'] : []),
      ...(childIssues.has(r.issue) || splits.has(r.parent) ? ['parent'] : []),
    ];
    const entry = (r: RecurrenceRecord<RecurrenceOutcome>, link: string[], paths: string[] | null): RecurrenceEntry => ({ id: r.id, title: r.title, type: r.type, issue: r.issue, pr: r.pr, prUrl: r.prUrl, outcome: r.stage, at: r.at, link, paths });
    const own = (r: RecurrenceRecord<RecurrenceOutcome>): RecurrenceEntry => entry(r, linkOf(r), r.changedPaths ? r.changedPaths.slice(0, RECURRENCE_PATHS_SHOWN) : null);
    const ordered = records.filter((r) => linked.has(r));
    const fixes = ordered.filter(isMerged).map(own).sort(byAt(false));
    const attempts = ordered.filter(isAttempt).map(own).sort(byAt(false));
    // Related: merged records sharing a file that fewer than commonFileJobs merged records changed, compared lower-cased.
    const lowered = new Map<RecurrenceRecord<'merged'>, Set<string>>();
    for (const r of records.filter(isMerged)) if (r.changedPaths) lowered.set(r, new Set(r.changedPaths.map((p) => p.toLowerCase())));
    const counts = new Map<string, number>();
    for (const set of lowered.values()) for (const p of set) counts.set(p, (counts.get(p) ?? 0) + 1);
    const related: RecurrenceEntry[] = [];
    for (const [r, set] of lowered) {
      if (linked.has(r)) continue;
      const paths = self.files.filter((p) => set.has(p.toLowerCase()) && (counts.get(p.toLowerCase()) ?? 0) < rules.commonFileJobs);
      if (paths.length) related.push(entry(r, ['files'], paths.slice(0, RECURRENCE_PATHS_SHOWN)));
    }
    const count = fixes.length;
    return {
      at: when, status: 'checked', count, escalated: rules.escalateAt > 0 && count >= rules.escalateAt,
      fixes, attempts, related: related.sort(byAt(true)).slice(0, RECURRENCE_RELATED_MAX),
    };
  } catch {
    return unreadableRecurrence(when);
  }
}
