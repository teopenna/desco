// Part of factory/lib/core.mts, split by area: the commands area (#588), what the lesson command of the job program
// decides, with the tracker tickets of lessons waiting for a check and the per-job lesson sets (#280). Each function
// takes the facts its command gathered, and returns what the command must do, in order; the command
// (factory/cli/job/lesson.mts, lesson-tickets.mts, lesson-sets.mts) only applies it. A step that needs a fact known
// only after an effect (the memory read, a tracker answer) is a phase of its own. The lesson rules themselves are in
// ../memory/. Callers import from core.mts.
import { LESSON_AGENTS, TYPES } from '../config/index.mts';
import { ticketRef } from '../base.mts';
import { isTicketId } from '../tickets.mts';
import { addLesson, changePromotion, defersLessonTickets, editLesson, isArchived, lessonSet, lessonsToFile, markSeen, promotionOf, promotionTicket, readLessonSet, unarchiveLesson } from '../memory/index.mts';
import { archivedDay } from '../text/lessons.mts';
import { dig, lookup } from '../values.mts';
import type { Config } from '../config-types.mts';
import type { TicketId } from '../tickets.mts';
import type { LessonSetFile, PromotionTicket, StoredLesson } from '../memory/index.mts';
import type { CommandJob, FlagInput, Refusal } from './feedback.mts';
import type { Thrown } from './planner.mts';

/** The flags of a command line as these decisions read them. */
export type LessonFlags = Readonly<Record<string, FlagInput>>;

/** Two outcomes told apart only by whether the checkout has an origin remote, which the command asks only when it meets this. */
export interface ByOrigin<T> {
  readonly kind: 'by-origin';
  readonly withOrigin: T;
  readonly withoutOrigin: T;
}

/** What a lesson command does about tracker tickets once the memory is saved and its lines said. */
export type TicketStep =
  | { readonly kind: 'none' }
  | { readonly kind: 'say'; readonly lines: readonly string[] }
  /** fileLessonTickets over `lessons`. */
  | { readonly kind: 'file'; readonly lessons: readonly unknown[] }
  /** updateLessonTicket of `lesson`, then fileLessonTickets over `lessons`. */
  | { readonly kind: 'update-and-file'; readonly lesson: unknown; readonly lessons: readonly unknown[] }
  | ByOrigin<TicketStep>;

/** What a lesson command does: save `save` as the memory unless null, say `lines` one by one, then take the ticket step. */
export interface LessonApply {
  readonly kind: 'apply';
  readonly save: readonly unknown[] | null;
  readonly lines: readonly string[];
  readonly tickets: TicketStep;
}

const TAGS = ['agents', 'types', 'surfaces'] as const;
const NONE: TicketStep = { kind: 'none' };
const csv = (v: FlagInput): string[] => (v && v !== true ? String(v).split(',').map((s) => s.trim()).filter(Boolean) : []);
const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const refuse = (message: string): Refusal => ({ kind: 'refuse', message });
const thrown = (e: unknown): Thrown => ({ kind: 'throw', message: String(dig(e, 'message')) });
const byOrigin = <T,>(withOrigin: T, withoutOrigin: T): ByOrigin<T> => ({ kind: 'by-origin', withOrigin, withoutOrigin });
const apply = (save: readonly unknown[] | null, lines: readonly string[], tickets: TicketStep = NONE): LessonApply => ({ kind: 'apply', save, lines, tickets });

const LESSON_USAGE = `Usage: lesson add --text "<what to do differently>" [--agents ${LESSON_AGENTS.join(',')}] [--types ${TYPES.join(',')}] [--surfaces <csv>] [--kind <k>] [--draft "<the check>"] [--job <job>]
       lesson edit <id> [--text "..."] [--agents <csv>] [--types <csv>] [--surfaces <csv>]
       lesson seen <id> [--job <job>] [--kind <k>] [--draft "<the check>"]   |   lesson remove <id>   |   lesson list
       lesson draft <id> [--kind <k>] [--draft "<the check>"]   |   lesson landed <id> --check "<what and where>" | --reopen   |   lesson file   |   lesson unarchive <id>`;

