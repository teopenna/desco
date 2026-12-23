// What runFactory is given and what it resolves with: the run's options and the jobs it ended and blocked.
import type { AdapterName, RunnerConfig } from '../core/config-types.mts';
import type { RunnerStop } from '../core/next/index.mts';
import type { HarnessAdapter } from '../adapters.mts';

/** What runFactory is given. `signal` stops the run gently, `force` at once; `openAdapter` opens a stage's other CLI. */
export interface RunOptions {
  root: string;
  jobScript: string;
  runner: RunnerConfig;
  adapter: HarnessAdapter;
  openAdapter?: (name: AdapterName, options: { command: string | null }) => HarnessAdapter;
  only?: string | null;
  issue?: string | number | null;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  force?: AbortSignal;
  versionTimeoutMs?: number;
  outageUnitMs?: number;
}

/** A job the run left where it is: done, waiting for a person, or at a step this worker may not take. */
export interface EndedJob {
  job: string;
  stage: unknown;
  waitingFor: unknown;
  reason: string | null;
}

/** A job the run blocked, and why. */
export interface BlockedJob {
  job: string;
  reason: string;
}

/** What runFactory resolves with: the jobs it ended and blocked, why it stopped (null when the queue ran dry), and its log. */
export interface RunResult {
  ended: EndedJob[];
  blocked: BlockedJob[];
  stopped: RunnerStop | null;
  log: string | null;
}
