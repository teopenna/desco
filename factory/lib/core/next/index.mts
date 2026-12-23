// The next area of factory/lib/core.mts (#578): the next step of a job as data and as NEXT: prose, and the rules the
// headless orchestrator (factory/lib/runner/) follows: reading an agent's RESULT: line, the follow-up it allows,
// retries, the watchdog, CLI adapters, the runner lock, stops and exit codes. Its public interface: exactly the names
// the single next.mts exported. Callers import from core.mts, not from here.
export { nextStep } from './step.mts';
export type { AgentStep, CommandStep, ContinueRun, DoneStep, FollowUp, HostChecks, HumanStep, NextBatch, NextFacts, NextSplit, NextStep, NextTask, ReviewStep, StepBase, StepRetro, StepTracking } from './step.mts';
export { fmtTokens, renderNextStep, renderRetroHandoff } from './prose.mts';
export type { NextContext, RetroHandoff } from './prose.mts';
export { followUpArgs, parseResultLine, RESULT_SHAPES } from './result.mts';
export type { FieldRule, FollowUpResult, ParsedResult, ResultShape } from './result.mts';
export { allowedRunnerCommand, RUNNER_COMMANDS, startArgs } from './commands.mts';
export { afterCommand, decideAgentRetry, failureKey, failureText, sameStep, stepHoldsTask, withFailure } from './retries.mts';
export { OUTAGE_MAX_WAITS, outageWaitMs, readRunnerState, transientCliError } from './watchdog.mts';
export type { RunnerFailure, RunnerState, RunnerStop } from './watchdog.mts';
export { agentInstructions, briefingPrompt, cliStartProblem, spawnErrorDetail, usageArgs, versionIn } from './cli.mts';
export type { ModelTokens } from './cli.mts';
export { runnerLockState } from './lock.mts';
export type { RunnerLock } from './lock.mts';
export { runExitCode, signalAction, watchAgain } from './stops.mts';
export { outsideLine, outsideTail } from './outside-text.mts';
