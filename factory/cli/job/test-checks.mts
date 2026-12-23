// Part of the job program (factory/cli/job.mts): the gate's regression, mutation and acceptance checks (#582). What
// each decides is a pure function in factory/lib/core/ (regression.mts, mutation.mts, acceptance.mts and
// commands/gate-checks.mts, #588); the functions here run the commands, lay files over the worktree and put them back,
// and write the logs the decisions name.
import { createHash } from 'node:crypto';
import { dirname, join, resolve, sep } from 'node:path';
import {
  acceptanceDisputes,
  acceptanceFileState,
  acceptanceLayOver,
  acceptanceLogName,
  acceptancePlan,
  decideAcceptance,
  decideMutants,
  decideRegressionCheck,
  decideRegressionRuns,
  gateLogUnwritten,
  mutantEdit,
  mutantOutcome,
  mutantTimeLimit,
  mutationPlan,
  readTestResults,
  regressionLayFailed,
  regressionPlan,
  regressionSections,
  renderCheckOutput,
} from '../../lib/core.mts';
import {
  ROOT,
  git,
  gitBytes,
  gitTry,
  jobDir,
  sh,
  shWithin,
  writeJobFile,
} from '../../lib/env.mts';
import { jobFilePath, linkStat, makeDir, readFileBytes, regularFileBytes, removeFile, removeTree, writeFileBytes, writeTextFile } from '../../lib/job-files.mts';
import { detectSetup, readReports } from '../../lib/checks.mts';
import { dig } from '../../lib/core/values.mts';
import { cfg } from './session.mts';
import { worktreeOf } from './jobs.mts';
import type { RegressionPlan } from '../../lib/core/regression.mts';
import type { RegressionRunFacts, RegressionSetupFailed } from '../../lib/core/commands/index.mts';
import type { JobRecord } from './jobs.mts';

/** Removes the regression check's base worktree at `path`, and prunes. Never throws: a folder left behind is removed by the next run. */
function removeRegressionBase(path: string): void {
  try { gitTry(['worktree', 'remove', '--force', path]); } catch { /* the next step removes the folder */ }
  try { removeTree(path); } catch { /* left for the next run's removal */ }
  try { gitTry(['worktree', 'prune']); } catch { /* the next run prunes again */ }
}

/**
 * The regression check's run on the base code: a detached worktree at `mergeBase`, beside the job's, with the plan's
 * test files from the `gated` commit laid over it and the project's setup run, then `plan.cmd` in it. Returns the run
 * (`{ code, out, ms }`) or `{ setupFailed: { cmd, code } }`. The worktree is removed on every path; a git error throws
 * as git throws it, and a file that cannot be written throws a message that names no local path.
 */
function regressionBase(job: JobRecord, mergeBase: string, gated: string, plan: RegressionPlan): RegressionRunFacts | RegressionSetupFailed {
  const path = resolve(ROOT, cfg.worktreeDir, `${job.id}.base`);
  removeRegressionBase(path);
  git(['worktree', 'add', '--detach', path, mergeBase]);
  try {
    for (const file of plan.files) {
      const bytes = gitBytes(['cat-file', 'blob', `${gated}:${file}`], worktreeOf(job));
      try {
        makeDir(dirname(join(path, file)));
        writeFileBytes(join(path, file), bytes);
      } catch (e) {
        throw new Error(regressionLayFailed(job, mergeBase, dig(e, 'code')));
      }
    }
    for (const cmd of cfg.setup === null ? detectSetup(path) : cfg.setup) {
      const r = sh(cmd, path);
      if (r.code !== 0) return { setupFailed: { cmd, code: r.code } };
    }
    return regressionRun(plan.cmd ?? '', path);
  } finally {
    removeRegressionBase(path);
  }
}

/** One run of the regression command in `dir`, with the per-test results read from its output or its `regression.results` reports. */
function regressionRun(cmd: string, dir: string | undefined): RegressionRunFacts {
  const started = Date.now();
  const run = sh(cmd, dir);
  return { ...run, perTest: readTestResults({ out: run.out, ...readReports(String(dir), dig(cfg, 'regression', 'results'), started) }) };
}

/** Writes the gate's log `name` in the job folder; one that cannot be written throws a message that names no local path. */
function writeLog(job: JobRecord, name: string, content: string): void {
  try { writeJobFile(job, name, content); }
  catch (e) { throw new Error(gateLogUnwritten(name, dig(e, 'code'))); }
}

/**
 * The regression check of a gate that reached its checks, with main's config: regressionPlan, the run on the branch,
 * then, when it passes, the run on the base code (regressionBase), and decideRegressionTest. A failing run's output goes
 * to `<stem>-regression-<side>.log` in the job folder. Returns the decision, its gate file sections and `record`, the
 * gate record's `regression` entry (null for a job that is not a bug).
 */
export function regressionCheck(job: JobRecord, { gated, baseSha, nameStatus, stem }: { gated: string; baseSha: string; nameStatus: unknown; stem: string }) {
  const plan = regressionPlan({ type: job.type, nameStatus }, cfg);
  let mergeBase: string | null = null;
  let branchRun: RegressionRunFacts | null = null;
  let baseRun: RegressionRunFacts | RegressionSetupFailed | null = null;
  if (decideRegressionRuns(plan, null) === 'branch') branchRun = regressionRun(plan.cmd ?? '', worktreeOf(job));
  if (decideRegressionRuns(plan, branchRun) === 'base') {
    mergeBase = git(['merge-base', gated, baseSha], worktreeOf(job));
    baseRun = regressionBase(job, mergeBase, gated, plan);
  }
  const roots = [job.worktree, resolve(ROOT, cfg.worktreeDir, `${job.id}.base`)];
  const outcome = decideRegressionCheck(job, { plan, branchRun, mergeBase, baseRun, baseSha, roots, stem });
  if (outcome.log) writeLog(job, outcome.log.name, outcome.log.content);
  const sections = regressionSections(outcome, outcome.log && jobFilePath(job.id, outcome.log.name));
  return { decision: outcome.decision, sections, record: outcome.record, files: outcome.files };
}

