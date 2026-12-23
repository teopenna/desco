// Part of the job program (factory/cli/job.mts): the gate run on the worktree's HEAD (runGate) and the checks it reads (#582).
// What the run decides is a set of pure functions in factory/lib/core/commands/gate-run.mts, gate-checks.mts and gate-file.mts
// (#588): runGate reads git and the job folder, runs the checks, and applies each phase's decision in the order it gives.
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CITATION_LIMITS,
  COMMIT_LOG_FORMAT,
  DUPLICATION_LIMITS,
  attributionExemptHead,
  attributionListFailed,
  checkBuildNote,
  checkSpecCriteria,
  commitRecords,
  decideAttribution,
  decideGateAcceptance,
  decideGateCheckNext,
  decideGateCheckSections,
  decideGateChecks,
  decideGateFile,
  decideGateMutation,
  decideGateReads,
  decideGateRegression,
  decideGateRules,
  decideGateRunResult,
  decideGateScans,
  gateCheckNoResult,
  gateLogUnwritten,
  recordsAttribution,
} from '../../lib/core.mts';
import {
  ROOT,
  git,
  gitRaw,
  gitTry,
  jobDir,
  readConfigAt,
  writeJobFile,
} from '../../lib/env.mts';
import { fileStat, jobFileExists, readJobFile, readTextFile } from '../../lib/job-files.mts';
import { readCheckRun, resolveChecks, runChecks, tail } from '../../lib/checks.mts';
import { dig } from '../../lib/core/values.mts';
import { cfg } from './session.mts';
import { worktreeOf } from './jobs.mts';
import { hasOrigin } from './git.mts';
import { acceptanceCheck, mutationCheck, regressionCheck } from './test-checks.mts';
import type { CommitRecord } from '../../lib/core/gate/index.mts';
import type { GateCheckRun, GateChecksRan, GateRunResult } from '../../lib/core/commands/index.mts';
import type { JobRecord } from './jobs.mts';

/**
 * The duplication check's input: the text of each of `paths` (the tracked source files decideGateReads named), read
 * from the worktree (the gate has found it clean and at the gated commit), each at most DUPLICATION_LIMITS.bytes; a file
 * it cannot read is left out. Writes nothing.
 */
function duplicationTexts(wt: string, paths: readonly string[]): Record<string, string> {
  const out: Record<string, string> = Object.create(null);
  for (const path of paths) {
    const full = join(wt, path);
    const st = fileStat(full);
    if (!st.ok || !(st.size <= DUPLICATION_LIMITS.bytes)) continue;
    const r = readTextFile(full);
    if (r.ok) out[path] = r.text;
  }
  return out;
}

/**
 * Each of `paths` (the changed dependency manifests) as text at the gated commit, for scanDiff's dependency rules. Read
 * with gitRaw, so leading blank lines keep their line numbers. A path git cannot show (deleted, a rename's old side) is left out.
 */
function manifestTexts(wt: string, paths: readonly string[]): Record<string, string> {
  const out: Record<string, string> = Object.create(null);
  for (const path of paths) {
    const r = gitRaw(['show', `HEAD:${path}`], wt);
    if (r.ok) out[path] = r.out;
  }
  return out;
}

/**
 * The text at `sha` of each path a document cites (citationBlobPaths), read in `cwd`: an Object.create(null) map. A path
 * git cannot show, or whose blob is over CITATION_LIMITS.bytes, is left out, so its citations are not judged.
 */
export function citedBlobs(sha: string, paths: readonly string[], cwd: string): Record<string, string> {
  const out: Record<string, string> = Object.create(null);
  for (const path of paths) {
    const size = gitRaw(['cat-file', '-s', `${sha}:${path}`], cwd);
    if (!size.ok || !(Number(size.out.trim()) <= CITATION_LIMITS.bytes)) continue;
    const blob = gitRaw(['cat-file', 'blob', `${sha}:${path}`], cwd);
    if (blob.ok) out[path] = blob.out;
  }
  return out;
}

