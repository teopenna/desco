// Part of factory/lib/core.mts: the text area (#578), whose public names text/index.mts lists.
// What people and agents see of a bug's recurrence: the brief's section, intake's comment and the plan-review reason.
// Callers import from core.mts, not from here.
import type { Surface } from '../config-types.mts';
import type { RecurrenceOutcome } from '../recurrence.mts';
import { SURFACES } from '../config/index.mts';
import { RECURRENCE_PATHS_SHOWN, recurrencePaths, recurrenceTitle, recurrenceUrl } from '../recurrence.mts';
import { countable, isCount, isOneOf, isPlain } from '../values.mts';
import { ticketRef } from '../base.mts';
import { inlineCode } from '../markdown.mts';

// ---------------------------------------------------------------- what people and agents see of a recurrence (#112)

const RECURRENCE_OUTCOMES = ['merged', 'rejected', 'split'] as const;
const RECURRENCE_STATUSES = ['checked', 'unreadable'] as const;
const RECURRENCE_LINKS = new Map([['issue', 'the same issue'], ['source', 'the same Factory-Source key'], ['parent', 'a split of the same bug'], ['files', 'shared files']]);
const DAY = /^[0-9]{4}-[0-9]{2}-[0-9]{2}/;
const timesWord = (n: number): string => `${n} time${n === 1 ? '' : 's'}`;

/** One earlier job of a recurrence as the brief and the comment show it (shownRecurrenceEntry). */
interface ShownEntry {
  id: string;
  title: string;
  issue: number | null;
  pr: number | null;
  prUrl: string | null;
  outcome: RecurrenceOutcome | null;
  day: string | null;
  link: string[];
  paths: string[] | null;
}

/** A well-formed job.recurrence with only its shown entries (shownRecurrence). */
interface ShownRecurrence {
  status: typeof RECURRENCE_STATUSES[number];
  count: number;
  escalated: boolean;
  fixes: ShownEntry[];
  attempts: ShownEntry[];
  related: ShownEntry[];
}

/**
 * One stored recurrence entry as the brief and the comment show it, its title, url and paths bounded as when they were
 * stored and at most 20 paths, or null when it is not a plain object with a string id.
 */
function shownRecurrenceEntry(e: unknown): ShownEntry | null {
  if (!isPlain(e) || typeof e.id !== 'string') return null;
  const pr = countable(e.pr) ? e.pr : null;
  return {
    id: e.id,
    title: recurrenceTitle(e.title),
    issue: countable(e.issue) ? e.issue : null,
    pr,
    prUrl: pr !== null ? recurrenceUrl(e.prUrl) : null,
    outcome: isOneOf(RECURRENCE_OUTCOMES, e.outcome) ? e.outcome : null,
    day: typeof e.at === 'string' && DAY.test(e.at) ? e.at.slice(0, 10) : null,
    link: Array.isArray(e.link) ? e.link.filter((w: unknown): w is string => typeof w === 'string' && RECURRENCE_LINKS.has(w)) : [],
    paths: Array.isArray(e.paths) ? recurrencePaths(e.paths).slice(0, RECURRENCE_PATHS_SHOWN) : null,
  };
}

/**
 * The one reading of a stored job.recurrence that the brief, the intake comment and the plan-review reason share: null
 * unless it is well formed (a plain object, status checked or unreadable, count a count, escalated a boolean, and the
 * three lists arrays), else the record with only its shown entries. May throw on a hostile getter; callers that can
 * meet one catch.
 */
function shownRecurrence(r: unknown): ShownRecurrence | null {
  if (!isPlain(r)) return null;
  const { status, count, escalated, fixes, attempts, related } = r;
  if (!isOneOf(RECURRENCE_STATUSES, status) || !isCount(count) || typeof escalated !== 'boolean') return null;
  if (!Array.isArray(fixes) || !Array.isArray(attempts) || !Array.isArray(related)) return null;
  const shown = (list: readonly unknown[]): ShownEntry[] => list.map(shownRecurrenceEntry).filter((e) => e !== null);
  return { status, count, escalated, fixes: shown(fixes), attempts: shown(attempts), related: shown(related) };
}

/** The shown fixes named for the public comment and the plan-review reason: issue and pull request numbers only. */
const fixList = (fixes: readonly ShownEntry[]): string => fixes.map((f) => (f.issue !== null && f.pr !== null ? `${ticketRef(f.issue)} (PR #${f.pr})` : f.issue !== null ? ticketRef(f.issue) : f.pr !== null ? `PR #${f.pr}` : 'a local job')).join(', ');

