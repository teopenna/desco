// Part of factory/lib/core.mts, split by area: the memory area, whose index.mts lists its public names. Callers import from core.mts, not from here.
import { DEFAULT_CONFIG, LESSON_AGENTS, SURFACES, TYPES } from '../config/index.mts';
import { isObject, isOneOf, isPlain } from '../values.mts';
import { isArchived } from './archive.mts';
import type { StoredLesson } from './lesson-match.mts';
import type { Promotion } from './promotion.mts';

/** A lesson as addLesson writes it to lessons.json. Lessons written before seenAt existed have none. */
export interface Lesson {
  id: string;
  text: string;
  agents: string[];
  types: string[];
  surfaces: string[];
  jobs: string[];
  seen: number;
  createdAt: string;
  updatedAt: string;
  seenAt?: string;
  restoredAt?: string;
  archivedAt?: string;
  promotion?: Promotion;
}

/** What addLesson is given: the lesson's text and tags, and the job it was seen in. */
export interface LessonInput {
  text?: unknown;
  agents?: string[];
  types?: string[];
  surfaces?: string[];
  job?: string;
}

export const norm = (s: unknown): string => String(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** A lesson's text, cleaned, once it and the tags pass the rules every lesson meets. Throws on the first one broken. */
function lessonText({ text, agents, types, surfaces }: { text?: unknown; agents?: unknown; types?: unknown; surfaces?: unknown }): string {
  const clean = String(text || '').trim().replace(/\s+/g, ' ');
  if (clean.length < 15) throw new Error('A lesson needs a full sentence saying what to do differently.');
  if (clean.length > 400) throw new Error('A lesson must be under 400 characters. Agents read every one that applies.');
  if (!Array.isArray(agents) || !Array.isArray(types) || !Array.isArray(surfaces)) throw new Error('agents, types and surfaces must be lists.');
  const bad: unknown[] = [...agents.filter((a) => !isOneOf(LESSON_AGENTS, a)), ...types.filter((t) => !isOneOf(TYPES, t)), ...surfaces.filter((s) => !isOneOf(SURFACES, s))];
  if (bad.length) throw new Error(`Unknown tag(s): ${bad.join(', ')}`);
  return clean;
}

/**
 * Adds a lesson, or strengthens the existing one if this is the same lesson again (markSeen, which brings an archived one
 * back). A new lesson's seenAt is its createdAt. unarchived: whether the existing lesson read as archived (isArchived) before.
 */
export function addLesson(lessons: readonly unknown[], { text, agents = ['all'], types = [], surfaces = [], job }: LessonInput, now: string = new Date().toISOString(), cfg: unknown = DEFAULT_CONFIG): { lessons: unknown[]; lesson: StoredLesson | Lesson; duplicate: boolean; unarchived: boolean } {
  const clean = lessonText({ text, agents, types, surfaces });
  const existing = lessons.find((l): l is StoredLesson => isPlain(l) && norm(l.text) === norm(clean));
  if (existing) {
    const sighted = markSeen(lessons, existing.id, job, now, cfg);
    return { lessons: sighted.lessons, lesson: existing, duplicate: true, unarchived: sighted.unarchived };
  }
  const id = `L${lessons.reduce((m: number, l) => Math.max(m, Number(String(isPlain(l) ? l.id : undefined).slice(1)) || 0), 0) + 1}`;
  const lesson: Lesson = { id, text: clean, agents, types, surfaces, jobs: job ? [job] : [], seen: 1, createdAt: now, updatedAt: now, seenAt: now };
  return { lessons: [...lessons, lesson], lesson, duplicate: false, unarchived: false };
}

/**
 * The same mistake happened again even though this lesson existed: seen + 1, the job added once, updatedAt and seenAt
 * set to now, archivedAt removed. unarchived: whether isArchived read it as archived before.
 */
export function markSeen(lessons: readonly unknown[], id: unknown, job: unknown, now: string = new Date().toISOString(), cfg: unknown = DEFAULT_CONFIG): { lessons: unknown[]; unarchived: boolean } {
  const old = lessons.find((l) => isPlain(l) && l.id === id);
  if (!old) throw new Error(`No lesson ${id}`);
  const sighted = ({ archivedAt, ...l }: StoredLesson): StoredLesson => {
    const jobs: readonly unknown[] = Array.isArray(l.jobs) ? l.jobs : [];
    return { ...l, seen: Number(l.seen) + 1, jobs: job && !jobs.includes(job) ? [...jobs, job] : l.jobs, updatedAt: now, seenAt: now };
  };
  return { lessons: lessons.map((l) => (isPlain(l) && l.id === id ? sighted(l) : l)), unarchived: isArchived(old, cfg) };
}

const LESSON_TAGS = ['agents', 'types', 'surfaces'];

/**
 * Rewords or retags a lesson. Only `text`, `agents`, `types` and `surfaces` are read from `changes`; a missing key or
 * `undefined` keeps the old value. The seen count, jobs, seenAt, archivedAt and place in the list never change, so an edit
 * is not a sighting and does not unarchive.
 */
export function editLesson(lessons: readonly unknown[], id: unknown, changes: unknown, now: string = new Date().toISOString()): { lessons: unknown[]; lesson: StoredLesson } {
  const old = lessons.find((l): l is StoredLesson => isPlain(l) && l.id === id);
  if (!old) throw new Error(`No lesson ${id}`);
  const given: StoredLesson = {};
  for (const key of ['text', ...LESSON_TAGS]) if (isObject(changes) && Object.hasOwn(changes, key) && changes[key] !== undefined) given[key] = changes[key];
  if (!Object.keys(given).length) throw new Error('Nothing to change: give text, agents, types or surfaces.');
  const isList = (v: unknown): boolean => Array.isArray(v) && v.every((x) => typeof x === 'string');
  if (LESSON_TAGS.some((key) => Object.hasOwn(given, key) && !isList(given[key]))) throw new Error('agents, types and surfaces must be lists.');
  const merged: StoredLesson = { ...old, ...given };
  const text = lessonText(merged);
  const agents = merged.agents;
  if (!Array.isArray(agents) || !agents.length) throw new Error('A lesson needs at least one agent; use all for everyone.');
  const other = lessons.find((l): l is StoredLesson => isPlain(l) && l.id !== id && norm(l.text) === norm(text));
  if (other) throw new Error(`That text is already lesson ${other.id}.`);
  const lesson = { ...merged, text, updatedAt: now };
  return { lessons: lessons.map((l) => (isPlain(l) && l.id === id ? lesson : l)), lesson };
}
