// The evals area's public interface: exactly the names factory/lib/core/evals.mts exported (#576). Callers import from core.mts, not from here.
export { EVAL_ID, EVAL_INPUTS, EVAL_OVERLAY } from './case-format.mts';
export type { EvalCase, EvalExpected, EvalKind, EvalLevel, EvalStage, EvalVerdictWord, EvalWhere } from './case-format.mts';
export { scoreEvalAttempt } from './scoring.mts';
export type { EvalScore } from './scoring.mts';
export { evalCaseProblems } from './case-check.mts';
export type { EvalCaseProblem } from './case-check.mts';
export { compareEvalRuns, summarizeEvalRun } from './runs.mts';
export type { EvalAgentNumbers, EvalAttemptNumbers, EvalCaseNumbers, EvalComparison, EvalRunFile, EvalRunSummary, EvalSideTotals, EvalTokens, EvalTotals } from './runs.mts';
export { EVAL_MAX_ATTEMPTS, EVAL_MIN_ATTEMPTS, evalKeepsQuality, MODEL_SLOTS } from './trials.mts';
export type { ModelSlot, TrialNumbers, TrialResult, TrialSide } from './trials.mts';
export { modelEvidenceReport, modelEvidenceRuns, renderModelEvidence } from './model-evidence.mts';
export type { ModelEvidenceReport, ModelSlotReport, ModelSlotStatus, ModelTrial } from './model-evidence.mts';
export { renderEvalComparison, renderEvalResults } from './results.mts';