// The flags each lesson action reads a value from: given with no value, they are refused before anything is saved.
const LESSON_VALUE_FLAGS: Record<string, string[]> = { add: ['kind', 'draft'], seen: ['kind', 'draft'], draft: ['kind', 'draft'], landed: ['check'] };

// ---------------------------------------------------------------- lesson

/** The changes `lesson edit` asks for: only the flags given, the tags as lists. */
export interface LessonEdit {
  text?: string;
  agents?: string[];
  types?: string[];
  surfaces?: string[];
}

/** The first phase of lesson: a refusal before the memory is read, an edit or unarchive to make, or read the memory (and the --job job) for any other action. */
export type LessonStart =
  | Refusal
  | { readonly kind: 'edit'; readonly id: string; readonly changes: LessonEdit }
  | { readonly kind: 'unarchive'; readonly id: string }
  | { readonly kind: 'load'; readonly job: string | null };

/**
 * Decides what lesson does before it reads the memory: `edit` and `unarchive` need an id and refuse --job (neither is
 * a sighting), and edit refuses a bare --text or tag flag; any other action reads the memory, then the job --job names.
 */
export function decideLessonStart(words: readonly string[], flags: LessonFlags): LessonStart {
  const [action, id] = words;
  if (action === 'edit') {
    if (!id) return refuse(LESSON_USAGE);
    if (Object.hasOwn(flags, 'job')) return refuse('lesson edit does not take --job: an edit is not a sighting (use lesson seen).');
    if (flags.text === true) return refuse('--text needs a value.');
    for (const key of TAGS) if (flags[key] === true) return refuse(`--${key} needs a value; give "" to clear it.`);
    const changes: LessonEdit = {};
    if (typeof flags.text === 'string') changes.text = flags.text;
    for (const key of TAGS) if (Object.hasOwn(flags, key)) changes[key] = csv(flags[key]);
    return { kind: 'edit', id, changes };
  }
  if (action === 'unarchive') {
    if (!id) return refuse(LESSON_USAGE);
    if (Object.hasOwn(flags, 'job')) return refuse('lesson unarchive does not take --job: bringing a lesson back is not a sighting (use lesson seen).');
    return { kind: 'unarchive', id };
  }
  return { kind: 'load', job: typeof flags.job === 'string' && flags.job ? flags.job : null };
}

/** Decides `lesson edit` on the memory read: the edited memory and its line, or what editLesson refused (thrown). The seen count is kept. */
export function decideLessonEdit(lessons: readonly unknown[], id: string, changes: LessonEdit, now: string): Thrown | LessonApply {
  try {
    const r = editLesson(lessons, id, changes, now);
    return apply(r.lessons, [`Edited lesson ${id} (seen=${String(r.lesson.seen)} kept).`]);
  } catch (e) { return thrown(e); }
}

/** Decides `lesson unarchive` on the memory as read: thrown when it is no list, as the other actions say it; else the lesson back in the briefs of jobs planned from now on, or what unarchiveLesson refused (thrown). */
export function decideLessonUnarchive(memory: unknown, id: string, input: { readonly cfg: Config; readonly now: string }): Thrown | LessonApply {
  if (!Array.isArray(memory)) return { kind: 'throw', message: 'factory/memory/lessons.json is not a list of lessons.' };
  try {
    return apply(unarchiveLesson(memory, id, input.now, input.cfg).lessons, [`Lesson ${id} is back in briefs of jobs planned from now on.`]);
  } catch (e) { return thrown(e); }
}

/** The facts the lesson command gathers for any action but edit and unarchive. */
export interface LessonInput {
  /** The memory, as a list of lessons. */
  readonly lessons: readonly unknown[];
  /** The job --job names, loaded; undefined without one. */
  readonly job: CommandJob | undefined;
  readonly trackerEnabled: boolean;
  readonly cfg: Config;
  readonly now: string;
}

/** The lesson command's decision for any action but edit and unarchive. */
export type LessonDecision = Refusal | Thrown | LessonApply | ByOrigin<LessonApply>;

