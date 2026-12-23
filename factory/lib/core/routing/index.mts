// The routing area of factory/lib/core.mts (#576): a job's own gate rules and replaced checks, the fast lane, custom
// reviewers, reviewer yield, which reviewers a job gets and what the diff adds at the gate, where a spec check sends the
// job and the spec's substance hash, and missing skills. Its public interface: exactly the names the single routing.mts
// exported. Callers import from core.mts, not from here.
export { jobRules, decideReplacement, skippedCheckRows, combineRuleSets, jobOnlyFindings } from './job-rules.mts';
export type { BranchCheck, JobRules, ReplacementRule, ReplacementDecision, RuleSet, CombinedRules } from './job-rules.mts';
export { decideFastLane, surfacesFromPaths } from './fast-lane.mts';
export type { FastLaneRule, FastLane, SurfaceHit } from './fast-lane.mts';
export { BUILTIN_REVIEWERS, CUSTOM_REVIEWER_AGENT, reviewerAgent, customReviewerPath, customReviewerName, customReviewerProblems, customReviewers } from './custom-reviewers.mts';
export type { CustomTrigger } from './custom-reviewers.mts';
export * from './reviewer-yield.mts';
export * from './route.mts';
export * from './reroute.mts';
export { waivedNote, afterGrill, builderClosable } from './spec-check.mts';
export type { WaivedNote, SpecRecord, GrillOutcome } from './spec-check.mts';
export { specSubstance } from './spec-substance.mts';
export * from './skills.mts';
