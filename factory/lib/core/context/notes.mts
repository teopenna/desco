// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
import { LINE_BREAKERS } from '../base.mts';
import { scanSecrets } from '../secrets.mts';
import { isPlain, readTime } from '../values.mts';

// ---------------------------------------------------------------- research notes (#320)

// factory/memory/notes.json: facts found outside the repository, each with its source and when it was last verified.
// job.mjs note is the only writer; everything it decides is here.
export const NOTES_VERSION = 1;
export const NOTES_LOCK_MAX_MS = 60_000;
const NOTE_DAYS = 90;
const DAY_MS = 86_400_000;
const LARGEST_TIME = 8.64e15;
export const NOTE_ID = /^N[1-9][0-9]*$/;
const NOTE_TOPIC = /^[a-z0-9]+(?:[-._/][a-z0-9]+)*$/;
export const NOTE_CONTROL = new RegExp(LINE_BREAKERS.source);
const NOTE_SCHEME = /^([A-Za-z][A-Za-z0-9+.-]*):\/\//;
// An absolute local path in a source (a drive, a UNC or root slash, or ~), where a path or word may start, as personalData's
// home-path rule reads it: it names the machine's layout, so a source must be a URL, a command or a repository path.
const NOTE_ABSOLUTE_PATH = /(?<![^\s"'(<=])(?:[a-z]:[\x5c/]|~[\x5c/]|[\x5c/]\S)/i;
/** The text fields of a note the writer checks. */
type NoteTextField = 'topic' | 'fact' | 'source' | 'job';
/** The fields of a note the writer takes from its input. */
type NoteField = NoteTextField | 'freshDays';
// Length bounds in code points, after cleaning. topic, fact and source are required; job is optional.
const NOTE_BOUNDS: Readonly<Record<NoteTextField, readonly [number, number]>> = { topic: [3, 80], fact: [20, 1000], source: [3, 500], job: [1, 200] };
const NOTE_FACT_SHOWN = 100;

/** A rule of the personal-data check. */
export type PersonalDataRule = 'email-address' | 'home-path' | 'url-credentials';

const PERSONAL_DATA: ReadonlyArray<readonly [PersonalDataRule, RegExp]> = [
  ['email-address', /(?<=[A-Za-z0-9._%+-])@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}(?![A-Za-z0-9-])/],
  ['home-path', /(?<![^\s"'(<=])(?:[a-z]:[\x5c/]users|\/users|\/home)[\x5c/][^\s\x5c/"'<>)]+/i],
  ['url-credentials', /:\/\/[^\s/@]*@/],
];

/**
 * A research note as notes.json stores it and the store's record check accepts it. Fields the factory does not know
 * are kept as they are.
 */
export interface ResearchNote {
  id: string;
  topic: string;
  fact: string;
  source: string;
  recordedAt: string;
  verifiedAt: string;
  freshDays?: number | null;
  job?: string | null;
  [field: string]: unknown;
}

/** What readNotes gives: the notes, or the first problem found. */
export type NotesRead = { ok: true; notes: ResearchNote[] } | { ok: false; problem: string };

/** A note change: the store after it, and the note added, changed or removed. */
export interface NoteChange {
  notes: ResearchNote[];
  note: ResearchNote;
}

/** Is a note fresh, when it goes stale (null when that cannot be read), and the days it stays fresh for. */
export interface NoteFreshness {
  fresh: boolean;
  staleAt: string | null;
  days: number;
}

/** The cleaned fields checkedNoteFields gives: the ones it was asked for. */
interface NoteFields {
  topic?: string;
  fact?: string;
  source?: string;
  freshDays?: number | null;
  job?: string | null;
}

const noteDaysInRange = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 1 && v <= 3650;
export const codePoints = (s: string): number => [...s].length;
const freshDaysLine = (days: number): string => `Notes stay fresh for ${days} days after they were last verified (notes.freshDays); a note's own freshDays overrides it.`;

/**
 * How many days a note without its own freshDays stays fresh, and the line `note list` opens with: `{ days, line }`.
 * cfg.notes.freshDays when it is a whole number from 1 to 3650, else 90. Never throws.
 */
export function notesFreshDays(cfg: unknown): { days: number; line: string } {
  try {
    const notes = isPlain(cfg) ? cfg.notes : undefined;
    const days = isPlain(notes) ? notes.freshDays : undefined;
    if (days === undefined) return { days: NOTE_DAYS, line: freshDaysLine(NOTE_DAYS) };
    if (noteDaysInRange(days)) return { days, line: freshDaysLine(days) };
    return { days: NOTE_DAYS, line: `notes.freshDays is not a whole number from 1 to 3650, so notes stay fresh for ${NOTE_DAYS} days after they were last verified; a note's own freshDays overrides it.` };
  } catch {
    return { days: NOTE_DAYS, line: freshDaysLine(NOTE_DAYS) };
  }
}

/** `now` in milliseconds when it is a finite number, a date string or a Date, else null. */
function noteInstant(now: unknown): number | null {
  let t = NaN;
  if (typeof now === 'number') t = now;
  else if (typeof now === 'string') t = Date.parse(now);
  else if (now instanceof Date) t = Date.prototype.getTime.call(now);
  return Number.isFinite(t) ? t : null;
}

/**
 * Is the note fresh at `now`: `{ fresh, staleAt, days }`. Fresh exactly when now < verifiedAt + days, where days is the
 * note's own freshDays (1 to 3650) or notesFreshDays(cfg).days. A verifiedAt or now that cannot be read, or a staleAt
 * past the largest date, is stale with staleAt null. Never throws.
 */
export function noteFreshness(note: unknown, now: unknown, cfg: unknown): NoteFreshness {
  try {
    const own = isPlain(note) ? note.freshDays : undefined;
    const days = noteDaysInRange(own) ? own : notesFreshDays(cfg).days;
    const verified = isPlain(note) ? readTime(note.verifiedAt) : null;
    const at = noteInstant(now);
    const end = verified === null ? NaN : verified + days * DAY_MS;
    if (at === null || !(Math.abs(end) <= LARGEST_TIME)) return { fresh: false, staleAt: null, days };
    return { fresh: at < end, staleAt: new Date(end).toISOString(), days };
  } catch {
    return { fresh: false, staleAt: null, days: NOTE_DAYS };
  }
}

/** The rule names of PERSONAL_DATA the text matches, in that order; [] for anything but a string. Never throws. */
export function personalData(text: unknown): PersonalDataRule[] {
  try {
    return typeof text === 'string' ? PERSONAL_DATA.filter(([, re]) => re.test(text)).map(([rule]) => rule) : [];
  } catch {
    return [];
  }
}

/** The problem with one stored record, or null. The reader checks types only, not the writer's lengths or scans. */
function storedNoteProblem(note: unknown, i: number): string | null {
  if (!isPlain(note)) return `note ${i}: not an object`;
  const { id } = note;
  if (typeof id !== 'string' || !NOTE_ID.test(id) || !Number.isSafeInteger(Number(id.slice(1)))) return `note ${i}: id is not N followed by a number`;
  const field = (problem: string): string => `note ${i} (${id}): ${problem}`;
  for (const key of ['topic', 'fact', 'source']) if (typeof note[key] !== 'string') return field(`${key} is not text`);
  for (const key of ['recordedAt', 'verifiedAt']) if (readTime(note[key]) === null) return field(`${key} is not a date`);
  if (note.freshDays !== undefined && note.freshDays !== null && !Number.isSafeInteger(note.freshDays)) return field('freshDays is neither null nor a whole number');
  if (note.job !== undefined && note.job !== null && typeof note.job !== 'string') return field('job is neither null nor text');
  return null;
}

/** Does a stored record pass the store's record check? */
export const isStoredNote = (note: unknown): note is ResearchNote => storedNoteProblem(note, 0) === null;

/**
 * Reads notes.json's text: `{ ok: true, notes }`, or `{ ok: false, problem }` for the first problem found. null (no
 * file) is an empty store. A problem never quotes the file. Never throws.
 */
export function readNotes(text: unknown): NotesRead {
  const refuse = (problem: string): NotesRead => ({ ok: false, problem });
  try {
    if (text === null) return { ok: true, notes: [] };
    if (typeof text !== 'string') return refuse('the store is not text');
    let store: unknown;
    try { store = JSON.parse(text); } catch { return refuse('not valid JSON'); }
    if (!isPlain(store)) return refuse('the top level is not an object');
    const { version, notes } = store;
    if (version !== NOTES_VERSION) {
      return refuse(Number.isSafeInteger(version) && typeof version === 'number' && version > NOTES_VERSION ? `version ${version} was written by a newer factory; this one reads version ${NOTES_VERSION}` : `version is not ${NOTES_VERSION}`);
    }
    if (!Array.isArray(notes)) return refuse('notes is not a list');
    const records: unknown[] = notes;
    const checked: ResearchNote[] = [];
    const positions = new Map<string, number>();
    for (const [index, note] of records.entries()) {
      if (!isStoredNote(note)) return refuse(storedNoteProblem(note, index + 1) ?? `note ${index + 1}: not an object`);
      const earlier = positions.get(note.id);
      if (earlier !== undefined) return refuse(`note ${index + 1} (${note.id}): the id is already note ${earlier}`);
      positions.set(note.id, index + 1);
      checked.push(note);
    }
    return { ok: true, notes: checked };
  } catch {
    return refuse('the store cannot be read');
  }
}

/** notes.json's text for these notes: 2-space JSON and a trailing newline. */
export function notesText(notes: unknown): string {
  return `${JSON.stringify({ version: NOTES_VERSION, notes }, null, 2)}\n`;
}

/** The problems of one text field's cleaned value, in the order the spec gives: length, shape, secrets, personal data. */
function noteTextProblems(field: NoteTextField, value: string): string[] {
  const [min, cap] = NOTE_BOUNDS[field];
  const length = codePoints(value);
  if (length < min) return [`${field} is ${length} characters; it needs at least ${min}`];
  if (length > cap) return [`${field} is ${length} characters; the cap is ${cap}`];
  const problems: string[] = [];
  if (field === 'topic' && !NOTE_TOPIC.test(value)) problems.push('topic must be lower-case letters and digits in words joined by - . _ or /');
  if (field !== 'topic' && NOTE_CONTROL.test(value)) problems.push(`${field} holds a control character`);
  const scheme = field === 'source' ? NOTE_SCHEME.exec(value)?.[1]?.toLowerCase() : undefined;
  if (scheme && scheme !== 'http' && scheme !== 'https') problems.push(`source is a ${scheme} URL; only http and https are allowed`);
  else if (scheme && !URL.canParse(value)) problems.push('source is not a valid URL');
  else if (field === 'source' && !scheme && NOTE_ABSOLUTE_PATH.test(value)) problems.push('source is an absolute path; give a path inside the repository');
  const secrets = [...new Set(scanSecrets(value).map((h) => h.rule))];
  return [...problems, ...[...secrets, ...personalData(value)].map((rule) => `${field}: ${rule}`)];
}

/**
 * Cleans and checks the given fields of a note (any of topic, fact, source, freshDays, job, in that order): the cleaned
 * values, or an Error naming every problem by field and rule, never by the text that broke it.
 */
function checkedNoteFields(input: Readonly<Record<string, unknown>>, fields: readonly NoteField[]): NoteFields {
  const values: NoteFields = {};
  const problems: string[] = [];
  for (const field of fields) {
    const raw = input[field];
    if (field === 'freshDays') {
      if (raw === undefined || raw === null) values.freshDays = null;
      else if (noteDaysInRange(raw)) values.freshDays = raw;
      else problems.push('freshDays must be a whole number from 1 to 3650');
      continue;
    }
    if (field === 'job' && (raw === undefined || raw === null)) { values.job = null; continue; }
    if (typeof raw !== 'string') { problems.push(field === 'job' ? 'job must be a job id' : `${field} is missing`); continue; }
    const value = field === 'fact' ? raw.replace(/\s+/g, ' ').trim() : field === 'topic' ? raw : raw.trim();
    if (field === 'job' && !value) { values.job = null; continue; }
    values[field] = value;
    problems.push(...noteTextProblems(field, value));
  }
  if (problems.length) throw new Error(`The note was not saved: ${problems.join('; ')}.`);
  return values;
}

function requireNoteList(notes: unknown): void {
  if (!Array.isArray(notes)) throw new Error('The store is not a list of notes.');
}

function requireNoteTime(now: unknown): asserts now is string {
  if (typeof now !== 'string' || !Number.isFinite(Date.parse(now))) throw new Error('The note was not saved: the time is not a date.');
}

/** At most one fresh note per topic: refuses when a note on `topic` other than `exceptId` is fresh at `now`. */
function refuseFreshTwin(notes: readonly ResearchNote[], topic: string, exceptId: string | null, now: string, cfg: unknown): void {
  for (const twin of findNotes(notes, topic, now, cfg)) {
    if (twin.id === exceptId) continue;
    // A fresh note always has its staleAt.
    const { fresh, staleAt } = noteFreshness(twin, now, cfg);
    if (fresh && staleAt !== null) throw new Error(`Note ${twin.id} on topic ${topic} is fresh until ${staleAt.slice(0, 10)}: change it with note update ${twin.id}, or confirm it with note verify ${twin.id}.`);
  }
}

/**
 * Adds a note recorded and verified at `now` (an ISO string): `{ notes, note }`, with the given records kept as the same
 * objects. Throws its refusal: a list that is not one, a time that is not a date, the field problems, a fresh note on
 * the same topic, or no safe id left.
 */
export function addNote(notes: readonly ResearchNote[], input: unknown, now: unknown, cfg: unknown): NoteChange {
  requireNoteList(notes);
  requireNoteTime(now);
  const { topic, fact, source, freshDays = null, job = null } = checkedNoteFields(isPlain(input) ? input : {}, ['topic', 'fact', 'source', 'freshDays', 'job']);
  // checkedNoteFields sets every field it is asked for, or throws.
  if (topic === undefined || fact === undefined || source === undefined) throw new Error('The note was not saved: a field is missing.');
  refuseFreshTwin(notes, topic, null, now, cfg);
  const highest = notes.reduce((max, n) => (isPlain(n) && typeof n.id === 'string' && NOTE_ID.test(n.id) ? Math.max(max, Number(n.id.slice(1))) : max), 0);
  if (!Number.isSafeInteger(highest + 1)) throw new Error(`The note was not saved: no id is left after N${highest}.`);
  const note = { id: `N${highest + 1}`, topic, fact, source, recordedAt: now, verifiedAt: now, freshDays, job };
  return { notes: [...notes, note], note };
}

/**
 * Changes a note's fact, source or freshDays (each read when `changes` has it as an own key that is not undefined) and
 * marks it verified at `now`, in its old place: `{ notes, note }`. id, topic, recordedAt, job and unknown fields are kept.
 */
export function updateNote(notes: readonly ResearchNote[], id: unknown, changes: unknown, now: unknown, cfg: unknown): NoteChange {
  requireNoteList(notes);
  const index = notes.findIndex((n) => isPlain(n) && n.id === id);
  const old = notes[index];
  if (index < 0 || old === undefined) throw new Error(`No research note ${id}.`);
  requireNoteTime(now);
  const given = isPlain(changes) ? changes : {};
  const keys: NoteField[] = ['fact', 'source', 'freshDays'];
  const changed = checkedNoteFields(given, keys.filter((k) => Object.hasOwn(given, k) && given[k] !== undefined));
  refuseFreshTwin(notes, old.topic, old.id, now, cfg);
  const note = { ...old, ...changed, verifiedAt: now };
  return { notes: notes.map((n, i) => (i === index ? note : n)), note };
}

/** The store without note `id`: `{ notes, note }`. */
export function removeNote(notes: readonly ResearchNote[], id: unknown): NoteChange {
  requireNoteList(notes);
  const note = notes.find((n) => isPlain(n) && n.id === id);
  if (!note) throw new Error(`No research note ${id}.`);
  return { notes: notes.filter((n) => n !== note), note };
}

/**
 * The notes `ref` names, as a new array: an id (`N<n>`) gives that note; anything else is a topic, compared exactly,
 * and gives its notes fresh first, then the latest verifiedAt first (an unreadable one last), then in store order.
 */
export function findNotes(notes: readonly ResearchNote[], ref: unknown, now: unknown, cfg: unknown): ResearchNote[] {
  if (!Array.isArray(notes)) return [];
  const records = notes.filter((n): boolean => isPlain(n));
  if (typeof ref === 'string' && NOTE_ID.test(ref)) return records.filter((n) => n.id === ref);
  type Ranked = { note: ResearchNote; index: number; fresh: boolean; at: number | null };
  const latestFirst = (a: Ranked, b: Ranked): number => (a.at === null || b.at === null ? Number(a.at === null) - Number(b.at === null) : b.at - a.at);
  return records
    .map((note, index): Ranked => ({ note, index, fresh: noteFreshness(note, now, cfg).fresh, at: readTime(note.verifiedAt) }))
    .filter((r) => r.note.topic === ref)
    .sort((a, b) => Number(b.fresh) - Number(a.fresh) || latestFirst(a, b) || a.index - b.index)
    .map((r) => r.note);
}

function noteState(note: unknown, now: unknown, cfg: unknown): string {
  const { fresh, staleAt } = noteFreshness(note, now, cfg);
  if (staleAt === null) return 'stale (its verifiedAt cannot be read)';
  return `${fresh ? 'fresh until' : 'stale since'} ${staleAt.slice(0, 10)}`;
}

const printableLines = (lines: readonly string[]): string => lines.map((l) => l.replace(LINE_BREAKERS, ' ')).join('\n');

/** What `note list` prints: the freshness rule, then one line per note in store order, its fact cut at 100 code points. */
export function renderNoteList(notes: readonly ResearchNote[], now: unknown, cfg: unknown): string {
  if (!Array.isArray(notes) || !notes.length) return 'No research notes yet.';
  const shown = (fact: string): string => { const chars = [...fact]; return chars.length > NOTE_FACT_SHOWN ? `${chars.slice(0, NOTE_FACT_SHOWN - 3).join('')}...` : fact; };
  return printableLines([notesFreshDays(cfg).line, ...notes.map((n) => `${n.id}  ${noteState(n, now, cfg)}  ${n.topic}  ${shown(n.fact)}`)]);
}

/** What `note show` prints for one note: eight lines, nothing cut. */
export function renderNote(note: ResearchNote, now: unknown, cfg: unknown): string {
  const freshFor = noteDaysInRange(note.freshDays)
    ? `${note.freshDays} days after verified (this note's own freshDays)`
    : `${notesFreshDays(cfg).days} days after verified (notes.freshDays)`;
  return printableLines([
    `${note.id}  ${noteState(note, now, cfg)}`,
    `topic: ${note.topic}`,
    `fact: ${note.fact}`,
    `source: ${note.source}`,
    `recorded: ${note.recordedAt}`,
    `verified: ${note.verifiedAt}`,
    `fresh for: ${freshFor}`,
    `job: ${note.job ?? 'none'}`,
  ]);
}
