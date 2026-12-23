// The tasks of an agents step as the runner runs them, and why one run of a task or a command failed.
import type { StepBase } from '../core/next/index.mts';
import { isPlain } from '../core/values.mts';

/** One task of an agents step as the runner runs it: the task's fields, with the step's stage, round and spec round. */
export interface RunTask extends Record<string, unknown> {
  agent: string;
  model: string;
  prompt: string;
  stage: unknown;
  round: unknown;
  specRound: unknown;
}

/** Why one run of a task or a command failed, as failureText reads it. */
export type Failure =
  | { kind: 'timeout'; minutes: number | undefined }
  | { kind: 'agent-error'; detail: string | null }
  | { kind: 'no-result'; problem: string }
  | { kind: 'bad-result'; problem: string }
  | { kind: 'refused'; command: unknown; error: string | null; code: number | null }
  | { kind: 'same-step'; command: unknown }
  | { kind: 'no-tasks' };

/** A step's stage, round and spec round, as failureKey reads them; a field of another type reads as missing. */
export const stepKey = (s: Record<string, unknown>): Pick<StepBase, 'stage' | 'round' | 'specRound'> => ({
  stage: typeof s.stage === 'string' ? s.stage : undefined,
  round: typeof s.round === 'number' ? s.round : undefined,
  specRound: typeof s.specRound === 'number' ? s.specRound : undefined,
});

/** One task of a step, with the step's stage, round and spec round; null when the task lacks a text agent, model or prompt. */
export function taskOf(step: Record<string, unknown>, task: unknown): RunTask | null {
  if (!isPlain(task)) return null;
  const { agent, model, prompt } = task;
  if (typeof agent !== 'string' || typeof model !== 'string' || typeof prompt !== 'string') return null;
  return { ...task, agent, model, prompt, stage: step.stage, round: step.round, specRound: step.specRound };
}