/**
 * The mutation check of a gate whose checks passed (#487): mutationPlan, one unmutated run of the test files, then each
 * mutant written into its file, run, and the file put back byte for byte (in a finally, so a crash cannot leave a mutant
 * behind). A mutant whose file is not a regular file inside the worktree, or no longer holds the line, is stale. A run
 * over its time limit (ten times the unmutated run, at least 30 seconds) counts as caught. Returns decideMutants' result.
 */
export function mutationCheck(job: JobRecord, { diff, nameStatus }: { diff: unknown; nameStatus: unknown }) {
  const plan = mutationPlan({ risk: job.risk, diff, nameStatus }, cfg);
  if (plan.rule !== 'run') return decideMutants({ plan });
  const wt = resolve(worktreeOf(job));
  const first = sh(plan.cmd ?? '', wt);
  if (first.code !== 0) return decideMutants({ plan, baseline: first.code });
  const limit = mutantTimeLimit(first.ms);
  const results = plan.mutants.map((m) => {
    const path = resolve(wt, m.file);
    // A file outside the worktree is never read.
    const original = path.startsWith(wt + sep) ? regularFileBytes(path) : null;
    const edit = mutantEdit(original && original.toString('utf8'), m);
    if (edit.kind === 'stale' || original === null) return { outcome: 'stale' };
    try {
      writeTextFile(path, edit.text);
      return { outcome: mutantOutcome(shWithin(plan.cmd ?? '', wt, limit).code) };
    } finally {
      writeFileBytes(path, original);
    }
  });
  return decideMutants({ plan, baseline: 0, results });
}

/** What lstat says is at an acceptance file's place: a regular file, something else, nothing, or an error. */
function layOverStat(path: string): 'file' | 'other' | 'missing' | 'error' {
  const st = linkStat(path);
  if (!st.ok) return st.code === 'ENOENT' ? 'missing' : 'error';
  return st.file ? 'file' : 'other';
}

/**
 * The acceptance check of a gate that reached its checks (#488), for a job whose plan has acceptance tests and whose
 * tests were accepted: acceptancePlan, then each file's bytes read from the job folder and compared with the hash
 * `acceptance-done` recorded, laid over the worktree, run, and taken away again (in a finally, so a crash cannot leave
 * one behind). A path that is not inside the worktree, or is there as something other than a regular file it can put
 * back, is not laid over and its run counts as not run. A failing run's output goes to `<stem>-acceptance-<n>.log`.
 * Returns decideAcceptance's result plus `logs`, the gate file sections showing failing output.
 */
export function acceptanceCheck(job: JobRecord, { noteText, stem }: { noteText: unknown; stem: string }) {
  const off = { ...decideAcceptance(null), logs: [] };
  const acceptedFiles = dig(job.acceptance, 'files');
  if (dig(job.plan, 'acceptance') !== true || !Array.isArray(acceptedFiles)) return off;
  const plan = acceptancePlan(acceptedFiles, cfg);
  if (plan.rule !== 'run') return { ...decideAcceptance({ plan }), logs: [] };
  const wt = resolve(worktreeOf(job));
  const states: Record<string, string> = {};
  const bytes: Record<string, Buffer> = {};
  for (const f of acceptedFiles) {
    let b: Buffer | null = null;
    try { b = readFileBytes(join(jobDir(job.id), ACCEPTANCE_DIR, f)); bytes[f] = b; } catch { /* missing */ }
    states[f] = acceptanceFileState(b && sha256(b), dig(job.acceptance, 'hashes', f));
  }
  const logs: string[] = [];
  const results = plan.runs.map((run, i) => {
    const laid: { path: string; original: Buffer | null }[] = [];
    try {
      for (const f of run.files) {
        const path = resolve(wt, f);
        const laidBytes = bytes[f];
        const inside = path.startsWith(wt + sep);
        // Nothing is asked of a path outside the worktree, nor of one without bytes to lay.
        const stat = inside && laidBytes ? layOverStat(path) : 'error';
        const how = acceptanceLayOver({ inside, bytes: Boolean(laidBytes), stat });
        if (how === 'refuse' || !laidBytes) return { error: 'not laid over' };
        let original: Buffer | null = null;
        if (how === 'replace') {
          try { original = readFileBytes(path); } catch (e) { if (dig(e, 'code') !== 'ENOENT') return { error: 'not laid over' }; }
        }
        makeDir(dirname(path));
        laid.push({ path, original });
        writeFileBytes(path, laidBytes);
      }
      const r = sh(run.cmd ?? '', wt);
      if (r.code !== 0) {
        const name = acceptanceLogName(stem, i + 1);
        try { writeJobFile(job, name, String(r.out ?? '')); logs.push(renderCheckOutput({ cmd: run.cmd, out: String(r.out ?? '') }, jobFilePath(job.id, name))); }
        catch { /* the verdict still stands without its log */ }
      }
      return { code: r.code };
    } finally {
      for (const { path, original } of laid.reverse()) {
        try { if (original === null) removeFile(path); else writeFileBytes(path, original); } catch { /* the uncommitted check of the next gate shows it */ }
      }
    }
  });
  return { ...decideAcceptance({ plan, results, disputed: acceptanceDisputes(noteText), files: states }), logs };
}

export const ACCEPTANCE_DIR = 'acceptance';

export const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
