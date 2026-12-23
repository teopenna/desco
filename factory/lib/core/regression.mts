// The regression check's plan: which test files a bug job's branch touches, and the command that runs them; and its
// result test by test. Apart from the gate so the checks that reuse the plan (acceptance, mutation) do not need the gate.
import { DEFAULT_CONFIG } from './config/index.mts';
import { globMatcher, unquoteGitPath } from './paths.mts';
import { resultsSetting } from './results.mts';
import { isObject, isPlain } from './values.mts';
import { LINE_BREAKERS } from './base.mts';
import type { TestResult } from './results.mts';

/** What the plan decided. */
export type RegressionRule = 'not-bug' | 'not-configured' | 'config-invalid' | 'no-test' | 'unsafe-path' | 'run';

/** How a `run` plan's command takes the files: in place of `{files}`, or the whole suite. */
export type RegressionMode = 'suite' | 'files';

/** The regression check's plan for a job. `mode` is present only on a `run` plan. */
export interface RegressionPlan {
  rule: RegressionRule;
  files: string[];
  cmd: string | null;
  mode?: RegressionMode;
}

// Snapshot files. A constant, not a config key: adding a key later is additive, removing one breaks configs.
export const SNAPSHOT_PATHS: readonly string[] = ['**/*.snap', '**/__snapshots__/**'];

// One `/`-separated part of a path the regression check may pass to a shell.
const SAFE_PART = /^(?!-)(?!\.\.?$)[A-Za-z0-9._-]+$/;

const isGlob = (g: unknown): g is string => typeof g === 'string' && g !== '';

/**
 * The regression check's plan for a job: `{ rule, files, cmd }`. `input` is `{ type, nameStatus }` (the branch's
 * `git diff --name-status`); `cfg` is main's config. For a bug job with a valid `regression` entry it picks the test
 * files the branch adds, modifies, or renames or copies to (`regression.paths`, else `slop.testPaths`, minus
 * `slop.generated` and snapshots), sorted once each, and gives `run` with `regression.cmd` holding them in place of
 * `{files}`; otherwise `not-bug`, `not-configured`, `config-invalid`, `no-test` or `unsafe-path`. Never throws.
 */
export function regressionPlan(input: unknown, cfg: unknown = DEFAULT_CONFIG): RegressionPlan {
  const plan = (rule: RegressionRule, files: string[] = [], cmd: string | null = null, mode: RegressionMode | null = null): RegressionPlan => ({ rule, files, cmd, ...(mode ? { mode } : {}) });
  try {
    if (!isPlain(input) || input.type !== 'bug') return plan('not-bug');
    const r = isObject(cfg) ? cfg.regression : undefined;
    if (r === undefined || r === null || (isPlain(r) && (r.cmd === undefined || r.cmd === null))) return plan('not-configured');
    // A command with {files} runs only the regression test files; one without runs the whole suite (dotnet test, mvn
    // test, go test ./...), which cannot be given files, on the base code with the branch's test files laid over it.
    if (!isPlain(r) || typeof r.cmd !== 'string' || !r.cmd.trim() || r.cmd.split('{files}').length > 2) return plan('config-invalid');
    const cmd = r.cmd;
    const suite = !cmd.includes('{files}');
    const given = r.paths;
    const pathsSet = given !== undefined && given !== null;
    const paths: string[] | null = Array.isArray(given) && given.length > 0 && given.every(isGlob) ? given : null;
    if (pathsSet && paths === null) return plan('config-invalid');
    if ('error' in resultsSetting(r.results)) return plan('config-invalid');
    const slopGiven = isObject(cfg) ? cfg.slop : undefined;
    const slop = isPlain(slopGiven) ? slopGiven : {};
    const globs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((g): g is string => typeof g === 'string') : []);
    const isTest = globMatcher(paths ?? globs(slop.testPaths));
    const isSkipped = globMatcher([...globs(slop.generated), ...SNAPSHOT_PATHS]);
    const picked = new Set<string>();
    const text = typeof input.nameStatus === 'string' ? input.nameStatus : '';
    for (const line of text.split('\n')) {
      const fields = (line.endsWith('\r') ? line.slice(0, -1) : line).split('\t');
      const status = (fields[0] ?? '').charAt(0);
      const field = status === 'A' || status === 'M' ? fields[1] : status === 'R' || status === 'C' ? fields[2] : undefined;
      const path = field === undefined ? '' : unquoteGitPath(field);
      if (path && isTest(path) && !isSkipped(path)) picked.add(path);
    }
    const files = [...picked].sort();
    if (!files.length) return plan('no-test');
    const unsafe = files.filter((p) => !p.split('/').every((part) => SAFE_PART.test(part)));
    if (unsafe.length) return plan('unsafe-path', unsafe);
    return suite ? plan('run', files, cmd, 'suite') : plan('run', files, cmd.split('{files}').join(files.join(' ')), 'files');
  } catch {
    return plan('config-invalid');
  }
}

