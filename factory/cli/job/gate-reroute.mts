// Part of the job program (factory/cli/job.mts): the gate's re-route of a job whose diff the classification missed (#582).
// What it decides is a pure function in factory/lib/core/commands/gate-route.mts (#588); the functions here apply it,
// write the gate file's section, and grow the job's lesson set.
import {
  REROUTE_LESSONS,
  appendSection,
  decideGateReroute,
  decideSendBack,
  extendLessonSet,
  rerouteWithLessons,
} from '../../lib/core.mts';
import {
  errorCode,
  loadLessons,
  saveJob,
  writeJobFile,
} from '../../lib/env.mts';
import { jobFileExists, readJobFile } from '../../lib/job-files.mts';
import { isPlain } from '../../lib/core/values.mts';
import { cfg } from './session.mts';
import { isStoredReviewer } from './jobs.mts';
import { transition } from './transition.mts';
import { hasLessonSet, lessonsForJob, writeLessonSet } from './lesson-sets.mts';
import type { RerouteAdded } from '../../lib/core/routing/index.mts';
import type { JobRecord } from './jobs.mts';

/**
 * Adds the surfaces and reviewers the diff touches but the job's classification missed, and the simplification reviewer a large
 * diff brings (decideReroute, add-only), records them in job.reroutes (with size when the size rule fired), and, for an entry
 * that added surfaces and a job with a lesson set, adds the lessons for the new surfaces (extendLessonSet) and saves job.json at once;
 * a problem is stored as the entry's lessonsProblem. Says what was added under "## Re-route" in the gate file. Returns what was added.
 * When decideReroute sets added.redesign, the entry records the surface names as redesign and the job is sent back to design (sendBackToDesign) before the lesson-set save, so any save that keeps the new surfaces keeps the return.
 */
export function applyReroute(job: JobRecord, file: string, files: string[]): RerouteAdded {
  const d = decideGateReroute(job, { files, hasLessonSet: hasLessonSet(job), now: Date.now(), cfg });
  Object.assign(job, d.changes);
  if (d.reviewers) job.reviewers = d.reviewers.filter(isStoredReviewer);
  if (d.stages && isPlain(job.plan)) job.plan.stages = d.stages;
  writeJobFile(job, file, appendSection(readJobFile(job.id, file), d.section));
  if (d.redesign) sendBackToDesign(job, d.redesign);
  if (d.extendLessons) {
    const problem = extendLessons(job);
    if (problem) job.reroutes = rerouteWithLessons(job.reroutes, { lessonsProblem: problem });
  }
  return d.added;
}

/** The gate's return to design (decideSendBack), in memory only; the caller saves. */
function sendBackToDesign(job: JobRecord, names: readonly string[]): void {
  // Whether this spec round's spec check ran is asked only when the job goes back.
  const d = decideSendBack(job, { names, grillExists: jobFileExists(job.id, 'grill-' + job.specRound + '.md'), cfg });
  Object.assign(job, d.changes);
  if (d.plan && isPlain(job.plan)) Object.assign(job.plan, d.plan);
  Object.assign(job, d.counters);
  transition(job, 'design', d.note);
}

/**
 * Adds to the job's lesson set each lesson in the memory that applies to its grown surfaces, records their ids as the
 * last re-route entry's lessons, and saves job.json at once, so the file and its digest are not left apart while the
 * gate goes on. Returns null, or why the set was not extended; never throws, so the gate always goes on.
 */
function extendLessons(job: JobRecord): string | null {
  try {
    const read = lessonsForJob(job);
    if (!read.ok) return read.problem;
    let memory: unknown;
    try { memory = loadLessons(); } catch { return REROUTE_LESSONS.unreadable; }
    if (!Array.isArray(memory)) return REROUTE_LESSONS.notList;
    const set = extendLessonSet(read.lessons, memory, { type: job.type, surfaces: job.surfaces }, cfg);
    if (!set.added.length) return null;
    const unwritten = writeLessonSet(job, set);
    if (unwritten) return unwritten;
    job.reroutes = rerouteWithLessons(job.reroutes, { lessons: set.added });
    saveJob(job);
    return null;
  } catch (e) {
    return REROUTE_LESSONS.failed(errorCode(e));
  }
}
