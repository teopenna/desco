// The headless orchestrator: drives every job the way the /factory skill does, with no chat session. It reads each
// job's next step from `job.mjs next --json`, starts every agent as a fresh CLI process through a CLI adapter, records
// its usage, runs the follow-up job.mjs command, and stops when every job is merged, rejected, split or waiting for a
// person. The decisions it follows are pure functions in core.mts (core/next/); this file only runs processes.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, linkSync, mkdirSync, openSync, renameSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  OUTAGE_MAX_WAITS,
  afterCommand,
  allowedRunnerCommand,
  cliStartProblem,
  decideAgentRetry,
  failureKey,
  failureText,
  followUpArgs,
  outageWaitMs,
  outsideLine,
  outsideTail,
  parseResultLine,
  permissionsFromEnv,
  readRunnerState,
  runnerLockState,
  spawnErrorDetail,
  stageRun,
  startArgs,
  stepHoldsTask,
  stepRefusal,
  transientCliError,
  usageArgs,
  withFailure,
} from '../core.mts';
import type { RunnerStop } from '../core/next/index.mts';
import { dig, isPlain } from '../core/values.mts';
import type { AgentOutcome, HarnessAdapter, Invocation } from '../adapters.mts';
import {
  alive,
  readRunnerLock,
  readRunnerStateText,
} from '../env.mts';
import type { BlockedJob, EndedJob, RunOptions, RunResult } from './types.mts';
import { codeOf, errorLine, jsonObject, killTree, scriptDetail } from './process.mts';
import type { ChildKind, ProcessRun, ProcessSpec, Ran } from './process.mts';
import { stepKey, taskOf } from './tasks.mts';
import type { Failure } from './tasks.mts';

const SELF = 'node factory/bin/job.mjs';
const OUTPUT_CAP = 16 * 1024 * 1024;
const MERGE_WAIT_MS = 60_000;

/**
 * Runs the whole queue, or one job (`only`) or one issue (`issue`), and resolves with `{ ended, blocked, stopped, log }`.
 * `options`: `{ root, jobScript, runner, adapter, only, issue, env, signal, force, versionTimeoutMs, outageUnitMs }`;
 * `signal` stops the run gently (running job.mjs calls end on their own), `force` at once. `outageUnitMs` is the unit
 * of the waits after a rate limit or outage (a minute; tests shorten it).
 */
