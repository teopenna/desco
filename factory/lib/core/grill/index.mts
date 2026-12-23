// The grill area of factory/lib/core.mts (#578): the spec check's file (its lessons, sections checked and earlier gaps),
// the build note and its evidence, review files and their findings, the earlier rounds' items and the ones a round
// restates, how much of the spec a round reads, the builder's gaps, and the automatic answers. Its public interface:
// exactly the names the single grill.mts exported. Callers import from core.mts, not from here.
export { missingLessonRows, missingSectionsChecked, earlierGapAnswers } from './spec-check-file.mts';
export type { EarlierGapAnswers } from './spec-check-file.mts';
export * from './build-note.mts';
export * from './review.mts';
export * from './earlier-items.mts';
export * from './restated.mts';
export * from './scope.mts';
export * from './builder-gaps.mts';
export * from './auto-answer.mts';
