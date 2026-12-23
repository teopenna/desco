// Part of factory/lib/core.mts: the next area (#578), whose public names next/index.mts lists.
// The job.mjs commands the headless orchestrator may run, and the argv of a queued start. Pure functions, no I/O.
// Callers import from core.mts, not from here.
import { isOneOf } from '../values.mts';

// ---------------------------------------------------------------- what the runner may run, and how it retries

/** The job.mjs subcommands the headless orchestrator may run. Never a human's: approve-human, feedback, reject, answer. */
export const RUNNER_COMMANDS: readonly string[] = Object.freeze(['queue', 'next', 'create', 'usage', 'block', 'intake', 'split', 'design-done', 'spec-done', 'grill', 'acceptance-done', 'gate', 'verdict', 'approve', 'merge']);

/** May the runner spawn job.mjs with `argv`: an array of strings, none with a NUL, whose first is in RUNNER_COMMANDS. */
export function allowedRunnerCommand(argv: unknown): boolean {
  return Array.isArray(argv) && argv.length > 0 && [...argv].every((a: unknown) => typeof a === 'string' && !a.includes('\0')) && isOneOf(RUNNER_COMMANDS, argv[0]);
}

/** The argv of a queue `startNow` entry, `<self> create <n>` (an issue number or a key such as PROJ-123) or `<self> create --parent <p> --ticket <k>`, else null. */
export function startArgs(line: unknown, self: unknown): string[] | null {
  if (typeof self !== 'string' || !self || typeof line !== 'string' || !line.startsWith(`${self} create `)) return null;
  const rest = line.slice(self.length + ' create '.length);
  if (/^(?:[1-9][0-9]*|[A-Z][A-Z0-9_]*-[1-9][0-9]*)$/.test(rest)) return ['create', rest];
  const m = /^--parent ([A-Za-z0-9._-]+) --ticket ([a-z0-9][a-z0-9-]*)$/.exec(rest);
  // Both groups match whenever the pattern does.
  return m && m[1] !== undefined && m[2] !== undefined ? ['create', '--parent', m[1], '--ticket', m[2]] : null;
}
