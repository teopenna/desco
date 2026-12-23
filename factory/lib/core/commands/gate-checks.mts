// Part of factory/lib/core.mts, split by area: the commands area (#588), what the gate decides about the checks it
// runs (runGate in factory/cli/job/gate-run.mts) and about its regression, mutation and acceptance checks
// (factory/cli/job/test-checks.mts): which check runs next, what the checks add to the gate file and which logs they
// write, and what each test check records and writes. Each check runs between two decisions, so they come in steps.
// The policy is the core's (decideReplacement, reusableCheckRun, decideRegressionTest, decideMutants,
// decideAcceptance); these say what follows from their answers. Callers import from core.mts.
import { checkLogNames, decideRegressionTest, renderCheck, renderCheckOutput, renderCheckPace, reusableCheckRun } from '../gate/index.mts';
import { decideReplacement } from '../routing/index.mts';
import { mutatedLine } from '../mutation.mts';
import { readTestResults } from '../results.mts';
import { dig } from '../values.mts';
import type { RegressionVerdict } from '../gate/index.mts';
import type { BranchCheck, ReplacementDecision } from '../routing/index.mts';
import type { RegressionPlan } from '../regression.mts';
import type { Mutant, MutantOutcome } from '../mutation.mts';
import type { TestResults } from '../results.mts';
import type { CommandJob, JobFileWrite } from './feedback.mts';
import type { GateCheckSpec, GateDraft } from './gate-run.mts';

/** One check's run as the gate keeps it: run here (runChecks), or taken from the builder's own passing run (reusableCheckRun). */
export interface GateCheckRun {
  readonly name: string | undefined;
  readonly cmd: string;
  readonly set: string;
  readonly pass: boolean;
  readonly code: number;
  readonly ms: number;
  readonly out: string;
  readonly perTest: TestResults;
  readonly resultsConfigured: boolean;
  readonly baselineMs?: unknown;
  readonly reused?: true;
}

/** A main check a replacement stood in for, as the gate record lists it. */
export interface GateSkipped {
  readonly name: string | undefined;
  readonly cmd: string;
  readonly set: string;
  readonly rule: string;
  readonly replacedBy: string;
}

/** What the check steps read: main's checks, the branch's own, the runs so far in order, the builder's checks.mjs record and the gated commit. */
export interface GateCheckInput {
  readonly mainChecks: readonly GateCheckSpec[];
  readonly ownChecks: readonly BranchCheck[];
  readonly results: readonly GateCheckRun[];
  readonly builderRun: unknown;
  readonly gated: string;
}

/** The next check to run, with the builder's own passing run of it when that can stand in (then nothing runs), or the end of the checks. */
export type GateCheckStep =
  | { readonly kind: 'run'; readonly set: 'main' | 'job'; readonly check: GateCheckSpec; readonly reused: GateCheckRun | null }
  | { readonly kind: 'done' };

/** The checks walked so far: main's that ran, the `## Checks` lines, the skipped main checks, each branch check's last run and each replacement's decision. */
interface Walk {
  readonly next: { readonly set: 'main' | 'job'; readonly check: GateCheckSpec } | null;
  readonly mainRan: GateCheckRun[];
  readonly listed: GateCheckRun[];
  readonly skipped: GateSkipped[];
  readonly ownRan: Map<number, GateCheckRun>;
  readonly decisions: Map<number, ReplacementDecision>;
}

/**
 * Walks the checks in the order the gate runs them over the runs so far: main's checks in main's order, a replacement
 * in its main check's place (main's runs too only when the replacement proves nothing, decideReplacement), and the
 * branch's added checks last. Stops at the first check without a run.
 */