/** The branch's diff against job.baseRef at HEAD, its --name-status diff and its tracked files, read in the worktree with the gate's pinned flags. Writes nothing. */
export function branchView(job: JobRecord) {
  const wt = worktreeOf(job);
  const pinned = ['--no-color', '--no-ext-diff', '-M'];
  // Trimmed by gitTry: read for findings and anchor names only, never for line positions (L11).
  const diff = gitTry(['diff', ...pinned, '--src-prefix=a/', '--dst-prefix=b/', '--diff-algorithm=myers', `${job.baseRef}...HEAD`], wt).out;
  const nameStatus = gitTry(['diff', ...pinned, '--name-status', `${job.baseRef}...HEAD`], wt).out;
  const tracked = git(['ls-files', '-z'], wt).split('\0').filter(Boolean);
  return { diff, nameStatus, tracked };
}

/** A job file's text, or null when the job folder has no such file. */
const jobText = (job: JobRecord, name: string): string | null => (jobFileExists(job.id, name) ? readJobFile(job.id, name) : null);

/** checkBuildNote over spec.md and build-<job.round>.md in the job folder, with view's diff and tracked files, and spec.md's text (null when missing). Writes nothing. */
export function noteEvidence(job: JobRecord, { diff, tracked }: { diff: string; tracked: string[] }) {
  const note = `build-${job.round}.md`;
  const spec = jobText(job, 'spec.md');
  const noteText = jobText(job, note);
  const evidence = checkBuildNote({ spec, note: noteText, files: tracked, round: job.round, diff }, cfg);
  return { note, noteText, spec, specProblem: checkSpecCriteria(spec), evidence };
}

/** Has the job a record of where its attribution check starts? A job from before the check has none. */
export const hasAttribution = (job: JobRecord) => recordsAttribution(job);

/** A job without that record starts it at its worktree HEAD: every commit already on the branch is exempt. */
export function adoptAttribution(job: JobRecord) {
  // HEAD is read only for a job that has no record yet.
  if (!recordsAttribution(job)) job.attribution = { exemptHead: git(['rev-parse', 'HEAD'], worktreeOf(job)) };
}

/**
 * decideAttribution over the commits the job added up to `head` (past `attribution.exemptHead`, which must be a full
 * sha), as git reads their trailers. Throws when git cannot list them.
 */
export function readAttribution(job: JobRecord, head = 'HEAD') {
  const exemptHead = attributionExemptHead(job);
  const list = (...refs: string[]): CommitRecord[] => {
    const r = gitRaw(['log', '-z', `--format=${COMMIT_LOG_FORMAT}`, ...refs, `^${job.baseRef}`], worktreeOf(job));
    if (!r.ok) throw new Error(attributionListFailed(tail(r.err, 5)));
    return commitRecords(r.out);
  };
  return decideAttribution({
    jobId: job.id,
    commits: exemptHead ? list(head, `^${exemptHead}`) : list(head),
    exempt: exemptHead ? list(exemptHead) : [],
  });
}

/** Writes the gate's job file `name`; one that cannot be written throws a message that names no local path. */
function writeGateFile(job: JobRecord, name: string, content: string): void {
  try { writeJobFile(job, name, content); }
  catch (e) { throw new Error(gateLogUnwritten(name, dig(e, 'code'))); }
}

/**
 * The whole gate on the worktree's HEAD, written to `file`. No transition and no accounting: the caller decides.
 * `base` names the sha a base check merged in; without it, the gate records where `job.baseRef` is after the fetch.
 * `sections` go first among the gate file's sections.
 * It also returns `runClaims`: unbackedRunClaims of build-<round>.md against this run's checks (record.checks, [] when
 * none is configured), or [] when the gate stopped before its checks.
 * It also returns `citations`: contradictedCitations of build-<round>.md against the branch diff and the cited files' text
 * at the gated commit, or [] when the gate stopped before its checks.
 * It also checks the commits the job added for this job's trailers (decideAttribution), after the checks, and returns the offending shas in failure.attribution.
 * For a bug job that reaches its checks it also runs the regression check (regressionPlan, decideRegressionTest) and returns record.regression.
 * After the build note check it runs the function-contract check (contractFindings) under main's config; its findings block and count in failure.findings.
 */
