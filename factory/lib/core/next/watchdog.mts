// Part of factory/lib/core.mts: the next area (#578), whose public names next/index.mts lists.
// The watchdog (#127): transient outages and how long to wait, and the runner's durable state. Pure functions, no I/O.
// Callers import from core.mts, not from here.
import { dig, isPlain, own, timeOf } from '../values.mts';

// ------------------------------------------------ the watchdog (#127): outages, durable state, watch mode

// Words a CLI failure uses when the model service is only briefly out of reach: a rate or usage limit, an overload, a
// gateway error or the network. Such a failure is the service's, not the agent's, so the runner waits instead of stopping.
const TRANSIENT = /\b(?:429|529|50[234]|rate[ _-]?limit(?:ed)?|usage limit|too many requests|overloaded|service unavailable|bad gateway|gateway time-?out|RESOURCE_EXHAUSTED|quota exceeded|throttl\w*|ThrottlingException|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|network error|fetch failed)\b/i;

/** Does a CLI failure's `detail` say the service is briefly unavailable (see TRANSIENT)? */
export const transientCliError = (detail: unknown): boolean => typeof detail === 'string' && TRANSIENT.test(detail);

/** How many waits in a row the runner allows for one outage before it stops: about five hours in all. */
export const OUTAGE_MAX_WAITS = 14;

/**
 * How long to wait after the `count`-th transient failure in a row: 1, 2, 4, 8 and 16 units, then 30 units each time,
 * a unit being a minute unless `unitMs` says otherwise (tests use milliseconds). Null once OUTAGE_MAX_WAITS have passed.
 */
export function outageWaitMs(count: unknown, unitMs = 60_000): number | null {
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 1 || count > OUTAGE_MAX_WAITS) return null;
  return Math.min(2 ** (count - 1), 30) * unitMs;
}

// A failure count older than this is dropped when the state is read: its step has long since moved on.
const FAILURE_TTL_MS = 14 * 24 * 60 * 60 * 1000;

/** One task's failures as the runner state keeps them: how many, and when the last one was. */
export interface RunnerFailure {
  n: number;
  at: string;
}

/** Why a run stopped, as the runner state keeps it. */
export interface RunnerStop {
  reason: string;
  detail: string | null;
}

/** The headless runner's durable state, as readRunnerState gives it. */
export interface RunnerState {
  failures: Record<string, RunnerFailure>;
  outage: number;
  lastRun: { at: string; stopped: RunnerStop | null } | null;
}

/**
 * The headless runner's durable state, read from the text of `.factory/runner-state.json` at time `now` (ms):
 * `{ failures, outage, lastRun }`. `failures` maps a task key to `{ n, at }`, so a restarted run does not give a task
 * fresh tries; `outage` counts the transient failures in a row; `lastRun` is `{ at, stopped }` of the last run that
 * ended. Anything missing or unreadable reads as empty, and counts older than 14 days are dropped.
 */
export function readRunnerState(text: unknown, now: number): RunnerState {
  const empty: RunnerState = { failures: {}, outage: 0, lastRun: null };
  let raw: unknown;
  try { raw = typeof text === 'string' ? JSON.parse(text) : null; } catch { return empty; }
  if (!isPlain(raw)) return empty;
  const failures: Record<string, RunnerFailure> = {};
  for (const [key, v] of Object.entries(isPlain(raw.failures) ? raw.failures : {})) {
    if (!isPlain(v)) continue;
    const { n, at } = v;
    if (typeof n === 'number' && Number.isSafeInteger(n) && n > 0 && typeof at === 'string' && Number.isFinite(timeOf(at)) && now - timeOf(at) < FAILURE_TTL_MS) own(failures, key, () => ({ n, at }));
  }
  const outage = typeof raw.outage === 'number' && Number.isSafeInteger(raw.outage) && raw.outage > 0 ? raw.outage : 0;
  const run = raw.lastRun;
  const stop = dig(run, 'stopped');
  const stopped = isPlain(stop) && typeof stop.reason === 'string'
    ? { reason: stop.reason, detail: typeof stop.detail === 'string' ? stop.detail : null } : null;
  const lastRun = isPlain(run) && typeof run.at === 'string' ? { at: run.at, stopped } : null;
  return { failures, outage, lastRun };
}