/** The `{ draft }` promotion change that --kind and --draft ask for, or null when neither is given. */
function draftChange(flags: LessonFlags): { draft: Record<string, unknown> } | null {
  const draft: Record<string, unknown> = {};
  if (Object.hasOwn(flags, 'kind')) draft.kind = flags.kind;
  if (Object.hasOwn(flags, 'draft')) draft.text = flags.draft;
  return Object.keys(draft).length ? { draft } : null;
}

/** What a sighting says: the plain count, or that the lesson now waits for a check, or that its landed check missed. */
function sightingLine(lesson: unknown, cfg: Config): string {
  const p = promotionOf(lesson, cfg);
  const [id, seen] = [dig(lesson, 'id'), dig(lesson, 'seen')];
  if (p?.state === 'landed') return `Lesson ${String(id)} has gone wrong ${String(seen)} times, though its check landed (${String(p.check)}). Say in the retro why the check did not catch it.`;
  const count = `Lesson ${String(id)} has now gone wrong ${String(seen)} times.`;
  return p ? `${count} Advice is not working: it now waits for a check (${p.kind}), and the spec check must answer it on every job whose brief carries it.` : count;
}

function promotionNote(lesson: unknown, cfg: Config): string {
  const p = promotionOf(lesson, cfg);
  if (!p) return '';
  if (p.state === 'landed') return `  landed: ${String(p.check)}`;
  return `  waiting ${p.kind}${p.issue === null ? ', not filed' : ` ${ticketRef(p.issue)}`}`;
}

/** `lesson list`: the lessons not archived, then the archived ones under their own line, each in memory order. */
function lessonList(lessons: readonly unknown[], cfg: Config): string {
  if (!lessons.length) return 'No lessons yet.';
  const entry = (l: unknown, tail = ''): string => {
    const [types, surfaces] = [listOf(dig(l, 'types')), listOf(dig(l, 'surfaces'))];
    return `${String(dig(l, 'id'))}  seen=${String(dig(l, 'seen'))}  [${listOf(dig(l, 'agents')).join(',')}]${types.length ? ` types=${types.join(',')}` : ''}${surfaces.length ? ` surfaces=${surfaces.join(',')}` : ''}${promotionNote(l, cfg)}${tail}\n     ${String(dig(l, 'text'))}`;
  };
  const archived = lessons.filter((l) => isArchived(l, cfg));
  const live = lessons.filter((l) => !archived.includes(l)).map((l) => entry(l));
  const gone = archived.length ? ['Archived (left out of new briefs):', ...archived.map((l) => entry(l, `  archived ${archivedDay(l)}`))] : [];
  return [...live, ...gone].join('\n');
}

/**
 * `lesson add` and `lesson seen`: the lesson added (or, the same text again, counted as a sighting) or sighted, with
 * --kind and --draft applied after; those two are refused, before anything is saved, unless the sighting left the
 * lesson waiting. Tickets: for a job still waiting to be learned they wait for its `learned`, which is said when a
 * ticket is owed, the tracker on and the checkout has an origin; otherwise the drafted lesson's ticket is updated and
 * any lesson that needs one is filed.
 */
