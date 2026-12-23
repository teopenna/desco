// Part of factory/lib/core.mts, split by area: the memory area, whose index.mts lists its public names. Callers import from core.mts, not from here.
import { DEFAULT_CONFIG } from '../config/index.mts';
import { countable, dig, isPlain, timeOf } from '../values.mts';
import { finishedAtOf } from '../history.mts';
import { appliesTo, jobFacts } from './lesson-match.mts';
import { promotionOf } from './promotion.mts';
import type { JobFacts, StoredLesson } from './lesson-match.mts';

// ------------------------------------------------ archive: a lesson no job sighted for a while leaves new briefs

/** Counted jobs after which a lesson nobody sighted is archived: memory.retireAfterJobs when it is a whole number of 1 or more, else 30. */
const retireAfter = (cfg: unknown): number => {
  try {
    const n = dig(cfg, 'memory', 'retireAfterJobs');
    return countable(n) ? n : 30;
  } catch {
    return 30;
  }
};

/** isArchived's test with no try of its own, so a throwing read reaches the caller (archiveLessons archives nothing then). */
const archivedMark = (lesson: unknown, cfg: unknown): boolean => isPlain(lesson) && !Number.isNaN(timeOf(lesson.archivedAt)) && promotionOf(lesson, cfg) === null;

/**
 * Is this lesson archived? True only for a plain object whose `archivedAt` parses and that has no promotion: a lesson
 * waiting for a check or whose check landed never reads as archived, so a stale marker on it is ignored. Never throws.
 */
export function isArchived(lesson: unknown, cfg: unknown = DEFAULT_CONFIG): boolean {
  try {
    return archivedMark(lesson, cfg);
  } catch {
    return false;
  }
}

/**
 * When a lesson's clock started, in ms: the later of its last sighting (the first of seenAt, updatedAt, createdAt that
 * parses; updatedAt is never earlier than the true last sighting, so it is a safe fallback for old lessons) and its
 * hand restore (restoredAt). Null when neither parses. No try: a throwing read reaches archiveLessons.
 */
function clockStart(lesson: StoredLesson): number | null {
  const sighting = ['seenAt', 'updatedAt', 'createdAt'].map((key) => timeOf(lesson[key])).find((t) => !Number.isNaN(t));
  const times = [sighting, timeOf(lesson.restoredAt)].filter((t): t is number => t !== undefined && !Number.isNaN(t));
  return times.length ? Math.max(...times) : null;
}

/** A job that can have sighted a lesson: when it finished, in ms, and its type and surfaces. */
interface CountedJob {
  finish: number;
  facts: JobFacts;
}

/**
 * The jobs that can have sighted a lesson, as `{ finish, facts }`: the first entry of each non-empty string id, finished
 * (finishedAtOf), not waiting to be learned, and merged or learned. A rejected or split job nobody learned from could
 * not have sighted a lesson. No try: a throwing read reaches archiveLessons.
 */
function countedJobs(jobs: readonly unknown[]): CountedJob[] {
  const ids = new Set<string>();
  const counted: CountedJob[] = [];
  for (const job of jobs) {
    if (!isPlain(job) || typeof job.id !== 'string' || !job.id || ids.has(job.id)) continue;
    ids.add(job.id);
    const finished = finishedAtOf(job.history);
    if (finished === null || job.learn === 'pending' || (job.stage !== 'merged' && job.learn !== 'done')) continue;
    counted.push({ finish: timeOf(finished), facts: jobFacts(job) });
  }
  return counted;
}

/** One lesson archiveLessons archived, with its whole count of counted jobs. */
export interface ArchivedLesson {
  id: string;
  unseenFor: number;
}

/** What archiveLessons returns: the lessons (as given when nothing could be judged), the ones it archived, and the threshold. */
export interface ArchiveResult {
  lessons: unknown;
  archived: ArchivedLesson[];
  after: number;
}

/**
 * The retire rule `learned` applies. A lesson is archived when it is the first entry of its id, not archived already,
 * has no promotion (waiting or landed), has a clock start (clockStart), and at least memory.retireAfterJobs counted
 * jobs (countedJobs) it applies to by type and surfaces finished strictly after that start. Returns `{ lessons,
 * archived, after }`: a new list in the same order where each archived lesson is a copy with `archivedAt: now` and
 * every other entry is the object given; `archived` is `{ id, unseenFor }` per archived lesson in memory order, with
 * its whole count of counted jobs; `after` is the threshold used. It never unarchives: only a sighting or
 * unarchiveLesson does, so two checkouts with different job folders never flip a lesson back and forth. A `now` that
 * does not parse archives nothing. Never throws: input that is not a list, or any read that throws, archives nothing
 * and returns the lessons given.
 */
export function archiveLessons(lessons: unknown, jobs: unknown, cfg: unknown = DEFAULT_CONFIG, now: unknown = new Date().toISOString()): ArchiveResult {
  const unchanged = (): ArchiveResult => ({ lessons, archived: [], after: retireAfter(cfg) });
  try {
    // Read first, outside any helper that catches, so a throwing cfg archives nothing.
    if (isPlain(cfg)) void cfg.memory;
    if (!Array.isArray(lessons) || !Array.isArray(jobs) || Number.isNaN(timeOf(now))) return unchanged();
    const list: readonly unknown[] = lessons;
    const after = retireAfter(cfg);
    const counted = countedJobs(jobs);
    const judged = new Set<string>();
    const archived: ArchivedLesson[] = [];
    const next = list.map((lesson) => {
      if (!isPlain(lesson) || typeof lesson.id !== 'string' || !lesson.id || judged.has(lesson.id)) return lesson;
      judged.add(lesson.id);
      if (archivedMark(lesson, cfg) || promotionOf(lesson, cfg) !== null) return lesson;
      const start = clockStart(lesson);
      if (start === null) return lesson;
      const unseenFor = counted.filter((j) => j.finish > start && appliesTo(lesson, j.facts)).length;
      if (unseenFor < after) return lesson;
      archived.push({ id: lesson.id, unseenFor });
      return { ...lesson, archivedAt: now };
    });
    return { lessons: next, archived, after };
  } catch {
    return unchanged();
  }
}

/**
 * Brings an archived lesson back by hand: a copy without `archivedAt` and with `restoredAt: now`, which restarts its
 * clock without claiming a sighting (seen, jobs, updatedAt and seenAt are unchanged). Returns `{ lessons, lesson }`.
 * Throws `No lesson <id>` for an unknown id and `Lesson <id> is not archived.` when isArchived reads it as not archived.
 */
export function unarchiveLesson(lessons: unknown, id: unknown, now: string = new Date().toISOString(), cfg: unknown = DEFAULT_CONFIG): { lessons: unknown[]; lesson: StoredLesson } {
  const list: readonly unknown[] = Array.isArray(lessons) ? lessons : [];
  const old = list.find((l): l is StoredLesson => isPlain(l) && l.id === id);
  if (!old) throw new Error(`No lesson ${id}`);
  if (!isArchived(old, cfg)) throw new Error(`Lesson ${id} is not archived.`);
  const { archivedAt, ...rest } = old;
  const lesson = { ...rest, restoredAt: now };
  return { lessons: list.map((l) => (l === old ? lesson : l)), lesson };
}
