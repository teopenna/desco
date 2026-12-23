// Part of the job program (factory/cli/job.mts): the backlog planner and the plan command (#385) (#582).
import { dirname, join, relative } from 'node:path';
import {
  LINE_BREAKERS,
  decideOpenRun,
  decidePlanApplyClose,
  decidePlanApplyPick,
  decidePlanApplyStart,
  decidePlanCommand,
  decidePlanLocked,
  decidePlanRun,
  decidePlanRuns,
  decidePlanStart,
  decidePlannerQueueOffer,
  decidePlannerQueueRuns,
  decidePlannerQueueStart,
  decideRankingStat,
  decideRankingText,
  planLockFailure,
  planRunIds,
  plannerChoice,
} from '../../lib/core.mts';
import {
  ROOT,
  errorCode,
} from '../../lib/env.mts';
import {
  createFile,
  fileStat,
  folderEntries,
  makeDir,
  makeFolder,
  pathExists,
  readTextFile,
  removePath,
  renamePath,
  writeTextFile,
} from '../../lib/job-files.mts';
import { HostError } from '../../lib/hosts.mts';
import { dig } from '../../lib/core/values.mts';
import { cfg, fail, say, tracker } from './session.mts';
import { listJobs } from './jobs.mts';
import { comment, hostText, localRoots } from './host-text.mts';
import { NEXT_CTX } from './next.mts';
import { startJob } from './create.mts';
import type { PlanRuns, PlannerChoice, RankingFile, TicketsRead } from '../../lib/core/commands/index.mts';
import type { PlanRun } from '../../lib/core/planner.mts';
import type { Args } from './args.mts';
import type { ListedJob } from './jobs.mts';

// ---------------------------------------------------------------- the backlog planner (#385)

// Planning runs live in .factory/plans/P<n>/ (uncommitted): plan.json (written only here), backlog.md, the agent's
// ranking.json and plan.md. plan.lock keeps two plan commands apart, and a run's apply.lock two plan apply commands.
const PLANS_DIR = join(ROOT, '.factory', 'plans');
const runDir = (id: string): string => join(PLANS_DIR, id);
const shownPath = (path: string): string => relative(ROOT, path).replaceAll('\\', '/');
const readTextOrNull = (file: string): string | null => { const r = readTextFile(file); return r.ok ? r.text : null; };
/** How a planner message names a run's hand-off: the job script and the config. */
const HANDOFF = { ctx: NEXT_CTX, cfg };

/** A tracker error the planner prints or stores: one line, local folders blanked, at most 300 code units. */
function trackerError(e: unknown): string {
  const text = e instanceof HostError ? e.err : dig(e, 'message') ?? e;
  return hostText(null, String(text).replace(LINE_BREAKERS, ' ')).slice(0, 300);
}

/** The open issues, or the one-line error reading them failed with: any error, not only a host's. */
function readOpenTickets(): TicketsRead {
  try { return { ok: true, value: tracker.openTickets() }; } catch (e) { return { ok: false, err: trackerError(e) }; }
}

/**
 * The planning runs (decidePlanRuns of each run folder's apply.lock and plan.json). A missing .factory/plans, or one
 * that is not a folder, holds no runs; any other read error is thrown.
 */
function planRuns(): PlanRuns {
  let entries: { name: string; directory: boolean }[] = [];
  try {
    entries = folderEntries(PLANS_DIR);
  } catch (e) {
    const code = dig(e, 'code');
    if (code !== 'ENOENT' && code !== 'ENOTDIR') throw e;
  }
  return decidePlanRuns(planRunIds(entries).map((id) => ({ id, applyLock: pathExists(join(runDir(id), 'apply.lock')), planText: readTextOrNull(join(runDir(id), 'plan.json')) })));
}

/** The planning runs, or the code reading them failed with. */
function tryPlanRuns(): { ok: true; value: PlanRuns } | { ok: false; code: string } {
  try { return { ok: true, value: planRuns() }; } catch (e) { return { ok: false, code: errorCode(e) }; }
}

function writePlanRun(dir: string, record: PlanRun): void {
  const tmp = join(dir, `plan.json.${process.pid}.tmp`);
  writeTextFile(tmp, `${JSON.stringify(record, null, 2)}\n`);
  renamePath(tmp, join(dir, 'plan.json'));
}

/** The agent's ranking.json in `dir`, read only when decideRankingStat says to. */
function readRankingFile(dir: string): RankingFile {
  const file = join(dir, 'ranking.json');
  const st = fileStat(file);
  const d = decideRankingStat(st.ok ? { kind: 'found', file: st.file, size: st.size } : st.code === 'ENOENT' ? { kind: 'missing' } : { kind: 'unreadable' });
  if (d.kind !== 'read') return d;
  const read = readTextFile(file);
  return decideRankingText(read.ok ? read : { ok: false });
}

/**
 * Creates the lock file `path` (its folder first) and returns the function that removes it, or null when the lock is
 * already there. Any other failure ends the command with no lock left. An exit handler removes the lock if a fail
 * inside the command exits before its finally runs; a command killed by a signal leaves it for a person to delete.
 */
function holdLock(path: string): (() => void) | null {
  const cannot = (e: unknown): never => fail(planLockFailure(shownPath(path), errorCode(e)));
  try { makeDir(dirname(path)); } catch (e) { cannot(e); }
  try {
    if (!createFile(path, `${process.pid}\n`)) return null;
  } catch (e) {
    cannot(e);
  }
  const drop = () => removePath(path);
  process.once('exit', drop);
  return () => { process.removeListener('exit', drop); drop(); };
}