export function runGate(job: JobRecord, file: string, title: string, { intro = '', base, sections: first = [] }: { intro?: string; base?: string; sections?: readonly string[] } = {}): GateRunResult {
  const wt = worktreeOf(job);
  const dir = jobDir(job.id);
  const dirty = git(['status', '--porcelain'], wt);
  const ahead = Number(gitTry(['rev-list', '--count', `${job.baseRef}..HEAD`], wt).out || 0);
  // Only a checkout with an origin can fetch the base.
  if (hasOrigin()) gitTry(['fetch', 'origin', job.base]);
  // The base's sha is read only when the caller did not name the one it merged.
  const baseSha = base || git(['rev-parse', '--verify', job.baseRef], wt);
  const mt = gitTry(['merge-tree', '--write-tree', 'HEAD', job.baseRef], wt);
  // Read before the checks run: the file names the commit they ran on, even if a check commits.
  const gated = git(['rev-parse', 'HEAD'], wt);
  const view = branchView(job);
  const reads = decideGateReads(view, { dirty, cfg });
  const specText = jobText(job, 'spec.md');
  const manifests = manifestTexts(wt, reads.manifests);
  const branch = readConfigAt(wt);
  const mainChecks = resolveChecks(wt, cfg);
  const pr = jobText(job, 'pr.md');
  const note = noteEvidence(job, view);
  const contractSources = citedBlobs(gated, reads.contractSources, wt);
  const contractTests = citedBlobs(gated, reads.contractTests, wt);
  const strictFiles = citedBlobs(gated, reads.strictSettings, wt);
  const duplication = reads.duplication && duplicationTexts(wt, reads.duplication);
  const scans = decideGateScans(job, {
    first, dirty, dirtyTail: tail(dirty, 30), ahead, mergeTreeCode: mt.code, view, specText, manifests, branch, mainChecks, pr, dir, note,
    contractSources, contractTests, strictFiles, duplication, cfg,
  });
  let draft = scans.draft;
  let ran: GateChecksRan | null = null;
  let regression: ReturnType<typeof regressionCheck> | null = null;
  if (scans.next === 'checks') {
    const builderRun = readCheckRun(wt);
    const results: GateCheckRun[] = [];
    const input = { mainChecks, ownChecks: scans.own.checks, results, builderRun, gated };
    for (let step = decideGateCheckNext(input); step.kind === 'run'; step = decideGateCheckNext(input)) {
      // A check the builder's own run already passed on this commit is taken from that record instead of run again.
      const result = step.reused ?? runChecks(wt, cfg, { set: step.set, checks: [step.check] }).results[0];
      if (result === undefined) throw new Error(gateCheckNoResult(step.check.cmd));
      results.push(result);
    }
    ran = decideGateChecks(draft, { ...input, stem: file.replace(/\.md$/, '') });
    // Every failed check's full output goes to a log in the job folder before the gate file names it.
    for (const log of ran.logs) writeGateFile(job, log.name, log.content);
    draft = decideGateCheckSections(ran, ran.logs.map((log) => join(dir, log.name)));
    // The regression check runs whether or not a check failed, so the builder sees every failure in one round.
    regression = regressionCheck(job, { gated, baseSha, nameStatus: view.nameStatus, stem: file.replace(/\.md$/, '') });
    draft = decideGateRegression(draft, regression);
  }
  const rules = decideGateRules(draft, { scans, ran, note, cfg });
  // The acceptance tests (#488) run whenever the checks ran, so the builder sees every failure in one round.
  const acceptance = rules.next === 'acceptance' ? acceptanceCheck(job, { noteText: note.noteText, stem: file.replace(/\.md$/, '') }) : null;
  const afterAcceptance = decideGateAcceptance(rules.draft, { ran: ran !== null, acceptance });
  // The mutation check (#487) runs only when everything above passed: a mutant of code that already fails proves nothing.
  const mutation = afterAcceptance.next === 'mutation' ? mutationCheck(job, { diff: view.diff, nameStatus: view.nameStatus }) : null;
  draft = decideGateMutation(afterAcceptance.draft, mutation);
  const attribution = readAttribution(job, gated);
  const facts = { title, intro, baseSha, gated, scans, ran, regression, rules, acceptance, mutation, attribution, note, view };
  const gate = decideGateFile(job, draft, facts);
  writeJobFile(job, file, gate.file);
  writeGateFile(job, gate.evidence.name, gate.evidence.content);
  const blobs = gate.citationPaths && citedBlobs(gated, gate.citationPaths, wt);
  return decideGateRunResult({ ...facts, gate, roots: [wt, ROOT, tmpdir()], dirtyLines: dirty ? dirty.split(/\r?\n/) : [], ahead, mergeTreeCode: mt.code, pr, blobs });
}

/** What runGate gives: whether the gate passed, its problems and record, and what the gate command and the base check read of it. */
export type GateOutcome = ReturnType<typeof runGate>;
