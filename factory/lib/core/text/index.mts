// The text area of factory/lib/core.mts (#578): the texts the factory writes and checks: what a bug's recurrence adds to a
// brief, a comment and a plan review, the job briefs, LESSONS.md, the pull request description and its diagrams, and the
// mermaid blocks and relative links of a document. Its public interface: exactly the names the single text.mts exported.
// Callers import from core.mts, not from here.
export { recurrenceComment, planReviewReason } from './recurrence.mts';
export { customGuidelinePath, renderBrief, renderBriefs } from './brief.mts';
export * from './lessons.mts';
export { PR_SECTIONS, validatePrDescription, finishPrDescription } from './pr-description.mts';
export { lintMermaid } from './mermaid.mts';
export * from './links.mts';