/** queue's `planner` key and `plannerProblems`. The open issues are read only when the queue is idle and no run is open; queue never fails on a planner read. */
export function plannerQueue(choice: PlannerChoice, jobs: readonly ListedJob[], idle: boolean): { key: unknown; problems: readonly string[] } {
  const start = decidePlannerQueueStart(choice);
  if (start.kind === 'done') return start.result;
  const facts = { trackerOn: tracker.enabled, idle, ...HANDOFF };
  const runs = tryPlanRuns();
  const d = decidePlannerQueueRuns(choice, { ...facts, runs });
  if (d.kind === 'done') return d.result;
  return decidePlannerQueueOffer(choice, d.runs, { ...facts, problems: d.problems, tickets: readOpenTickets(), jobs });
}

export const planCommand: (args: Args) => void = ({ _, flags }) => {
  const d = decidePlanCommand(_);
  if (d.kind === 'refuse') fail(d.message);
  if (d.kind === 'apply') return applyPlan(d.run, flags);
  return startPlan();
};

/** plan: opens a planning run (backlog.md and plan.json in a new run folder), or shows the open one, or says why not. */
function startPlan(): void {
  const choice = plannerChoice(cfg);
  const lock = join(PLANS_DIR, 'plan.lock');
  // The runs are read only with the planner on (decidePlanStart says so); off, nothing is read.
  const start = decidePlanStart(choice, { runs: choice.planner.enabled ? tryPlanRuns() : null, trackerOn: tracker.enabled, lockShown: shownPath(lock) });
  if (start.kind === 'refuse') fail(start.message);
  for (const line of start.lines) say(line);
  if (start.kind === 'stop') return;
  const release = holdLock(lock);
  if (!release) fail(start.busy);
  try {
    const runs = planRuns();
    const locked = decidePlanLocked(runs, HANDOFF);
    if (locked.kind === 'throw') throw new Error(locked.message);
    if (locked.kind === 'say') return say(locked.message);
    const tickets = readOpenTickets();
    // The jobs are read only when the open issues were: a failed read stops before them.
    const run = decidePlanRun(choice, runs, { ...HANDOFF, tickets, jobs: tickets.ok ? listJobs() : [], createdAt: new Date().toISOString() });
    if (run.kind === 'throw') throw new Error(run.message);
    if (run.kind === 'say') return say(run.message);
    // The run folder appears whole: built under a temporary name, then renamed.
    const tmp = join(PLANS_DIR, `${run.id}.tmp`);
    removePath(tmp, true);
    makeFolder(tmp);
    writePlanRun(tmp, run.record);
    writeTextFile(join(tmp, 'backlog.md'), run.backlog);
    try {
      renamePath(tmp, runDir(run.id));
    } catch {
      removePath(tmp, true);
      throw new Error(run.exists);
    }
    return say(run.message);
  } finally {
    release();
  }
}

/**
 * plan apply <run>: code picks from the agent's ranking among the run's candidates that are still eligible, closes the
 * run, creates the pick's job (waiting for a person unless planner.autoPick), comments on the issue and labels it.
 */
function applyPlan(id: string, flags: Args['flags']): void {
  const dir = runDir(id);
  const lock = join(dir, 'apply.lock');
  const choice = plannerChoice(cfg);
  const start = decidePlanApplyStart(id, { planText: readTextOrNull(join(dir, 'plan.json')), choice, trackerOn: tracker.enabled, lockShown: shownPath(lock) });
  if (start.kind === 'throw') throw new Error(start.message);
  if (start.kind === 'refuse') fail(start.message);
  const release = holdLock(lock);
  if (!release) fail(start.busy);
  try {
    const open = decideOpenRun(id, readTextOrNull(join(dir, 'plan.json')));
    if (open.kind === 'throw') throw new Error(open.message);
    const tickets = readOpenTickets();
    // The ranking, the local roots and the jobs are read only when the open issues were, in this order.
    const ranking: RankingFile = tickets.ok ? readRankingFile(dir) : { kind: 'text', text: null };
    const roots = tickets.ok ? localRoots() : [];
    const jobs = tickets.ok ? listJobs() : [];
    const closed = decidePlanApplyClose(open.run, { id, tickets, ranking, roots, jobs, choice, label: cfg.label, appliedAt: new Date().toISOString() });
    writeTextFile(join(dir, 'plan.md'), closed.plan);
    removePath(join(dir, 'backlog.md'));
    writePlanRun(dir, closed.record);
    if (closed.message !== null) say(closed.message);
    if (closed.pick === null) return;
    const picked = decidePlanApplyPick(id, closed.pick.order, { decision: closed.decision, tickets: closed.pick.tickets, autoPick: choice.planner.autoPick, noSetup: flags['no-setup'], at: new Date().toISOString(), cfg });
    say(picked.message);
    if (picked.then.kind === 'missing') throw new TypeError(picked.then.message);
    const job = startJob(picked.then.start);
    writePlanRun(dir, { ...closed.record, job: job.id });
    comment(job, picked.then.comment);
    tracker.addLabel(picked.then.label.issue, picked.then.label.label);
  } finally {
    release();
  }
}
