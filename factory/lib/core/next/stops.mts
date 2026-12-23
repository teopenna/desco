// Part of factory/lib/core.mts: the next area (#578), whose public names next/index.mts lists.
// Stops: whether watch mode runs another pass, the exit code of a run, and what a signal does. Pure functions, no I/O.
// Callers import from core.mts, not from here.
import { isOneOf, isPlain } from '../values.mts';

/**
 * After one headless pass in watch mode (`run.mjs --watch`): 'again' when a later pass can get further (the queue ran
 * dry, an outage outlasted its waits, a job script call failed), else 'end' (a person stopped it, another run holds the
 * lock, the CLI cannot run, a refused command or a bug, all of which a new pass would only repeat).
 */
export function watchAgain(stopped: unknown): 'again' | 'end' {
  if (stopped === null) return 'again';
  const reason = isPlain(stopped) ? stopped.reason : null;
  return isOneOf(['outage', 'job-script', 'block-failed'], reason) ? 'again' : 'end';
}

/** The exit code of `node factory/bin/run.mjs` for its `stopped` summary. */
export function runExitCode(stopped: unknown): number {
  if (stopped === null) return 0;
  const reason = isPlain(stopped) ? stopped.reason : null;
  return reason === 'lock-held' ? 2 : reason === 'aborted' ? 130 : 1;
}

/**
 * What one SIGINT or SIGTERM does: 'stop' when none came before (`firstAt` not a finite number), 'ignore' within 1000 ms
 * of the first (one Ctrl+C that npm run forwards arrives twice), else 'force'. Times are performance.now() values.
 */
export function signalAction(firstAt: unknown, now: unknown): 'stop' | 'ignore' | 'force' {
  if (typeof firstAt !== 'number' || !Number.isFinite(firstAt)) return 'stop';
  if (typeof now !== 'number' || !Number.isFinite(now)) return 'force';
  return now - firstAt < 1000 ? 'ignore' : 'force';
}