function walk(input: GateCheckInput): Walk {
  const { mainChecks, ownChecks, results } = input;
  const w: Walk = { next: null, mainRan: [], listed: [], skipped: [], ownRan: new Map(), decisions: new Map() };
  let k = 0;
  const take = (): GateCheckRun | undefined => results[k++];
  const stop = (set: 'main' | 'job', check: GateCheckSpec): Walk => ({ ...w, next: { set, check } });
  for (const m of mainChecks) {
    const at = ownChecks.findIndex((c) => c.replaces && c.replaces.name === m?.name);
    const rep = ownChecks[at];
    if (rep) {
      const result = take();
      if (result === undefined) return stop('job', rep);
      w.ownRan.set(at, result);
      const decision = decideReplacement({ main: m, job: rep, result });
      w.decisions.set(at, decision);
      if (decision.skip) {
        w.listed.push(result);
        w.skipped.push({ name: m.name, cmd: m.cmd, set: 'main', rule: decision.rule, replacedBy: rep.cmd });
        continue;
      }
    }
    const result = take();
    if (result === undefined) return stop('main', m);
    w.mainRan.push(result);
    w.listed.push(result);
  }
  for (const [i, c] of ownChecks.entries()) {
    if (w.ownRan.has(i)) continue;
    const result = take();
    if (result === undefined) return stop('job', c);
    w.ownRan.set(i, result);
  }
  return w;
}

/**
 * Decides which check the gate runs next, given the runs so far: main's checks in main's order, a replacement in
 * its main check's place, the added checks last. A check the builder's own checks.mjs run already passed on this very
 * commit, with a clean tree, is taken from that record (reusableCheckRun) instead of run.
 */
export function decideGateCheckNext(input: GateCheckInput): GateCheckStep {
  const { next } = walk(input);
  if (!next) return { kind: 'done' };
  const reused = reusableCheckRun({ record: input.builderRun, head: input.gated, check: next.check });
  const run: GateCheckRun | null = reused && { name: next.check.name, ...reused, set: next.set, perTest: readTestResults({ out: reused.out }), resultsConfigured: false, ...(Object.hasOwn(next.check, 'baselineMs') && { baselineMs: next.check.baselineMs }) };
  return { kind: 'run', set: next.set, check: next.check, reused: run };
}

/** The checks once all have run: main's and the branch's, the lines and skips, the problems so far, and the logs of every failed check to write before the gate file names them. */
export interface GateChecksRan {
  readonly checks: { readonly results: readonly GateCheckRun[]; readonly pass: boolean; readonly none: boolean };
  readonly ownChecks: { readonly results: readonly GateCheckRun[]; readonly pass: boolean };
  readonly skipped: readonly GateSkipped[];
  readonly listed: readonly GateCheckRun[];
  readonly ownListed: readonly GateCheckRun[];
  readonly replaced: readonly string[];
  readonly failed: readonly GateCheckRun[];
  readonly listedFailed: number;
  readonly logs: readonly JobFileWrite[];
  readonly draft: GateDraft;
}

/**
 * Decides what the checks that ran add once all have run: main's failed checks as problems, and a log per failed
 * check, main's listed ones first, then the branch's (checkLogNames over `stem`, the gate file's name without .md),
 * each holding the check's full output.
 */
export function decideGateChecks(draft: GateDraft, input: GateCheckInput & { readonly stem: string }): GateChecksRan {
  const w = walk(input);
  const ranFor = (i: number): GateCheckRun[] => { const r = w.ownRan.get(i); return r === undefined ? [] : [r]; };
  const own = input.ownChecks;
  const ownResults = own.flatMap((_, i) => ranFor(i));
  // Under `## Checks (this job's config)`: the added checks and the replacements that did not stand in for main's.
  const ownListed = own.flatMap((_, i) => (w.decisions.get(i)?.skip ? [] : ranFor(i)));
  const problems = [...draft.problems, ...w.mainRan.filter((x) => !x.pass).map((r) => `Check \`${r.cmd}\` failed with exit code ${r.code}.`)];
  const listedFailed = w.listed.filter((x) => !x.pass);
  const failed = [...listedFailed, ...ownListed.filter((x) => !x.pass)];
  const names = checkLogNames(input.stem, failed);
  return {
    checks: { results: w.mainRan, pass: w.mainRan.every((r) => r.pass), none: input.mainChecks.length === 0 },
    ownChecks: { results: ownResults, pass: ownResults.every((r) => r.pass) },
    skipped: w.skipped,
    listed: w.listed,
    ownListed,
    replaced: own.flatMap((_, i) => { const d = w.decisions.get(i); return d ? [d.line] : []; }),
    failed,
    listedFailed: listedFailed.length,
    logs: failed.map((r, i) => ({ name: String(names[i]), content: String(r.out ?? '') })),
    draft: { problems, sections: draft.sections },
  };
}

