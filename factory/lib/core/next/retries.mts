// Part of factory/lib/core.mts: the next area (#578), whose public names next/index.mts lists.
// How the runner retries a task: the retry rule, the failure key, comparing steps, and a failure in words. Pure functions, no I/O.
// Callers import from core.mts, not from here.
import type { StepBase } from './step.mts';
import { isPlain } from '../values.mts';
import { tailPoints } from './outside-text.mts';

/** After the `count`-th failure of one task in one round: run it again, or block the job. */
export const decideAgentRetry = (count: number): 'retry' | 'block' => (count < 2 ? 'retry' : 'block');

/** The key one task's failures are counted under: a new round or spec round starts the count again. */
export const failureKey = (job: unknown, step: Pick<StepBase, 'stage' | 'round' | 'specRound'>, who: unknown): string => JSON.stringify([job, step.stage, step.round, step.specRound, who]);

/** Does `step` still hold `task` (the task with the round and spec round it was started in)? */
export function stepHoldsTask(step: unknown, task: unknown): boolean {
  if (!isPlain(step) || !isPlain(task) || step.kind !== 'agents' || !Array.isArray(step.tasks)) return false;
  return step.round === task.round && step.specRound === task.specRound
    && step.tasks.some((t: unknown) => isPlain(t) && t.agent === task.agent && t.usageStage === task.usageStage);
}

/** Are two steps the same step: kind, stage, round, spec round, and the command or the list of agents? */
export function sameStep(a: unknown, b: unknown): boolean {
  if (!isPlain(a) || !isPlain(b) || ['kind', 'stage', 'round', 'specRound'].some((k) => a[k] !== b[k])) return false;
  if (a.kind === 'command') return isPlain(a.command) && isPlain(b.command) && a.command.name === b.command.name;
  if (a.kind === 'agents') {
    const agents = (s: Record<string, unknown>): string => JSON.stringify(Array.isArray(s.tasks) ? s.tasks.map((t: unknown) => (isPlain(t) ? t.agent : null)) : null);
    return agents(a) === agents(b);
  }
  return true;
}

/** What a worker does after a `command` step's command ended: 'wait', 'follow' or 'fail'. Never throws. */
export function afterCommand(step: unknown, next: unknown, code: unknown, output: unknown): 'wait' | 'follow' | 'fail' {
  const merge = isPlain(step) && step.kind === 'command' && isPlain(step.command) && step.command.name === 'merge';
  if (merge && typeof output === 'string' && output.toLowerCase().includes('another merge run is already waiting')) return 'wait';
  if (!sameStep(step, next)) return 'follow';
  if (merge && code === 0) return 'follow';
  return 'fail';
}

/** A failure in words, for a retry prompt and a block reason. Never throws. */
export function failureText(failure: unknown): string {
  if (!isPlain(failure)) return 'unknown failure';
  const str = (k: string): string => { const v = failure[k]; return typeof v === 'string' ? v : '?'; };
  const num = (k: string): number | '?' => { const v = failure[k]; return typeof v === 'number' && Number.isFinite(v) ? v : '?'; };
  switch (failure.kind) {
    case 'no-result': return `no usable RESULT: line (${str('problem')})`;
    case 'bad-result': return str('problem');
    case 'refused': return typeof failure.error === 'string' ? `the job script refused ${str('command')}: ${failure.error}` : `the job script refused ${str('command')} (exit ${num('code')})`;
    case 'same-step': return `${str('command')} left the job at the same step`;
    case 'timeout': return `timed out after ${num('minutes')} minutes`;
    case 'agent-error': return str('detail');
    case 'no-tasks': return 'the step lists no agent to run';
    default: return 'unknown failure';
  }
}

/** The prompt of a fresh run after a failed one: the prompt, then the last 4000 code points of what went wrong. */
export function withFailure(prompt: unknown, text: unknown): string | null {
  if (typeof prompt !== 'string') return null;
  return `${prompt}\n\nYour last run failed, so this is a fresh run. What went wrong:\n${typeof text === 'string' ? tailPoints(text, 4000) : ''}`;
}
