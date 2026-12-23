// Part of factory/lib/core.mts, split by area: the memory area, whose index.mts lists its public names. Callers import from core.mts, not from here.
// Lessons come from factory/memory/lessons.json, a file people edit and commit, so a stored lesson is `unknown` until it is narrowed.
import { isPlain } from '../values.mts';

// ---------------------------------------------------------------- memory

/** A stored lesson read as a plain object, its fields not checked yet. */
export type StoredLesson = Record<string, unknown>;

/** A stored lesson that has a string id, as a lesson set keeps it. */
export type IdLesson = StoredLesson & { id: string };

/** A job's type and surfaces as appliesTo reads them. */
export interface JobFacts {
  type: unknown;
  surfaces: unknown;
}

/** How many of the job's distinct surfaces a lesson names; a lesson with no surfaces counts as one. */
const matchedSurfaces = (lesson: StoredLesson, want: ReadonlySet<unknown>): number => {
  const own: readonly unknown[] = Array.isArray(lesson.surfaces) ? lesson.surfaces : [];
  return own.length ? [...want].filter((s) => own.includes(s)).length : 1;
};

export const onlyStrings = (v: unknown): string[] => (Array.isArray(v) && v.every((x): x is string => typeof x === 'string') ? v : []);

/**
 * Does a lesson apply to a job of this type and these surfaces? A lesson's `types` or `surfaces` that is not a list of
 * strings reads as empty, so a damaged lesson applies to every job rather than none (fail-closed).
 */
export function appliesTo(lesson: StoredLesson, { type, surfaces }: JobFacts): boolean {
  const types = onlyStrings(lesson.types);
  const own = onlyStrings(lesson.surfaces);
  const kind = typeof type === 'string' ? type : undefined;
  const want: readonly unknown[] = Array.isArray(surfaces) ? surfaces : [];
  return (!types.length || !kind || types.includes(kind)) && (!own.length || own.some((s) => want.includes(s)));
}

/**
 * The lessons that apply to one job, matching its type and surfaces, ranked by how many of the job's surfaces
 * they match (a lesson with no surfaces counts as one), then by how often they were seen, then newest first.
 */
export function selectLessons(lessons: readonly unknown[], { type, surfaces = [] }: { type?: unknown; surfaces?: unknown }, limit: number = 12): StoredLesson[] {
  const want = new Set<unknown>(Array.isArray(surfaces) ? surfaces : []);
  return lessons
    .filter((l): l is StoredLesson => isPlain(l) && appliesTo(l, { type, surfaces }))
    .sort((a, b) => matchedSurfaces(b, want) - matchedSurfaces(a, want) || Number(b.seen) - Number(a.seen) || String(b.updatedAt).localeCompare(String(a.updatedAt)))
    .slice(0, limit);
}

/** A job's type and surfaces as appliesTo reads them; anything but a plain object is a job with no type and no surfaces. */
export const jobFacts = (job: unknown): JobFacts => (isPlain(job) ? { type: job.type, surfaces: job.surfaces } : { type: undefined, surfaces: [] });