/** Why a log of the gate cannot be written, naming no local path: the file and the error's code. */
export function gateLogUnwritten(name: string, code: unknown): string {
  return `Could not write ${name} in the job folder (${code || 'error'}).`;
}

/** Why a check gave no run: the runner returned no result for it. */
export const gateCheckNoResult = (cmd: string): string => `The check \`${cmd}\` gave no result.`;

/**
 * Decides the checks' sections once their logs are written (`paths`, one per log, where each was written): the
 * `## Checks` lines (or the warning that none is configured), main's failed outputs, the replacements, the branch's
 * own checks and their failed outputs, and the check timing, information only.
 */
export function decideGateCheckSections(ran: GateChecksRan, paths: readonly string[]): GateDraft {
  const sections = [...ran.draft.sections];
  const output = ran.failed.map((r, i) => renderCheckOutput(r, paths[i]));
  if (ran.checks.none) sections.push('## Checks\n\nWARNING: no checks are configured and none were detected. Add `checks` to factory/factory.config.json.');
  else sections.push(`## Checks\n\n${ran.listed.map(renderCheck).join('\n')}`);
  sections.push(...output.slice(0, ran.listedFailed));
  if (ran.replaced.length) sections.push(`## Checks replaced by this job's config\n\n${ran.replaced.join('\n')}`);
  if (ran.ownListed.length) sections.push(`## Checks (this job's config)\n\n${ran.ownListed.map(renderCheck).join('\n')}`, ...output.slice(ran.listedFailed));
  // Information only: a check that took over twice its baselineMs, or whose baselineMs is ignored. Never a problem.
  const pace = renderCheckPace([...ran.listed, ...ran.ownListed]);
  if (pace) sections.push(pace);
  return { problems: ran.draft.problems, sections };
}

/** Decides what the regression check adds to the gate file: its reason when it fails, then its sections. */
export function decideGateRegression(draft: GateDraft, regression: { readonly decision: RegressionVerdict; readonly sections: readonly string[] }): GateDraft {
  return {
    problems: regression.decision.pass ? draft.problems : [...draft.problems, regression.decision.reason ?? ''],
    sections: [...draft.sections, ...regression.sections],
  };
}

// ---------------------------------------------------------------- the regression check

/** One run of the regression command: its exit code, its output and how long it took. */
export interface RegressionRunFacts {
  readonly code: number;
  readonly out: string;
  readonly ms: number;
  readonly perTest: TestResults;
}

/** The regression check's base run when the project's setup failed. */
export interface RegressionSetupFailed {
  readonly setupFailed: { readonly cmd: string; readonly code: number };
}

/** What the regression check read: its plan, the branch run, the merge base and the base run (each null when it did not happen), and where the two checkouts are. */
export interface RegressionInput {
  readonly plan: RegressionPlan;
  readonly branchRun: RegressionRunFacts | null;
  readonly mergeBase: string | null;
  readonly baseRun: RegressionRunFacts | RegressionSetupFailed | null;
  readonly baseSha: string;
  readonly roots: readonly unknown[];
  readonly stem: string;
}

/** The regression check's outcome: decideRegressionTest's decision, its section, the failing run's log to write, its gate record entry and its test files. */
export interface RegressionOutcome {
  readonly decision: RegressionVerdict;
  readonly sections: readonly string[];
  readonly log: (JobFileWrite & { readonly cmd: string | null }) | null;
  readonly record: Record<string, unknown> | null;
  readonly files: readonly string[];
}

/** Decides from the plan whether the regression command runs on the branch, and after that run whether it runs on the base: only after a branch run that passed. */
export function decideRegressionRuns(plan: RegressionPlan, branchRun: { readonly code: number } | null): 'branch' | 'base' | 'none' {
  if (plan.rule !== 'run') return 'none';
  if (branchRun === null) return 'branch';
  return branchRun.code === 0 ? 'base' : 'none';
}

/**
 * Decides the regression check's outcome (decideRegressionTest over the two runs): its section, the log of the run
 * that failed it (`<stem>-regression-<side>.log`, the branch run for fails-on-branch and the base run for
 * passes-on-base), and the gate record's `regression` entry (null for a job that is not a bug).
 */