function decideSighting(action: 'add' | 'seen', id: string | undefined, flags: LessonFlags, input: LessonInput): Refusal | Thrown | LessonApply {
  const { job, cfg, now } = input;
  const change = draftChange(flags);
  let lessons: readonly unknown[];
  let lessonId: string | undefined = id;
  let duplicate = false;
  let unarchived = false;
  try {
    if (action === 'add') {
      const agents = csv(flags.agents);
      const r = addLesson(input.lessons, { text: flags.text, agents: agents.length ? agents : ['all'], types: csv(flags.types), surfaces: csv(flags.surfaces), job: job?.id }, now, cfg);
      ({ lessons, duplicate, unarchived } = r);
      lessonId = String(r.lesson.id);
    } else ({ lessons, unarchived } = markSeen(input.lessons, id, job?.id, now, cfg));
  } catch (e) { return thrown(e); }
  if (change) {
    try {
      lessons = changePromotion(lessons, lessonId, change, cfg, now).lessons;
    } catch (e) {
      return refuse(dig(e, 'baseState') ? `${String(dig(e, 'message'))} Run it without --kind and --draft.` : String(dig(e, 'message')));
    }
  }
  const lesson = lessons.find((l) => dig(l, 'id') === lessonId);
  const said = action === 'seen' ? sightingLine(lesson, cfg)
    : !duplicate ? `Added lesson ${String(lessonId)}.`
      : [`That lesson already exists as ${String(lessonId)}; counted it as happening again.`, ...(promotionOf(lesson, cfg) ? [sightingLine(lesson, cfg)] : [])].join('\n');
  const lines = [said, ...(unarchived ? [`Lesson ${String(lessonId)} was archived; this sighting brings it back into briefs of jobs planned from now on.`] : [])];
  // A job still waiting to be learned has its tickets filed and edited once, by its `learned`.
  if (defersLessonTickets(job)) {
    const owed = lessonsToFile(lessons, cfg).length > 0 || Boolean(change && promotionOf(lesson, cfg)?.issue);
    const notice: TicketStep = { kind: 'say', lines: [`Ticket filing for lesson(s) waits for learned (job ${String(job?.id)} is waiting to be learned).`] };
    return apply(lessons, lines, owed && input.trackerEnabled ? byOrigin(notice, NONE) : NONE);
  }
  return apply(lessons, lines, change ? { kind: 'update-and-file', lesson, lessons } : { kind: 'file', lessons });
}

/**
 * Decides lesson's actions on the memory read: list, add, seen, draft, landed, file and remove, each saving the
 * memory before it says anything and handling tickets last. A bare value flag of the action is refused first; an
 * unknown action is the usage; a change the memory rules refuse is thrown as they word it.
 */
export function decideLesson(action: string | undefined, id: string | undefined, flags: LessonFlags, input: LessonInput): LessonDecision {
  const { cfg, now } = input;
  for (const flag of lookup(LESSON_VALUE_FLAGS, String(action)) ?? []) if (flags[flag] === true) return refuse(`--${flag} needs a value.`);
  const find = (lessons: readonly unknown[], lessonId: unknown): unknown => lessons.find((l) => dig(l, 'id') === lessonId);
  if (action === 'list') return apply(null, [lessonList(input.lessons, cfg)]);
  if (action === 'add' || action === 'seen') return decideSighting(action, id, flags, input);
  if (action === 'draft') {
    const change = draftChange(flags);
    if (!id || !change) return refuse(LESSON_USAGE);
    let lessons: unknown[];
    try { lessons = changePromotion(input.lessons, id, change, cfg, now).lessons; } catch (e) { return thrown(e); }
    return apply(lessons, [`Lesson ${id}'s draft changed.`], { kind: 'update-and-file', lesson: find(lessons, id), lessons });
  }
  if (action === 'landed') {
    const reopen = Object.hasOwn(flags, 'reopen');
    if (!id || reopen === Object.hasOwn(flags, 'check')) return refuse(LESSON_USAGE);
    let lessons: unknown[];
    try { lessons = changePromotion(input.lessons, id, reopen ? { reopen: true } : { landed: { check: flags.check } }, cfg, now).lessons; } catch (e) { return thrown(e); }
    const said = reopen ? `Lesson ${id} waits for a check again.` : `Lesson ${id}'s check landed: ${String(promotionOf(find(lessons, id), cfg)?.check)}. Jobs planned from now on are no longer held to it; jobs planned while it waited still answer it.`;
    return apply(lessons, [said], { kind: 'file', lessons });
  }
  if (action === 'file') {
    const due = lessonsToFile(input.lessons, cfg).length;
    if (!due) return apply(null, ['Every lesson waiting for a check has a ticket.']);
    const off = apply(null, [`GitHub is off or there is no origin: ${due} lesson(s) wait for a ticket. Their drafted tickets are in factory/LESSONS.md under "## Waiting for a check".`]);
    return input.trackerEnabled ? byOrigin(apply(null, [], { kind: 'file', lessons: input.lessons }), off) : off;
  }
  if (action === 'remove') {
    const gone = find(input.lessons, id);
    if (!gone) return refuse(`No lesson ${String(id)}`);
    const issue = promotionOf(gone, cfg)?.issue;
    return apply(input.lessons.filter((l) => dig(l, 'id') !== id), [issue ? `Removed lesson ${String(id)}. Its ticket ${ticketRef(issue)} stays open; close it if the check is no longer wanted.` : `Removed lesson ${String(id)}.`]);
  }
  return refuse(LESSON_USAGE);
}