/** One brief line for a shown entry; `changed` is the label of its paths (`Changed` or `Shared files`). */
function recurrenceEntryLine(e: ShownEntry, changed: string): string {
  const when = [e.outcome, e.day].filter((x) => x !== null).map((x) => ` ${x}`).join('');
  const pr = e.pr === null ? '' : `, PR #${e.pr}${e.prUrl === null ? '' : ` ${inlineCode(e.prUrl)}`}`;
  const link = e.link.length ? `, linked by ${e.link.map((w) => RECURRENCE_LINKS.get(w)).join(' and ')}` : '';
  const title = e.title === '' ? '' : ` Title: ${inlineCode(e.title)}.`;
  const paths = e.paths === null ? ' Its changed files were not recorded.' : ` ${changed}: ${e.paths.length ? `${e.paths.map((p) => inlineCode(p)).join(', ')}.` : 'none.'}`;
  return `- ${inlineCode(e.id)}:${when}${e.issue === null ? '' : `, issue #${e.issue}`}${pr}${link}.${title}${paths}`;
}

/** The brief's "## Earlier fixes of this bug" section from job.recurrence, or [] when it is not well formed or shows nothing. */
export function recurrenceLines(recurrence: unknown): string[] {
  const r = shownRecurrence(recurrence);
  if (!r) return [];
  const head = ['## Earlier fixes of this bug', ''];
  if (r.status === 'unreadable') return [...head, 'The factory could not read the earlier jobs, so it does not know whether this bug was fixed before.', ''];
  let lead: string;
  if (r.escalated && r.count >= 1) lead = `This bug has been fixed ${timesWord(r.count)} before and came back. The earlier fixes did not hold. Find out why each one did not hold, from its pull request and the files it changed, before you design or build a new one.`;
  else if (r.count >= 1) lead = `This bug has been fixed ${timesWord(r.count)} before and came back. Read what each earlier fix changed, and why it did not hold, before you start.`;
  else if (r.attempts.length) lead = `No earlier job fixed this bug, but ${r.attempts.length} earlier job${r.attempts.length === 1 ? '' : 's'} on it ended without a merge. Read why before you start.`;
  else if (r.related.length) lead = 'No earlier job on this bug was found.';
  else return [];
  const own = [...r.fixes, ...r.attempts].map((e) => recurrenceEntryLine(e, 'Changed'));
  const related = r.related.map((e) => recurrenceEntryLine(e, 'Shared files'));
  return [
    ...head, lead, '',
    ...(own.length ? [...own, ''] : []),
    ...(related.length ? ['### Earlier jobs that changed the same files (not counted as this bug)', '', ...related, ''] : []),
  ];
}

/** What intake's accept comment adds about a bug's recurrence: '' unless it was fixed before or could not be checked. Names no title, path or job id. Never throws. */
export function recurrenceComment(recurrence: unknown): string {
  try {
    const r = shownRecurrence(recurrence);
    if (!r) return '';
    if (r.status === 'unreadable') return ' The factory could not read its earlier jobs, so it could not check whether this bug was fixed before.';
    if (r.count < 1) return '';
    const list = fixList(r.fixes);
    const fixed = list ? ` This bug was fixed before in ${list}.` : ` This bug was fixed ${timesWord(r.count)} before.`;
    return r.escalated ? `${fixed} Those fixes did not hold, so the plan has a design stage and a human plan review.` : fixed;
  } catch {
    return '';
  }
}

const PLAN_REVIEW_REASON = 'Plan review: read spec.md and approve it, or give feedback, before any code is written.';

/**
 * The reason the spec acceptance blocks with for a plan review. After a return to design (the newest job.reroutes entry
 * whose redesign names a surface) it names the surprise and says the code is on the branch; otherwise the first-pass text.
 * An escalated recurrence adds that its earlier fixes did not hold. Never throws.
 */
export function planReviewReason(job: unknown): string {
  try {
    if (!isPlain(job)) return PLAN_REVIEW_REASON;
    const entries: readonly unknown[] = Array.isArray(job.reroutes) ? job.reroutes : [];
    const named = (e: unknown): Surface[] => (isPlain(e) && Array.isArray(e.redesign) ? [...new Set(e.redesign.filter((s: unknown): s is Surface => isOneOf(SURFACES, s)))] : []);
    const names = entries.map(named).findLast((n) => n.length);
    const reason = names
      ? `Plan review: the gate sent this job back to design because the build touched ${names.join(', ')}, which the plan did not cover.`
        + ' Read design.md and spec.md and approve them, or give feedback, before the job builds again; the code built so far stays on the branch.'
      : PLAN_REVIEW_REASON;
    const r = shownRecurrence(job.recurrence);
    if (!r || r.escalated !== true || r.count < 1) return reason;
    const list = fixList(r.fixes);
    return `${reason} This bug came back after ${r.count} earlier fix${r.count === 1 ? '' : 'es'}${list ? ` (${list})` : ''}: they did not hold.`;
  } catch {
    return PLAN_REVIEW_REASON;
  }
}
