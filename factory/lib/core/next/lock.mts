// Part of factory/lib/core.mts: the next area (#578), whose public names next/index.mts lists.
// The runner lock: what .factory/runner.lock's text says. Pure functions, no I/O.
// Callers import from core.mts, not from here.
import { isPlain } from '../values.mts';

// ---------------------------------------------------------------- the runner lock, starting a CLI, stops

/** What the runner lock's text says, as runnerLockState reads it. */
export type RunnerLock =
  | { state: 'free' | 'broken' }
  | { state: 'held'; pid: number; since: string | null; children: number[] }
  | { state: 'orphans'; pid: number; children: number[] }
  | { state: 'stale'; pid: number };

/**
 * What `.factory/runner.lock`'s text says: `free` (no lock), `broken`, `held` by a live run, `orphans` (a dead run whose
 * agents still run) or `stale`. `alive(pid)` reads a pid; one that throws or is not a function reads every pid as dead.
 */
export function runnerLockState(text: unknown, alive: unknown): RunnerLock {
  if (typeof text !== 'string') return { state: 'free' };
  let lock: unknown;
  try { lock = JSON.parse(text); } catch { return { state: 'broken' }; }
  if (!isPlain(lock) || typeof lock.pid !== 'number' || !Number.isSafeInteger(lock.pid) || lock.pid <= 0) return { state: 'broken' };
  const live = (pid: number): boolean => { try { return typeof alive === 'function' && Boolean(alive(pid)); } catch { return false; } };
  const listed: unknown[] = Array.isArray(lock.children) ? lock.children : [];
  const children = listed.filter((c): c is number => typeof c === 'number' && Number.isSafeInteger(c) && c > 0);
  if (live(lock.pid)) return { state: 'held', pid: lock.pid, since: typeof lock.at === 'string' ? lock.at : null, children };
  const running = children.filter(live);
  return running.length ? { state: 'orphans', pid: lock.pid, children: running } : { state: 'stale', pid: lock.pid };
}
