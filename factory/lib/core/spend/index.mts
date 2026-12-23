// The spend area of factory/lib/core.mts (#574): sloppy work, usage and cost, the job timeline, continuing a run,
// overspending, code growth, the size budget and what fills an agent's context. Its public interface: exactly the names
// the single spend.mts exported. Callers import from core.mts, not from here.
export { SLOPPY_WORK_KINDS, BUILD_NOTE_SLOPPY_KINDS, REVIEW_SLOPPY_RULES, sloppyEntry, detectedSloppy, sloppyRates, SLOPPY_MONTHS_MAX, sloppyRatesByMonth, sloppyTally, learnOnFinish, retroReason } from './sloppy-work.mts';
export type { SloppyWorkKind, SloppyEntry, DetectedSloppy, SloppyTallyRow, SloppyRate, SloppyRates, SloppyMonth } from './sloppy-work.mts';
export { stageDurations, STALL_STAGES, STALL_FACTOR, STALL_MIN_VISITS, STALL_FLOOR_MS, stalledJobs } from './stalls.mts';
export type { StalledJob } from './stalls.mts';
export { TRANSCRIPT_ID, parseTranscriptUsage, findMark, sliceAfterMark, usageRecords, summarizeUsage, resolveRunIdentity, briefFileFor, runIdentity, runsByStage } from './usage.mts';
export type { TranscriptMessage, TranscriptUsage, TranscriptMark, MarkSlice, RunIdentityFields, ContextTop, TranscriptContext, UsageSlice, UsageRecord, UsageRecordOptions, UsageBucket, UsageSummary, RunIdentity, StageRuns } from './usage.mts';
export { jobTimeline } from './timeline.mts';
export type { TimelineVerdict, TimelineSloppy, TimelineApproval, TimelineVisit, TimelineOutside, JobTimeline } from './timeline.mts';
export { splitTime, inputTokenStats } from './input-tokens.mts';
export type { TokenRow, TokenSummary, InputTokenStats } from './input-tokens.mts';
export { RESUME_STAGES, RESUME_FALLBACKS, RESUME_REASON_TEXT, resumeDecision, usagePasses, changedLines } from './resume.mts';
export type { ResumeStage, ResumeFallback, ResumeDecision, PassKind, UsagePass, PassCostRow } from './resume.mts';
export { OVERSPEND, OVERSPEND_CAUSES, sizeBand, explainSpend } from './overspend.mts';
export type { SpendRules, SizeBand, SpendCause, SpendGroup, SpendVerdict, OverspentJob, RankedCause, SpendReport } from './overspend.mts';
export { specCheckRecord, gapsPerSpecRound } from './spec-rounds.mts';
export type { SpecCheckRecord, SpecRoundGaps } from './spec-rounds.mts';
export { computeStats } from './stats.mts';
export type { JobUsage, UsageStats, Stats } from './stats.mts';
export { growthRules, readSizeEstimate, repoSizeFrom, growthOf, growthStatus } from './growth.mts';
export type { GrowthRules, LineCounts, RepoSize, Growth } from './growth.mts';
export { sizeBudget, growthConfigProblems, sizeBudgetReason } from './size-budget.mts';
export { growthStats } from './growth-stats.mts';
export type { RepoSizeAt, MonthGrowth, GrowthStats } from './growth-stats.mts';
export { CONTEXT_TOP, contextKey, transcriptContext, contextReport } from './context-fill.mts';
export type { ContextShare, ContextStage, ContextReport } from './context-fill.mts';
