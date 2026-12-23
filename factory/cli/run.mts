#!/usr/bin/env node
// The headless orchestrator: `node factory/bin/run.mjs [<job id> | <issue number>]` runs the factory's queue, one job
// or one issue with no chat session, starting each agent as a fresh CLI process (runFactory in factory/lib/runner/run.mts).
// `--watch` passes over the queue again every 10 minutes until a stop a new pass cannot get past (watchAgain).
// Ctrl+C once stops it after the job script commands already running have ended; again, a second or more later, at once.
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import {
  runExitCode,
  runnerChoice,
  signalAction,
  watchAgain,
} from '../lib/core.mts';
import {
  ROOT,
  loadConfig,
} from '../lib/env.mts';
import { openAdapter } from '../lib/adapters.mts';
import { runFactory } from '../lib/runner/index.mts';

const USAGE = 'Usage: node factory/bin/run.mjs [--watch | <job id> | <issue number>]';
const WATCH_MS = 10 * 60_000;
const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--help') {
  console.log(USAGE);
  process.exit(0);
}
// Watch mode runs the whole queue; one job or one issue ends when it does.
const watch = args.length === 1 && args[0] === '--watch';
if (!watch && (args.length > 1 || args.some((a) => a.startsWith('-')))) {
  console.error(USAGE);
  process.exit(2);
}
const { runner, problems } = runnerChoice(loadConfig());
if (problems.length) {
  for (const p of problems) console.error(`ERROR: ${p}`);
  process.exit(1);
}
const target = watch ? undefined : args[0];
const signal = new AbortController();
const force = new AbortController();
let firstAt: number | null = null;
const onSignal = () => {
  const action = signalAction(firstAt, performance.now());
  if (action === 'stop') {
    firstAt = performance.now();
    signal.abort();
  } else if (action === 'force') force.abort();
};
process.on('SIGINT', onSignal);
process.on('SIGTERM', onSignal);

/** Waits `ms`, or less when the run is told to stop. */
const pauseFor = (ms: number): Promise<void> => new Promise((done) => {
  const wake = () => { clearTimeout(t); done(); };
  // The listener is removed when the wait ends by itself, so a week of passes does not pile them up.
  const t = setTimeout(() => { signal.signal.removeEventListener('abort', wake); done(); }, ms);
  signal.signal.addEventListener('abort', wake, { once: true });
});

for (;;) {
  const result = await runFactory({
    root: ROOT,
    jobScript: fileURLToPath(new URL('../bin/job.mjs', import.meta.url)),
    runner,
    adapter: openAdapter(runner.adapter, { command: runner.command }),
    openAdapter,
    ...(target === undefined ? {} : /^[1-9][0-9]*$/.test(target) ? { issue: Number(target) } : { only: target }),
    env: process.env,
    signal: signal.signal,
    force: force.signal,
  });
  console.log(JSON.stringify(result, null, 2));
  if (result.stopped) console.error(`Stopped: ${result.stopped.reason}${result.stopped.detail === null ? '' : `: ${result.stopped.detail}`}`);
  process.exitCode = runExitCode(result.stopped);
  if (!watch || signal.signal.aborted || watchAgain(result.stopped) === 'end') break;
  console.error(`Watching: the next pass starts in ${WATCH_MS / 60_000} minutes (${new Date(Date.now() + WATCH_MS).toISOString()}).`);
  await pauseFor(WATCH_MS);
  if (signal.signal.aborted) {
    process.exitCode = runExitCode({ reason: 'aborted' });
    break;
  }
}