export function decideRegressionCheck(job: CommandJob & { readonly baseRef: string }, input: RegressionInput): RegressionOutcome {
  const { plan, branchRun, baseRun, mergeBase } = input;
  const decision = decideRegressionTest({ plan, branch: branchRun, base: baseRun, baseRef: job.baseRef, baseSha: mergeBase ?? input.baseSha, roots: input.roots });
  const sections = decision.section ? [decision.section] : [];
  const failed: [string, RegressionRunFacts | RegressionSetupFailed | null] | null = decision.rule === 'fails-on-branch' ? ['branch', branchRun] : decision.rule === 'passes-on-base' ? ['base', baseRun] : null;
  const log = failed && { name: `${input.stem}-regression-${failed[0]}.log`, content: String(dig(failed[1], 'out') ?? ''), cmd: plan.cmd };
  const ran = (run: RegressionRunFacts | null): { code: number; ms: number } | null => (run ? { code: run.code, ms: run.ms } : null);
  const record = decision.rule === 'not-bug' ? null : {
    rule: decision.rule, files: plan.files, base: mergeBase, branch: ran(branchRun),
    baseRun: baseRun && 'setupFailed' in baseRun ? { setupFailed: baseRun.setupFailed } : ran(baseRun),
    ...(decision.byTest?.judged && { byTest: { reproduced: decision.byTest.reproduced.length, missing: decision.byTest.missing.length } }),
  };
  return { decision, sections, log, record, files: plan.files };
}

/** The regression check's sections once its log is written at `path` (null without a log): its own, then the failing run's output. */
export function regressionSections(outcome: RegressionOutcome, path: string | null): string[] {
  return outcome.log && path !== null ? [...outcome.sections, renderCheckOutput({ cmd: outcome.log.cmd, out: outcome.log.content }, path)] : [...outcome.sections];
}

/** Why the branch's test files cannot be laid over the base code for the regression check, naming no local path. */
export function regressionLayFailed(job: CommandJob & { readonly baseRef: string }, mergeBase: string, code: unknown): string {
  return `Could not lay the branch's test files over ${job.baseRef} at ${mergeBase.slice(0, 7)} for the regression check (${code || 'error'}).`;
}

// ---------------------------------------------------------------- the mutation check

/** How long a mutant's run may take: ten times the unmutated run, at least 30 seconds. */
export const mutantTimeLimit = (ms: number): number => Math.max(30000, ms * 10);

/**
 * Decides what a mutant does to its file: stale when the file is not a regular file inside the worktree (`text`
 * null) or no longer holds the line, else the file's text with the line mutated, in the file's own line endings.
 */
export function mutantEdit(text: string | null, m: Mutant): { readonly kind: 'stale' } | { readonly kind: 'write'; readonly text: string } {
  if (text === null) return { kind: 'stale' };
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(eol);
  if (lines[m.line - 1] !== m.text) return { kind: 'stale' };
  lines[m.line - 1] = mutatedLine(m);
  return { kind: 'write', text: lines.join(eol) };
}

/** A mutant's outcome from its run's exit code: a run that passes let it survive; any other ending (a timeout too) killed it. */
export const mutantOutcome = (code: number): MutantOutcome => (code === 0 ? 'survived' : 'killed');

// ---------------------------------------------------------------- the acceptance check

/** An acceptance file's state against the hash acceptance-done recorded: ok, changed, or missing when it could not be read. */
export function acceptanceFileState(hash: string | null, recorded: unknown): 'ok' | 'changed' | 'missing' {
  if (hash === null) return 'missing';
  return hash === recorded ? 'ok' : 'changed';
}

/** What is at an acceptance file's place in the worktree: whether the path is inside it, and lstat's answer (a regular file, something else, missing, or another error). */
export interface LayOverFacts {
  readonly inside: boolean;
  readonly bytes: boolean;
  readonly stat: 'file' | 'other' | 'missing' | 'error';
}

/** Decides whether an acceptance file is laid over: only inside the worktree, with its bytes read, over a regular file (put back after) or nothing (taken away after). */
export function acceptanceLayOver(facts: LayOverFacts): 'refuse' | 'replace' | 'create' {
  if (!facts.inside || !facts.bytes) return 'refuse';
  if (facts.stat === 'file') return 'replace';
  return facts.stat === 'missing' ? 'create' : 'refuse';
}

/** The log of the acceptance tests' `n`-th run (from 1) when it fails. */
export const acceptanceLogName = (stem: string, n: number): string => `${stem}-acceptance-${n}.log`;