// ---------------------------------------------------------------- lesson tickets

/** The lessons fileLessonTickets files a ticket for, in memory order, and the labels each new ticket gets. */
export interface TicketFiling {
  readonly kind: 'file';
  readonly due: readonly StoredLesson[];
  readonly labels: readonly string[];
}

/**
 * Decides whether fileLessonTickets files anything: each lesson waiting for a check without a ticket, with the
 * tracker on and an origin; new tickets get collect.label, and the factory's label too with collect.autoQueue.
 */
export function decideTicketFiling(lessons: readonly unknown[], input: { readonly trackerEnabled: boolean; readonly cfg: Config }): { readonly kind: 'none' } | ByOrigin<TicketFiling | { readonly kind: 'none' }> {
  const { cfg } = input;
  const due = lessonsToFile(lessons, cfg);
  if (!due.length || !input.trackerEnabled) return { kind: 'none' };
  return byOrigin({ kind: 'file', due, labels: [cfg.collect.label, ...(cfg.collect.autoQueue === true ? [cfg.label] : [])] }, { kind: 'none' });
}

/**
 * A waiting lesson's ticket as it leaves the machine: `blank` (which hides local roots) on the text and draft before
 * the title is cut, then on the title and the body whole. Throws when the lesson is not waiting for a check.
 */
export function waitingTicket(lesson: unknown, cfg: Config, blank: (s: unknown) => string): PromotionTicket {
  const t = promotionTicket(lesson, cfg, blank);
  // Only a lesson waiting for a check is filed or edited, and such a lesson has a ticket.
  if (!t) throw new Error('the lesson is not waiting for a check');
  return { ...t, title: blank(t.title), body: blank(t.body) };
}

/** A tracker call's answer: its value, or its error text. */
export type TrackerAnswer = { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly err: string };

/** Decides what the search by Factory-Source line gave: the issue found, none (create one), or a failure (thrown). */
export function decideTicketSearch(search: TrackerAnswer): Thrown | { readonly kind: 'found'; readonly issue: TicketId } | { readonly kind: 'create' } {
  if (!search.ok) return { kind: 'throw', message: search.err || 'the search failed' };
  const found = search.value;
  if (!found) return { kind: 'create' };
  const issue = dig(found, 'id');
  if (!isTicketId(issue)) return { kind: 'throw', message: 'the search returned an issue without a ticket id' };
  return { kind: 'found', issue };
}

/** Decides what filing the ticket gave: its issue, or a failure (thrown). */
export function decideTicketCreated(made: TrackerAnswer): Thrown | { readonly kind: 'created'; readonly issue: TicketId } {
  if (!made.ok) return { kind: 'throw', message: made.err || 'issue create failed' };
  const issue = dig(made.value, 'id');
  if (!isTicketId(issue)) return { kind: 'throw', message: `issue create printed no issue number (${String(dig(made.value, 'url')).split('/').pop()})` };
  return { kind: 'created', issue };
}

/** Decides what a lesson's ticket does to the memory: `current` with the issue recorded (to save at once), and the line saying so; or what changePromotion refused (thrown). */
export function decideTicketFiled(current: readonly unknown[], lessonId: unknown, ticket: { readonly issue: TicketId; readonly found: boolean }, input: { readonly cfg: Config; readonly now: string }): Thrown | { readonly kind: 'filed'; readonly lessons: readonly unknown[]; readonly message: string } {
  const { issue, found } = ticket;
  let lessons: unknown[];
  try { lessons = changePromotion(current, lessonId, { filed: { issue } }, input.cfg, input.now).lessons; } catch (e) { return thrown(e); }
  return { kind: 'filed', lessons, message: found ? `Lesson ${String(lessonId)}'s ticket is ${ticketRef(issue)} (found by its Factory-Source line).` : `Filed ticket ${ticketRef(issue)} for lesson ${String(lessonId)}.` };
}