export async function runFactory(options: RunOptions): Promise<RunResult> {
  const { root, jobScript, runner, adapter, signal, force, versionTimeoutMs = 60_000, outageUnitMs = 60_000 } = options;
  const roots = [root, tmpdir(), homedir()];
  const env: NodeJS.ProcessEnv = { ...options.env, FACTORY_ROOT: root };
  // The stages and models a coordinator's worker may take (FACTORY_ALLOWED_STAGES, FACTORY_ALLOWED_MODELS); null is any.
  const permits = permissionsFromEnv(options.env);
  const lockFile = join(root, '.factory', 'runner.lock');
  const ended: EndedJob[] = [];
  const blocked: BlockedJob[] = [];
  // Why the run stopped, set once by stop(). Held in an object: stop() sets it from callbacks the type checker does not follow.
  const end: { stopped: RunnerStop | null } = { stopped: null };
  let halted = false;
  const children = new Map<number, ChildKind>(); // pid -> 'cli' | 'job'
  const running = new Set<Promise<Ran>>(); // job.mjs calls in flight
  const wakers = new Set<() => void>();

  // ------------------------------------------------ the lock: one live headless run per checkout
  const tmpLock = `${lockFile}.${process.pid}.tmp`;
  const lockText = (): string => JSON.stringify({ pid: process.pid, at: startedAt, children: [...children.keys()] });
  /** Takes the lock: true when this run now holds it, false when it is already there. */
  const takeLock = (): boolean => {
    writeFileSync(tmpLock, lockText());
    try { linkSync(tmpLock, lockFile); return true; } catch (e) { if (dig(e, 'code') === 'EEXIST') return false; throw e; } finally { unlinkSync(tmpLock); }
  };
  let released = false;
  /**
   * Rewrites the lock's children list, which only the orphan check reads. It never throws: on Windows the rename fails
   * while another process (a queue call, a virus scanner) has the lock open, and the next start or end rewrites it.
   */
  const rewriteLock = (): void => {
    if (released) return;
    try {
      writeFileSync(tmpLock, lockText());
      renameSync(tmpLock, lockFile);
    } catch (e) {
      try { unlinkSync(tmpLock); } catch { /* never written */ }
      log('skip', { who: 'lock', why: `could not rewrite .factory/runner.lock (${codeOf(e)})` });
    }
  };
  const startedAt = new Date().toISOString();
  mkdirSync(join(root, '.factory', 'runs'), { recursive: true });
  for (let tries = 0; !takeLock(); tries++) {
    const held = runnerLockState(readRunnerLock(root), alive);
    const detail = held.state === 'held' ? `Another headless run (pid ${held.pid}, since ${String(held.since)}) holds .factory/runner.lock.`
      : held.state === 'orphans' ? `Agents of an earlier headless run are still running: ${held.children.join(', ')}. Stop them or wait, then run again.` : null;
    if (detail || tries > 0) return { ended, blocked, stopped: { reason: 'lock-held', detail: detail ?? 'Could not take .factory/runner.lock.' }, log: null };
    try { unlinkSync(lockFile); } catch { /* another run removed it */ }
  }

  // ------------------------------------------------ the run log: one JSON object per line, never a prompt
  const logName = `${startedAt.replace(/[:.]/g, '-')}-${process.pid}.jsonl`;
  const logFd = openSync(join(root, '.factory', 'runs', logName), 'wx');
  const log = (event: string, fields: Record<string, unknown> = {}): number => writeSync(logFd, `${JSON.stringify({ at: new Date().toISOString(), event, ...fields })}\n`);
  const line = (v: unknown): string => outsideLine(v, roots);
  log('run-start', { pid: process.pid, cli: adapter.name });

  // ------------------------------------------------ durable state: failure counts, the outage count, the last run
  // Kept in .factory/runner-state.json so a run restarted after a crash, a reboot or a stop does not hand a task fresh
  // tries, and so `job.mjs queue` can say why the last run stopped.
  const stateFile = join(root, '.factory', 'runner-state.json');
  const state = readRunnerState(readRunnerStateText(root), Date.now());
  /** Writes the state through a temporary file and a rename. A failure is logged, never thrown: the run goes on. */
  const saveState = (): void => {
    const tmp = `${stateFile}.${process.pid}.tmp`;
    try {
      writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
      renameSync(tmp, stateFile);
    } catch (e) {
      try { unlinkSync(tmp); } catch { /* never written */ }
      log('skip', { who: 'state', why: `could not write .factory/runner-state.json (${codeOf(e)})` });
    }
  };

  // ------------------------------------------------ stops
  const wakeAll = (): void => { for (const w of wakers) w(); wakers.clear(); };
  const killAll = (kinds: readonly ChildKind[]): void => { for (const [pid, kind] of children) if (kinds.includes(kind)) killTree(pid); };
  const stop = (reason: string, detail: unknown): void => {
    if (!end.stopped) end.stopped = { reason, detail: detail === null ? null : line(detail) };
    halted = true;
    killAll(['cli']);
    wakeAll();
  };
  const onAbort = (): void => stop('aborted', null);
  const onForce = (): void => { stop('aborted', null); killAll(['cli', 'job']); };
  signal?.addEventListener('abort', onAbort);
  force?.addEventListener('abort', onForce);
  if (signal?.aborted) onAbort();
  if (force?.aborted) onForce();
  const sleep = (ms: number): Promise<void> => new Promise((done) => { const t = setTimeout(done, ms); wakers.add(() => { clearTimeout(t); done(); }); });

  // ------------------------------------------------ processes
  /** Spawns one process with an argument array and no shell; resolves with what it did, never rejects. */
  const runProcess = ({ file, args, stdin, timeoutMs, kind }: ProcessSpec): Promise<Ran> => new Promise((resolve) => {
    const startMs = Date.now();
    let child;
    try {
      child = spawn(file, args, { cwd: root, env, shell: false, detached: process.platform !== 'win32', windowsHide: true, stdio: [stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    } catch (e) {
      resolve({ failed: true, error: dig(e, 'code') ?? dig(e, 'message') });
      return;
    }
    const spawned = child;
    const out = { stdout: '', stderr: '' };
    for (const name of ['stdout', 'stderr'] as const) spawned[name]?.setEncoding('utf8').on('data', (d: string) => { if (out[name].length < OUTPUT_CAP) out[name] += d; });
    let timedOut = false;
    let done = false;
    const timer = timeoutMs ? setTimeout(() => { timedOut = true; killTree(spawned.pid); }, timeoutMs) : null;
    const finish = (result: { error: unknown } | { code: number | null; signal: NodeJS.Signals | null }): void => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      if (spawned.pid !== undefined && children.delete(spawned.pid)) rewriteLock();
      const ms = Date.now() - startMs;
      resolve('error' in result ? { failed: true, error: result.error } : { ...result, ...out, timedOut, ms });
    };
    spawned.on('error', (e) => finish({ error: dig(e, 'code') ?? dig(e, 'message') }));
    spawned.on('close', (code, sig) => finish({ code, signal: sig }));
    if (spawned.pid !== undefined) {
      children.set(spawned.pid, kind);
      rewriteLock();
    }
    if (stdin !== undefined && spawned.stdin) {
      spawned.stdin.on('error', () => {});
      spawned.stdin.end(stdin);
    }
  });

  // job.mjs calls other than gate and merge run one at a time, first in, first out; a stop drops the waiting ones.
  let queue: Promise<unknown> = Promise.resolve();
  /** Runs `job.mjs <argv>`; resolves with `{ code, stdout, stderr }`, or null once the run is stopping. */
  const jobCall = (argv: readonly unknown[], job: string | null = null): Promise<ProcessRun | null> => {
    const args = argv.filter((a): a is string => typeof a === 'string');
    // allowedRunnerCommand takes only a list of strings, so `args` is then `argv` itself.
    if (!allowedRunnerCommand(argv) || args.length !== argv.length) {
      stop('refused-command', `the runner may not run ${String(argv[0])}`);
      return Promise.resolve(null);
    }
    const call = async (): Promise<ProcessRun | null> => {
      if (halted) return null;
      const p = runProcess({ file: process.execPath, args: [jobScript, ...args], kind: 'job' });
      running.add(p);
      const r = await p;
      running.delete(p);
      if ('failed' in r) throw new Error(`could not start the job script (${String(r.error)})`);
      log('command', { ...(job && { job }), argv: args.map(line), code: r.code, ms: r.ms });
      return halted ? null : r;
    };
    if (args[0] === 'gate' || args[0] === 'merge') return call();
    const result = queue.then(call);
    queue = result.catch(() => {});
    return result;
  };

  /** `queue` or `next` read as one JSON object, or null after a job-script stop. */
  const readJson = async (argv: readonly string[], job?: string): Promise<Record<string, unknown> | null> => {
    const r = await jobCall(argv, job);
    if (!r) return null;
    if (r.code !== 0) return stop('job-script', scriptDetail(argv[0], r)), null;
    const v = jsonObject(r.stdout);
    return v ?? (stop('job-script', `${String(argv[0])} printed no JSON`), null);
  };
  const readStep = async (id: string): Promise<Record<string, unknown> | null> => {
    const v = await readJson(['next', id, '--json'], id);
    if (!v) return null;
    const step = v.step;
    if (!isPlain(step)) return stop('job-script', 'next printed no JSON'), null;
    log('step', { job: id, stage: line(step.stage), kind: line(step.kind) });
    return step;
  };

  // ------------------------------------------------ the CLI
  let cliVersion: string | null = null; // the default CLI's, for the run log

  // ------------------------------------------------ the CLIs: the run's own, and any runner.stages names (#126)
  /** One CLI the run may start, and the version it answered. */
  interface OpenCli { adapter: HarnessAdapter; version: string | null }
  const cliKey = (run: { adapter: unknown; command: unknown }): string => JSON.stringify([run.adapter, run.command]);
  const clis = new Map<string, OpenCli>([[cliKey(runner), { adapter, version: null }]]);
  /** Opens the CLI of each stage runner.stages moves to another one; false (and the run stopped) when it cannot. */
  const openStageClis = (): boolean => {
    for (const stage of Object.keys(runner.stages ?? {})) {
      // The model is not read here: only the CLI is opened.
      const run = stageRun(runner, '', stage);
      if (clis.has(cliKey(run))) continue;
      if (typeof options.openAdapter !== 'function') return stop('internal', `runner.stages.${stage} names another CLI, but the run was given no way to open one`), false;
      clis.set(cliKey(run), { adapter: options.openAdapter(run.adapter, { command: run.command }), version: null });
    }
    return true;
  };
  /**
   * Starts the CLI an adapter's invocation names. An invocation with a `problem` (an agent file it cannot read) stops
   * the run. One with `promptFile` gets that text in a file under .factory/runs for the run, its path in place of the
   * `{promptFile}` argument, for a CLI that reads no stdin; the file is removed when the process ends.
   */
  const startCli = async (inv: Invocation, timeoutMs: number): Promise<Ran | null> => {
    if (typeof inv.problem === 'string') return stop('cli-error', inv.problem), null;
    const problem = cliStartProblem(inv.file, process.platform);
    if (problem) return stop('cli-error', problem), null;
    if (typeof inv.promptFile !== 'string') return runProcess({ file: inv.file, args: inv.args, stdin: inv.stdin, timeoutMs, kind: 'cli' });
    const path = join(root, '.factory', 'runs', `prompt-${process.pid}-${randomUUID()}.md`);
    writeFileSync(path, inv.promptFile);
    try {
      return await runProcess({ file: inv.file, args: inv.args.map((a) => (a === '{promptFile}' ? path : a)), stdin: inv.stdin, timeoutMs, kind: 'cli' });
    } finally {
      try { unlinkSync(path); } catch { /* already gone */ }
    }
  };

  // ------------------------------------------------ workers: one per job
  /** Counts one failure of `who` in the step, durably, and says what to do: 'retry' or 'block'. */
  const fail = (job: string, step: Record<string, unknown>, who: unknown): { n: number; decision: 'retry' | 'block' } => {
    const key = failureKey(job, stepKey(step), who);
    const n = (state.failures[key]?.n ?? 0) + 1;
    state.failures[key] = { n, at: new Date().toISOString() };
    saveState();
    return { n, decision: decideAgentRetry(n) };
  };

  // One outage hits every job at once, so all workers share one wait instead of each counting its own.
  let pause: Promise<void> | null = null;
  /**
   * Waits out a rate limit or an outage the CLI reported: 'again' to rerun the agent, 'halted' when the run is
   * stopping, 'used-up' once OUTAGE_MAX_WAITS waits in a row have passed (the count starts again for the next run).
   */
  const waitOutage = async (job: string, who: string, detail: string | null): Promise<'again' | 'halted' | 'used-up'> => {
    if (!pause) {
      state.outage += 1;
      const ms = outageWaitMs(state.outage, outageUnitMs);
      if (ms === null) state.outage = 0;
      saveState();
      if (ms === null) return 'used-up';
      log('backoff', { job, who, waits: state.outage, ms, detail: line(detail) });
      pause = sleep(ms).finally(() => { pause = null; });
    }
    await pause;
    return halted ? 'halted' : 'again';
  };

  async function worker(id: string): Promise<void> {
    let blockTaken = false;
    let modelRefused: string | null = null;
    /** Ends this job's run at a step this worker may not take: the job stays where it is for a worker that may. */
    const refuse = (jobId: string, stage: unknown, reason: string): void => {
      log('refused', { job: jobId, stage: line(stage), why: line(reason) });
      ended.push({ job: jobId, stage, waitingFor: 'worker', reason: line(reason) });
    };
    /** Blocks the job once per worker; a later block decision is skipped and logged. */
    const block = async (reason: string, who: unknown): Promise<void> => {
      if (blockTaken) return void log('skip', { job: id, who, why: 'the job is already blocked' });
      blockTaken = true;
      const r = await jobCall(['block', id, `--reason=${reason}`], id);
      if (!r) return;
      if (r.code !== 0) return void stop('block-failed', scriptDetail('block', r));
      blocked.push({ job: id, reason });
      log('block', { job: id, who, reason });
    };
    const blockFor = (who: unknown, failure: Failure | null): Promise<void> => block(line(`${String(who)} failed twice: ${failureText(failure)}`), who);

    /** One task of an agents step, run until it ends: fresh runs, retries and restarts included. */
    async function runTask(step: Record<string, unknown>, task: unknown): Promise<void> {
      let current = taskOf(step, task);
      if (!current) return void stop('job-script', 'next printed a task with no agent, model or prompt');
      let prompt = current.prompt;
      while (!halted) {
        const stageName = String(current.usageStage);
        const minutes = Object.hasOwn(runner.timeoutMinutes, stageName) ? runner.timeoutMinutes[stageName] : runner.timeoutMinutes.default;
        const session = randomUUID();
        // The stage's own CLI and model when runner.stages names them (#126), else the run's CLI and the slot's model.
        const run = stageRun(runner, current.model, stageName);
        const cli = clis.get(cliKey(run));
        if (!cli) throw new Error(`no CLI was opened for ${run.adapter}`);
        const { adapter, version: cliVersion } = cli;
        const noModel = stepRefusal(permits, { stage: current.stage, model: run.model });
        if (noModel) { modelRefused = noModel; return; }
        const inv = adapter.invocation({ agent: current.agent, agentFile: join(root, '.claude', 'agents', `${current.agent}.md`), model: run.model, prompt, sessionId: session, permissionMode: runner.permissionMode, maxBudgetUsd: runner.maxBudgetUsd });
        log('agent-start', { job: id, who: current.agent, cli: adapter.name, model: line(run.model), session });
        const proc = await startCli(inv, (minutes ?? NaN) * 60_000);
        if (!proc || halted) return;
        if ('failed' in proc) return void stop('cli-error', spawnErrorDetail(inv.file, proc.error, process.platform));
        const outcome: AgentOutcome = proc.timedOut ? { status: 'timeout', finalText: null, models: null, sessionId: null, detail: null } : adapter.readOutcome(proc, inv);
        for (const argv of usageArgs(current, outcome, adapter.transcripts(outcome, env), { job: id, cli: adapter.name, cliVersion, ms: proc.ms })) {
          if (!await jobCall(argv, id)) return;
        }
        let failure: Failure | null = null;
        let follow: { argv: string[] } | { blocked: string } | null = null;
        if (outcome.status === 'timeout') failure = { kind: 'timeout', minutes };
        else if (outcome.status !== 'ok' && outcome.status !== 'cli-error') failure = { kind: 'agent-error', detail: outcome.detail };
        else if (outcome.status === 'ok') {
          const parsed = parseResultLine(outcome.finalText);
          if (!parsed.ok) failure = { kind: 'no-result', problem: parsed.problem };
          else {
            const f = followUpArgs(current, parsed, roots);
            if ('problem' in f) failure = { kind: 'bad-result', problem: f.problem };
            else follow = f;
          }
        }
        const tail = outcome.status !== 'ok' || failure ? { tail: outsideTail(outcome.finalText ?? proc.stderr, roots) } : {};
        log('agent-end', { job: id, who: current.agent, status: outcome.status, ms: proc.ms, detail: outcome.detail === null ? null : line(outcome.detail), ...tail });
        if (outcome.status === 'cli-error' && transientCliError(outcome.detail)) {
          // The service, not the agent, failed: wait and run the same agent again, without counting a failure.
          const after = await waitOutage(id, current.agent, outcome.detail);
          if (after === 'again') continue;
          if (after === 'used-up') stop('outage', `the service stayed unavailable through ${OUTAGE_MAX_WAITS} waits: ${String(outcome.detail)}`);
          return;
        }
        if (outcome.status === 'cli-error') return void stop('cli-error', outcome.detail);
        if (outcome.status === 'ok' && state.outage) {
          state.outage = 0;
          saveState();
        }
        if (follow && 'blocked' in follow) return void await block(line(follow.blocked), current.agent);
        let retryText: string | null = null;
        if (follow) {
          const r = await jobCall(follow.argv, id);
          if (!r) return;
          const now = await readStep(id);
          if (!now || !stepHoldsTask(now, current)) return;
          if (r.code === 0) {
            // A follow-up that succeeds is never a failure: a failed gate sent the job back to this agent, so it starts again.
            const held = current;
            const tasks: unknown[] = Array.isArray(now.tasks) ? now.tasks : [];
            const again = taskOf(now, tasks.find((t) => isPlain(t) && t.agent === held.agent && t.usageStage === held.usageStage));
            if (!again) return void stop('job-script', 'next printed a task with no agent, model or prompt');
            current = again;
            prompt = again.prompt;
            continue;
          }
          failure = { kind: 'refused', command: follow.argv[0], error: errorLine(r.stderr) ?? errorLine(r.stdout), code: r.code };
          // The retry carries what the job script said, from its first ERROR: line on.
          const said = errorLine(r.stderr) === null ? r.stdout : r.stderr;
          const at = said.search(/^ERROR:/m);
          retryText = at === -1 ? null : said.slice(at);
        } else {
          const now = await readStep(id);
          if (!now || !stepHoldsTask(now, current)) return;
        }
        const { n, decision } = fail(id, current, current.agent);
        if (decision === 'block') return void await blockFor(current.agent, failure);
        log('retry', { job: id, who: current.agent, failures: n, detail: line(failureText(failure)) });
        prompt = withFailure(current.prompt, retryText ?? failureText(failure)) ?? current.prompt;
      }
    }

    let step = await readStep(id);
    while (step && !halted) {
      if (step.kind === 'human' || step.kind === 'done') {
        const human = step.kind === 'human';
        ended.push({ job: id, stage: step.stage, waitingFor: human ? step.waitingFor ?? null : null, reason: human && typeof step.reason === 'string' ? line(step.reason) : null });
        return;
      }
      // A coordinator's worker may be limited to some stages (E6.6): the job stops here for a worker that may go on.
      const refused = stepRefusal(permits, { stage: step.stage });
      if (refused) return void refuse(id, step.stage, refused);
      if (step.kind === 'command') {
        const name = dig(step.command, 'name');
        const args = dig(step.command, 'args');
        const r = await jobCall([name, ...(Array.isArray(args) ? args : [])], id);
        if (!r) return;
        const next = await readStep(id);
        if (!next) return;
        const what = afterCommand(step, next, r.code, `${r.stdout}${r.stderr}`);
        if (what === 'wait') {
          log('skip', { job: id, who: name, why: 'another merge run is already waiting' });
          await sleep(MERGE_WAIT_MS);
          step = await readStep(id);
          continue;
        }
        if (what === 'fail') {
          const failure: Failure = r.code === 0 ? { kind: 'same-step', command: name } : { kind: 'refused', command: name, error: errorLine(r.stderr) ?? errorLine(r.stdout), code: r.code };
          const { n, decision } = fail(id, step, name);
          if (decision === 'block') return void await blockFor(name, failure);
          log('retry', { job: id, who: name, failures: n, detail: line(failureText(failure)) });
        }
        step = next;
        continue;
      }
      const tasks: unknown[] = Array.isArray(step.tasks) ? step.tasks : [];
      if (!tasks.length) {
        const who = `the ${String(step.stage)} step`;
        const { n, decision } = fail(id, step, who);
        if (decision === 'block') return void await blockFor(who, { kind: 'no-tasks' });
        log('retry', { job: id, who, failures: n, detail: failureText({ kind: 'no-tasks' }) });
      } else {
        const at = step;
        await Promise.all(tasks.map((t) => runTask(at, t)));
      }
      if (blockTaken) return;
      if (modelRefused) return void refuse(id, step.stage, modelRefused);
      step = await readStep(id);
    }
  }

  // ------------------------------------------------ the run
  const live = new Set<Promise<void>>();
  const startWorker = (id: string): void => {
    const p: Promise<void> = worker(id).catch((e: unknown) => stop('internal', dig(e, 'message') ?? String(e))).finally(() => live.delete(p));
    live.add(p);
  };
  try {
    // Every CLI the run may start answers its version command first, so a missing one stops the run before any job.
    if (!halted) openStageClis();
    for (const cli of clis.values()) {
      if (halted) break;
      const inv = cli.adapter.version();
      const proc = await startCli(inv, versionTimeoutMs);
      if (!proc || halted) break;
      if ('failed' in proc) stop('cli-error', spawnErrorDetail(inv.file, proc.error, process.platform));
      else if (proc.timedOut) stop('cli-error', `the CLI "${inv.file}" version command timed out`);
      else if (proc.code !== 0) stop('cli-error', `the CLI "${inv.file}" version command exited ${String(proc.code)}`);
      else cli.version = cli.adapter.readVersion(proc.stdout);
    }
    cliVersion = clis.get(cliKey(runner))?.version ?? null;
    let only = options.only ?? null;
    if (!halted && options.issue !== undefined && options.issue !== null) {
      const r = await jobCall(['create', String(options.issue)]);
      if (r && r.code !== 0) stop('job-script', scriptDetail('create', r));
      else if (r) {
        const id = /^\[([^\]\s]+)\] stage=/m.exec(r.stdout)?.[1];
        if (id) only = id;
        else stop('job-script', 'create printed no job id');
      }
    }
    if (halted) { /* stopped before any job */ } else if (only !== null) startWorker(only);
    else {
      const seen = new Set<string>();
      const tried = new Set<unknown>();
      for (;;) {
        const q = await readJson(['queue']);
        if (!q) break;
        let fresh = false;
        const runningJobs: unknown[] = Array.isArray(q.running) ? q.running : [];
        for (const entry of runningJobs) {
          if (isPlain(entry) && typeof entry.id === 'string' && !seen.has(entry.id)) { seen.add(entry.id); fresh = true; startWorker(entry.id); }
        }
        const startNow: unknown[] = Array.isArray(q.startNow) ? q.startNow : [];
        const entry = startNow.find((e) => !tried.has(e));
        if (entry !== undefined) {
          tried.add(entry);
          const argv = startArgs(entry, SELF);
          if (!argv) log('skip', { who: 'queue', entry: line(String(entry)), why: 'not a create command the runner reads' });
          else {
            const r = await jobCall(argv);
            if (r && r.code !== 0) stop('job-script', scriptDetail('create', r));
          }
          if (halted) break;
          continue;
        }
        if (!live.size && !fresh) break;
        await Promise.race(live);
        if (halted) break;
      }
    }
    await Promise.all(live);
  } catch (e) {
    stop('internal', dig(e, 'message') ?? String(e));
    await Promise.all(live);
  } finally {
    await Promise.all(running);
    signal?.removeEventListener('abort', onAbort);
    force?.removeEventListener('abort', onForce);
    if (end.stopped) log('stop', { ...end.stopped });
    state.lastRun = { at: new Date().toISOString(), stopped: end.stopped };
    saveState();
    log('run-end', { cliVersion, ended: ended.length, blocked: blocked.length });
    released = true;
    closeSync(logFd);
    // A lock left behind names this run's pid, which the next run finds dead and removes.
    if (runnerLockState(readRunnerLock(root), (pid: unknown) => pid === process.pid).state === 'held') {
      try { unlinkSync(lockFile); } catch { /* left for the next run */ }
    }
  }
  return { ended, blocked, stopped: end.stopped, log: `.factory/runs/${logName}` };
}
