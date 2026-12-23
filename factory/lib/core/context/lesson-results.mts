// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.

/** How a lesson's result is recorded: the lesson was met, a gap, or not applicable. */
export type LessonResult = 'met' | 'gap' | 'not applicable';

export const LESSON_RESULTS: readonly LessonResult[] = ['met', 'gap', 'not applicable'];