/** The line a lesson's ticket that could not be filed says; `why` is the failure's first line. */
export const ticketFilingFailure = (lessonId: unknown, why: string): string => `Could not file a ticket for lesson ${String(lessonId)}: ${why}. It is tried again on the next lesson command or learned.`;

/** Decides whether updateLessonTicket edits the lesson's ticket: only one that has an issue, with the tracker on and an origin. */
export function decideTicketUpdate(lesson: unknown, input: { readonly trackerEnabled: boolean; readonly cfg: Config }): { readonly kind: 'none' } | ByOrigin<{ readonly kind: 'edit'; readonly issue: TicketId } | { readonly kind: 'none' }> {
  const issue = promotionOf(lesson, input.cfg)?.issue;
  if (!issue || !input.trackerEnabled) return { kind: 'none' };
  return byOrigin({ kind: 'edit', issue }, { kind: 'none' });
}

/** The line a ticket edit that failed says; `why` is the failure's first line. */
export const ticketUpdateFailure = (issue: TicketId, lesson: unknown, why: string): string => `Could not update ticket ${ticketRef(issue)} for lesson ${String(dig(lesson, 'id'))}: ${why}.`;

// ---------------------------------------------------------------- lesson sets (#280)

/** The file in a job folder that holds its lesson set. */
export const LESSON_SET_FILE = 'lessons.json';

/**
 * Decides what a job's lesson set file gives: its lessons, or why it cannot be read and how to repair it (`self`
 * runs the job program). `text` is the file's text, null when it is missing or not a regular file.
 */
export function decideLessonSetRead(job: { readonly id: string; readonly lessonSet?: unknown }, text: string | null, self: string): { ok: true; lessons: unknown } | { ok: false; problem: string } {
  const read = readLessonSet(text, job.lessonSet);
  if (read.ok) return read;
  return { ok: false, problem: `Job ${job.id}'s lesson set, factory/jobs/${job.id}/${LESSON_SET_FILE}, cannot be read: ${read.reason}. Repair it: unless the job already waits on a person, run ${self} block ${job.id}; then run ${self} feedback ${job.id} "<why>" --to intake, which clears the set, and the next intake accept makes a new one.` };
}

/** Decides the lesson set a job is planned with, from the memory read (or why it could not be: a parse error's message, else the error's code) and `facts` (type and surfaces). */
export function decideFreezeLessons(read: { readonly ok: true; readonly memory: unknown } | { readonly ok: false; readonly why: string }, facts: unknown, cfg: Config): Refusal | { readonly kind: 'set'; readonly set: LessonSetFile } {
  if (!read.ok) return refuse(`factory/memory/lessons.json cannot be read, so the job's lesson set cannot be made: ${read.why}`);
  if (!Array.isArray(read.memory)) return refuse('factory/memory/lessons.json is not a list of lessons, so the job\'s lesson set cannot be made.');
  return { kind: 'set', set: lessonSet(read.memory, facts, cfg) };
}

/** Decides what writing a job's lesson set gave: the record job.lessonSet takes (`at` is when it was written), or the line saying why it could not (`code`: the error's code). */
export function decideLessonSetWritten(id: string, set: LessonSetFile, written: { readonly ok: true; readonly at: string } | { readonly ok: false; readonly code: string }): { readonly kind: 'record'; readonly lessonSet: { readonly at: string; readonly count: number; readonly sha256: string } } | { readonly kind: 'failed'; readonly message: string } {
  if (!written.ok) return { kind: 'failed', message: `Could not write ${LESSON_SET_FILE} in factory/jobs/${id}: ${written.code}.` };
  return { kind: 'record', lessonSet: { at: written.at, count: set.count, sha256: set.sha256 } };
}
