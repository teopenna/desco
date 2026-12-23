// Part of factory/lib/core.mts, split by area: the memory area, whose index.mts lists its public names. Callers import from core.mts, not from here.
import { sha256 } from '../base.mts';
import { DEFAULT_CONFIG } from '../config/index.mts';
import { isCount, isPlain } from '../values.mts';
import { appliesTo, jobFacts } from './lesson-match.mts';
import { promotionOf } from './promotion.mts';
import { isArchived } from './archive.mts';
import type { IdLesson, StoredLesson } from './lesson-match.mts';

// ------------------------------------------------ lesson sets: the lessons a job reads, fixed when it is planned

/** Why readLessonSet refuses a set, by problem, in the order it checks them. */
export const LESSON_SET_REASONS = Object.freeze({
  record: 'job.json\'s lessonSet is not the record job.mjs writes',
  missing: 'the file is missing or cannot be read',
  digest: 'its bytes do not match the sha256 job.json recorded',
  format: 'it is not a lesson set as job.mjs writes one',
});

/** A reason readLessonSet refuses a set. */
export type LessonSetProblem = keyof typeof LESSON_SET_REASONS;

/** A job's lesson set as lessonSet makes it: lessons.json's exact text, its digest and how many lessons it holds. */
export interface LessonSetFile {
  text: string;
  sha256: string;
  count: number;
}

/** What readLessonSet makes of a job's lesson set: its lessons, or why it cannot be read. */
export type LessonSetRead = { ok: true; lessons: unknown[] } | { ok: false; problem: LessonSetProblem; reason: string };

/** Is `l` a plain object with a string id? */
const isIdLesson = (l: unknown): l is IdLesson => isPlain(l) && typeof l.id === 'string';

/** The plain objects with a string id in `list`, the first of each id only; anything but a list holds none. */
function distinctRecords(list: unknown): IdLesson[] {
  const seen = new Set<string>();
  const kept: IdLesson[] = [];
  const all: readonly unknown[] = Array.isArray(list) ? list : [];
  for (const l of all) {
    if (!isIdLesson(l) || seen.has(l.id)) continue;
    seen.add(l.id);
    kept.push(l);
  }
  return kept;
}

/** A memory lesson as a set holds it: jobs, seenAt, restoredAt and archivedAt dropped, promotion resolved by promotionOf and absent when that is null. */
function setRecord(lesson: StoredLesson, cfg: unknown): StoredLesson {
  const { jobs, promotion, seenAt, restoredAt, archivedAt, ...record } = lesson;
  const p = promotionOf(lesson, cfg);
  return p ? { ...record, promotion: p } : record;
}

/** The text lessons.json holds for these records, its digest and how many there are. */
function setFile(records: readonly StoredLesson[]): LessonSetFile {
  const text = `${JSON.stringify({ version: 1, lessons: records }, null, 2)}\n`;
  return { text, sha256: sha256(text), count: records.length };
}

/**
 * The job's lesson set: every lesson in the memory that applies to the job's type and surfaces (`facts`) and is not
 * archived (isArchived), in memory order, made into a record (setRecord). Returns `{ text, sha256, count }`: lessons.json's exact text and its digest.
 * Never throws.
 */
export function lessonSet(lessons: unknown, facts: unknown, cfg: unknown = DEFAULT_CONFIG): LessonSetFile {
  const want = jobFacts(facts);
  return setFile(distinctRecords(lessons).filter((l) => appliesTo(l, want) && !isArchived(l, cfg)).map((l) => setRecord(l, cfg)));
}

/**
 * The set after the job's surfaces grew: each record readLessonSet returned, unchanged and in place, then each lesson in
 * the memory that applies to `facts`, is not archived and is not in the set yet, made as lessonSet makes it, in memory order. `added` is
 * their ids. Never throws.
 */
export function extendLessonSet(records: unknown, lessons: unknown, facts: unknown, cfg: unknown = DEFAULT_CONFIG): LessonSetFile & { added: string[] } {
  const kept = distinctRecords(records);
  const have = new Set(kept.map((r) => r.id));
  const want = jobFacts(facts);
  const added = distinctRecords(lessons).filter((l) => !have.has(l.id) && appliesTo(l, want) && !isArchived(l, cfg)).map((l) => ({ id: l.id, record: setRecord(l, cfg) }));
  return { ...setFile([...kept, ...added.map((a) => a.record)]), added: added.map((a) => a.id) };
}

/**
 * The lessons of a job's set: `{ ok: true, lessons }` when `recorded` is the lessonSet record job.json holds and `text`
 * (lessons.json, or null when it cannot be read) hashes to its sha256 and holds `count` distinct records; otherwise
 * `{ ok: false, problem, reason }` with the first of LESSON_SET_REASONS that applies. Never throws.
 */
export function readLessonSet(text: unknown, recorded: unknown): LessonSetRead {
  const refuse = (problem: LessonSetProblem): LessonSetRead => ({ ok: false, problem, reason: LESSON_SET_REASONS[problem] });
  if (!isPlain(recorded)) return refuse('record');
  const digest = recorded.sha256;
  if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest) || !isCount(recorded.count)) return refuse('record');
  if (typeof text !== 'string') return refuse('missing');
  if (sha256(text) !== digest) return refuse('digest');
  let set: unknown;
  try { set = JSON.parse(text); } catch { return refuse('format'); }
  const lessons: unknown[] | null = isPlain(set) && set.version === 1 && Array.isArray(set.lessons) ? set.lessons : null;
  if (!lessons || lessons.length !== recorded.count || distinctRecords(lessons).length !== lessons.length) return refuse('format');
  return { ok: true, lessons };
}