/** One run's per-test results as regressionByTest reads them (readTestResults' result). */
export interface RegressionRun {
  tests?: readonly TestResult[] | null;
}

/** The regression command's two runs, and the two checkouts' folders. */
export interface RegressionRuns {
  branch?: RegressionRun | null;
  base?: RegressionRun | null;
  roots?: readonly unknown[];
}

/** Which tests reproduce the bug, when both runs gave per-test results. */
export type RegressionByTest = { judged: false } | { judged: true; reproduced: string[]; missing: string[] };

// ---------------------------------------------------------------- the regression check, test by test

// A test's key across two checkouts: its suite path and name, with each checkout's own folder taken out of the path
// (older node --test names a file's tests after the file's absolute path).
function testKey(t: TestResult, roots: readonly string[]): string {
  const strip = (p: unknown): string => {
    let s = String(p).replaceAll('\\', '/');
    for (const root of roots) {
      const r = root.replaceAll('\\', '/').replace(/\/$/, '');
      if (r && s.toLowerCase().startsWith(`${r.toLowerCase()}/`)) s = s.slice(r.length + 1);
    }
    return s;
  };
  return [...t.path.map(strip), t.name].join(' > ');
}

const MAX_NAMED = 10;

/**
 * Which tests reproduce the bug: those that pass on the branch and fail on the base code.
 * Requires: input is `{ branch, base, roots }`: branch and base the per-test results of the regression command's two
 * runs (readTestResults), roots the two checkouts' folders.
 * Ensures: returns `{ judged: false }` unless both runs gave per-test results; otherwise `{ judged: true, reproduced,
 * missing }`, `reproduced` the keys (suite path and name) of the tests that passed on the branch and failed on the
 * base, `missing` those that passed on the branch and are not among the base's results at all, each sorted.
 */
export function regressionByTest(input: RegressionRuns | null | undefined): RegressionByTest {
  const runs: RegressionRuns = isPlain(input) ? input : {};
  const { branch, base, roots = [] } = runs;
  const branchTests = branch?.tests;
  const baseTests = base?.tests;
  if (!Array.isArray(branchTests) || !Array.isArray(baseTests)) return { judged: false };
  const folders = (Array.isArray(roots) ? roots : []).filter((r): r is string => typeof r === 'string' && r !== '');
  const onBase = new Map<string, unknown>();
  for (const t of baseTests) {
    const key = testKey(t, folders);
    if (onBase.get(key) !== 'fail') onBase.set(key, t.status);
  }
  const reproduced = new Set<string>();
  const missing = new Set<string>();
  for (const t of branchTests.filter((x) => x.status === 'pass')) {
    const key = testKey(t, folders);
    if (onBase.get(key) === 'fail') reproduced.add(key);
    else if (!onBase.has(key)) missing.add(key);
  }
  return { judged: true, reproduced: [...reproduced].sort(), missing: [...missing].sort() };
}

/**
 * The names of a list of tests for one line of the gate file: each quoted, at most ten, then how many more.
 * Requires: keys is a list of strings.
 * Ensures: returns the quoted names joined by commas, with `and N more` when there are over ten.
 */
export function namedTests(keys: readonly unknown[]): string {
  const shown = keys.slice(0, MAX_NAMED).map((k) => `"${String(k).replace(LINE_BREAKERS, ' ')}"`).join(', ');
  return keys.length > MAX_NAMED ? `${shown} and ${keys.length - MAX_NAMED} more` : shown;
}
