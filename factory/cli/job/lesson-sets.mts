// Part of the job program (factory/cli/job.mts): lesson sets: the lessons a job reads, fixed when it is planned (#280) (#582).
import {
  LESSON_SET_FILE,
  decideFreezeLessons,
  decideLessonSetRead,
  decideLessonSetWritten,
} from '../../lib/core.mts';
import {
  errorCode,
  loadLessons,
  writeJobFile,
} from '../../lib/env.mts';
import { jobFilePath, regularFileText } from '../../lib/job-files.mts';
import { SELF, cfg, fail } from './session.mts';
import type { LessonSetFile } from '../../lib/core/memory/index.mts';
import type { JobRecord } from './jobs.mts';

// ------------------------------------------------ lesson sets: the lessons a job reads, fixed when it is planned (#280)

export { LESSON_SET_FILE };
export const hasLessonSet = (job: JobRecord) => job.lessonSet !== undefined && job.lessonSet !== null;

/**
 * The factory's memory as read, for a command that cannot go on without it: one that is not JSON fails with the file's
 * name and how to repair it, where the JSON parser's own words named neither (#596). Any other read error throws.
 */
export function readMemory(): unknown {
  try { return loadLessons(); } catch (e) {
    if (e instanceof SyntaxError) fail('factory/memory/lessons.json cannot be read: not valid JSON. Nothing was changed. Fix the file by hand, or restore it with git checkout factory/memory/lessons.json.');
    throw e;
  }
}

/**
 * The lessons a job reads: `{ ok: true, lessons }` from its lesson set, or from the live memory for a job without one
 * (a memory that is not JSON fails, as readMemory says it); `{ ok: false, problem }` when the set cannot be read. Never the live
 * memory in place of a set: a spec check would pass against a list its brief never showed.
 */
export function lessonsForJob(job: JobRecord): { ok: true; lessons: unknown } | { ok: false; problem: string } {
  if (!hasLessonSet(job)) return { ok: true, lessons: readMemory() };
  // A link or a directory reads as missing: job.mjs writes a plain file, and following a link could hang on a pipe.
  return decideLessonSetRead(job, regularFileText(jobFilePath(job.id, LESSON_SET_FILE)), SELF);
}

/**
 * The lessons a brief lists: `lessons` when it is a list. The live memory may be anything its file holds; a brief from
 * one that is not a list throws, as reading it as a list did before this script was typed.
 */
export function briefLessons(lessons: unknown): readonly unknown[] {
  if (!Array.isArray(lessons)) throw new TypeError('factory/memory/lessons.json is not a list of lessons.');
  return lessons;
}

/** The job's lesson set made from the memory now, for `facts` (type and surfaces). Fails when the memory cannot be read. */
export function freezeLessons(facts: unknown): LessonSetFile {
  let read: { ok: true; memory: unknown } | { ok: false; why: string };
  // A parse error names no path; any other read error's message does, so only its code is printed.
  try { read = { ok: true, memory: loadLessons() }; } catch (e) { read = { ok: false, why: e instanceof SyntaxError ? e.message : errorCode(e) }; }
  const d = decideFreezeLessons(read, facts, cfg);
  if (d.kind === 'refuse') fail(d.message);
  return d.set;
}

/** Writes lessons.json and records its digest in job.lessonSet (job.json is the caller's to save). Returns null, or why it could not. */
export function writeLessonSet(job: JobRecord, set: LessonSetFile): string | null {
  let written: { ok: true; at: string } | { ok: false; code: string };
  try { writeJobFile(job, LESSON_SET_FILE, set.text); written = { ok: true, at: new Date().toISOString() }; } catch (e) { written = { ok: false, code: errorCode(e) }; }
  const d = decideLessonSetWritten(job.id, set, written);
  if (d.kind === 'failed') return d.message;
  job.lessonSet = d.lessonSet;
  return null;
}
