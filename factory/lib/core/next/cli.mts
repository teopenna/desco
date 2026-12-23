// Part of factory/lib/core.mts: the next area (#578), whose public names next/index.mts lists.
// CLI adapters: briefing a CLI that cannot load a factory agent, its version, its usage argv, and starting it. Pure functions, no I/O.
// Callers import from core.mts, not from here.
import { isPlain } from '../values.mts';

// ------------------------------------------------ CLI adapters that cannot load a factory agent (#121 to #125)

/** An agent file's instructions: its text without the YAML front matter between the first two `---` lines. */
export function agentInstructions(text: unknown): string {
  if (typeof text !== 'string') return '';
  const front = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  return (front ? text.slice(front[0].length) : text).trim();
}

/**
 * The one prompt a CLI gets when it cannot load a factory agent by name: the agent file's instructions, then the
 * task prompt the runner would have sent, so the run follows the same instructions as a Claude Code subagent.
 */
export function briefingPrompt(agentText: unknown, prompt: unknown): string {
  return `${agentInstructions(agentText)}\n\n---\n\nYour task:\n${typeof prompt === 'string' ? prompt : ''}`;
}

/** The first version number in a CLI's `--version` output (`1.0.125`, `0.73.0-preview.1`), or null. */
export function versionIn(text: unknown): string | null {
  return typeof text === 'string' ? /\b\d+\.\d+(?:\.\d+)?(?:[-+][0-9A-Za-z.]+)?\b/.exec(text)?.[0] ?? null : null;
}

/** One model's tokens in an agent run, as a CLI adapter reports them. */
export interface ModelTokens {
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

const isModelTokens = (m: unknown): m is ModelTokens => isPlain(m) && typeof m.model === 'string'
  && typeof m.input === 'number' && typeof m.output === 'number' && typeof m.cacheRead === 'number' && typeof m.cacheWrite === 'number';

/**
 * The `job.mjs usage` argv list for one agent run: one per transcript file, else one per model of the CLI's JSON.
 * `ctx` is `{ job, cli, cliVersion, ms }`.
 */
export function usageArgs(task: unknown, outcome: unknown, files: unknown, ctx: unknown): string[][] {
  if (!isPlain(task) || !isPlain(ctx)) return [];
  const head = ['usage', `${ctx.job}`, `--stage=${task.usageStage}`, `--agent=${task.agent}`, `--cli=${ctx.cli}`, ...(ctx.cliVersion === null ? [] : [`--cli-version=${ctx.cliVersion}`]), `--ms=${ctx.ms}`];
  if (Array.isArray(files) && files.length) return files.map((file: unknown) => [...head, `--transcript=${file}`]);
  const models: unknown[] = isPlain(outcome) && Array.isArray(outcome.models) ? outcome.models : [];
  return models.filter(isModelTokens).map((m) => [...head, `--tokens=${m.input + m.output + m.cacheRead + m.cacheWrite}`, `--model=${m.model}`]);
}

/** Why the CLI `file` cannot be started without a shell on `platform`, or null. */
export function cliStartProblem(file: unknown, platform: unknown): string | null {
  if (platform !== 'win32' || typeof file !== 'string' || !['.cmd', '.bat'].includes(file.slice(-4).toLowerCase())) return null;
  return `the CLI "${file}" is a .cmd or .bat script, which runs only through a shell; set runner.command to the full path of the CLI's .exe`;
}

/** The detail of a CLI spawn that failed with error `code`. */
export function spawnErrorDetail(file: unknown, code: unknown, platform: unknown): string {
  const c = typeof code === 'string' ? code : 'unknown error';
  const hint = platform === 'win32' && (c === 'ENOENT' || c === 'EINVAL') ? '; on Windows the CLI must be an .exe found on PATH or named in runner.command, not a .cmd or .bat' : '';
  return `the CLI "${typeof file === 'string' ? file : ''}" could not start (${c})${hint}`;
}
