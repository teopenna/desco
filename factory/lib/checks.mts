// The deterministic checks a build must pass before any reviewer agent spends tokens on it.
import { existsSync, lstatSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import {
  MAX_REPORT_BYTES,
  MAX_REPORT_FILES,
  readTestResults,
  resultsSetting,
} from './core.mts';
import type { TestResults } from './core/results.mts';
import { dig, isObject, isPlain } from './core/values.mts';
import {
  gitTry,
  sh,
} from './env.mts';

/** HEAD and whether the tree is clean, as treeState gives them. */
export interface TreeState {
  head: string;
  clean: boolean;
}

/** One check to run: its name, its shell command, and the optional `results` and `baselineMs` settings. */
export interface CheckSpec {
  name?: string;
  cmd: string;
  results?: unknown;
  baselineMs?: unknown;
}

/** The part of a config runChecks and resolveChecks read: its `checks`, which detectChecks stands in for when empty. */
export interface ChecksConfig {
  checks?: readonly unknown[] | null;
}

/** One check's run as runChecks gives it. `baselineMs` is there only when the check has one. */
export interface CheckResult {
  name: string | undefined;
  cmd: string;
  set: string;
  pass: boolean;
  code: number;
  ms: number;
  out: string;
  perTest: TestResults;
  resultsConfigured: boolean;
  baselineMs?: unknown;
}

/** What runChecks gives: each check's result, whether all passed, and whether there was no check at all. */
export interface ChecksRun {
  results: CheckResult[];
  pass: boolean;
  none: boolean;
}

/** The part of a check's result recordCheckRun keeps. */
export type RecordedCheck = Pick<CheckResult, 'cmd' | 'pass' | 'code' | 'ms' | 'out'>;

/** One JUnit XML file a check's run wrote: its path as configured, and its text. */
export interface ReportFile {
  path: string;
  text: string;
}

/** The report files of a check, as readReports gives them for readTestResults. */
export type ReportFiles =
  | { configured: false }
  | { configured: true; problem: 'config-invalid' | 'too-many' | 'too-large' }
  | { configured: true; reports: ReportFile[]; stale: number };

/** The file, inside the checkout's own git folder, where checks.mjs records its last run. Never in the working tree. */
export const CHECK_RUN_FILE = 'factory-checks.json';

function checkRunPath(dir: string): string | null {
  const r = gitTry(['rev-parse', '--git-path', CHECK_RUN_FILE], dir);
  if (!r.ok || !r.out) return null;
  return isAbsolute(r.out) ? r.out : join(dir, r.out);
}

/** HEAD and whether the tree is clean (no change, staged or not, and no untracked file), or null outside a git checkout. */
export function treeState(dir: string): TreeState | null {
  const head = gitTry(['rev-parse', '--verify', 'HEAD'], dir);
  const status = gitTry(['status', '--porcelain'], dir);
  return head.ok && status.ok ? { head: head.out, clean: status.out === '' } : null;
}

/**
 * Records a checks run against HEAD for reusableCheckRun, when the tree was clean before and after it and HEAD did not
 * move; otherwise removes any earlier record, so none outlives the run that replaced it. Returns the recorded HEAD or
 * null. Never throws: a record that cannot be written only means the gate runs the checks itself.
 */
export function recordCheckRun(dir: string, before: TreeState | null | undefined, after: TreeState | null | undefined, results: readonly RecordedCheck[]): string | null {
  const file = checkRunPath(dir);
  if (!file) return null;
  try {
    if (!before || !after || !before.clean || !after.clean || before.head !== after.head) {
      rmSync(file, { force: true });
      return null;
    }
    const kept = results.map(({ cmd, pass, code, ms, out }) => ({ cmd, pass, code, ms, out }));
    writeFileSync(file, JSON.stringify({ head: after.head, clean: true, at: new Date().toISOString(), results: kept }));
    return after.head;
  } catch {
    return null;
  }
}

/** The record checks.mjs last wrote in this checkout, or null when there is none or it cannot be read. */
export function readCheckRun(dir: string): unknown {
  const file = checkRunPath(dir);
  return file && existsSync(file) ? readJson(file) : null;
}

function readJson(file: string): unknown {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
}

/** Has a package.json dependency list any entry? Spread into an object, a string gives one key per character. */
const hasEntries = (v: unknown): boolean => (typeof v === 'string' ? v.length > 0 : isObject(v) && Object.keys(v).length > 0);

/** Commands that make a fresh worktree runnable (installing dependencies). */
export function detectSetup(dir: string): string[] {
  if (existsSync(join(dir, 'pnpm-lock.yaml'))) return ['pnpm install --frozen-lockfile'];
  if (existsSync(join(dir, 'yarn.lock'))) return ['yarn install --frozen-lockfile'];
  if (existsSync(join(dir, 'package-lock.json'))) return ['npm ci'];
  if (existsSync(join(dir, 'package.json'))) {
    const pkg = readJson(join(dir, 'package.json'));
    const hasDeps = hasEntries(dig(pkg, 'dependencies')) || hasEntries(dig(pkg, 'devDependencies'));
    return hasDeps ? ['npm install'] : [];
  }
  return [];
}

/** Used only when factory.config.json has no `checks`. Configure them explicitly for anything real. */
export function detectChecks(dir: string): CheckSpec[] {
  const checks: CheckSpec[] = [];
  const pkg = readJson(join(dir, 'package.json'));
  if (pkg) {
    const runner = existsSync(join(dir, 'pnpm-lock.yaml')) ? 'pnpm' : existsSync(join(dir, 'yarn.lock')) ? 'yarn' : 'npm';
    for (const name of ['lint', 'typecheck', 'test', 'build']) {
      if (dig(pkg, 'scripts', name)) checks.push({ name, cmd: `${runner} run ${name}` });
    }
  }
  if (existsSync(join(dir, 'pyproject.toml')) || existsSync(join(dir, 'pytest.ini'))) checks.push({ name: 'pytest', cmd: 'python -m pytest -q' });
  if (existsSync(join(dir, 'go.mod'))) checks.push({ name: 'go vet', cmd: 'go vet ./...' }, { name: 'go test', cmd: 'go test ./...' });
  if (existsSync(join(dir, 'Cargo.toml'))) checks.push({ name: 'cargo test', cmd: 'cargo test' });
  return checks;
}

/** A configured check that has the text `cmd` every reader of a check relies on. */
const isCheckSpec = (v: unknown): v is CheckSpec => isPlain(v) && typeof v.cmd === 'string' && v.cmd.trim() !== '';

/**
 * The checks to run: the configured ones, or the detected ones when none is configured. An entry written as plain
 * text is the check whose name and command are that text (#560). Throws on an entry that names no command, by its
 * position, so the gate says what to fix in factory.config.json.
 */
export function resolveChecks(dir: string, cfg: ChecksConfig): readonly CheckSpec[] {
  if (!cfg.checks || !cfg.checks.length) return detectChecks(dir);
  return cfg.checks.map((entry, i): CheckSpec => {
    if (typeof entry === 'string' && entry.trim()) return { name: entry, cmd: entry };
    if (isCheckSpec(entry)) return entry;
    throw new Error(`checks: entry ${i + 1} is not a command. Write it as text, or as { "name": ..., "cmd": ... }.`);
  });
}

// File times can be rounded down by up to two seconds (FAT, some network shares), so a file this much older than the
// run's start still counts as written by it.
const MTIME_SLACK_MS = 2000;

/** A report file found under a check's `results` setting, before it is read. */
interface FoundReport {
  path: string;
  full: string;
  st: Stats;
}

/**
 * The JUnit XML files a check's `results` setting names, as readTestResults takes them: `{ configured, reports, stale,
 * problem }`. A path is a file, or a folder whose own .xml files are read (not its subfolders). Only regular files
 * modified since `started` are read; older ones are counted as `stale`, and links and missing paths are skipped.
 */
export function readReports(dir: string, value: unknown, started: number): ReportFiles {
  if (value === undefined || value === null) return { configured: false };
  const setting = resultsSetting(value);
  if ('error' in setting) return { configured: true, problem: 'config-invalid' };
  const files: FoundReport[] = [];
  for (const p of setting.paths) {
    const full = join(dir, p);
    let st: Stats;
    try { st = lstatSync(full); } catch { continue; }
    if (st.isFile()) files.push({ path: p, full, st });
    else if (st.isDirectory()) {
      let names: string[] = [];
      try { names = readdirSync(full).filter((n) => /\.(?:xml|trx)$/i.test(n)).sort(); } catch { continue; }
      for (const n of names) {
        try {
          const s = lstatSync(join(full, n));
          if (s.isFile()) files.push({ path: `${p.replace(/\/$/, '')}/${n}`, full: join(full, n), st: s });
        } catch { /* gone between the listing and the stat: not a report of this run */ }
      }
    }
  }
  const fresh = files.filter((f) => f.st.mtimeMs >= started - MTIME_SLACK_MS);
  if (fresh.length > MAX_REPORT_FILES) return { configured: true, problem: 'too-many' };
  if (fresh.reduce((n, f) => n + f.st.size, 0) > MAX_REPORT_BYTES) return { configured: true, problem: 'too-large' };
  const reports: ReportFile[] = [];
  for (const f of fresh) {
    try { reports.push({ path: f.path, text: readFileSync(f.full, 'utf8') }); } catch { /* unreadable: left out, as if not written */ }
  }
  return { configured: true, reports, stale: files.length - fresh.length };
}

/**
 * Runs main's checks, or with `set: 'job'` the given checks a job's own config adds. Each result names its set, and
 * carries `perTest`, the per-test results read from its output or from the report files its `results` setting names,
 * and `resultsConfigured`, whether it has that setting.
 */
export function runChecks(dir: string, cfg: ChecksConfig, { set = 'main', checks = resolveChecks(dir, cfg) }: { set?: string; checks?: readonly CheckSpec[] } = {}): ChecksRun {
  const results = checks.map((c): CheckResult => {
    const started = Date.now();
    const r = sh(c.cmd, dir);
    const reports = readReports(dir, c.results, started);
    const perTest = readTestResults({ out: r.out, ...reports });
    return { name: c.name, cmd: c.cmd, set, pass: r.code === 0, code: r.code, ms: r.ms, out: r.out, perTest, resultsConfigured: reports.configured, ...(Object.hasOwn(c, 'baselineMs') && { baselineMs: c.baselineMs }) };
  });
  return { results, pass: results.every((r) => r.pass), none: checks.length === 0 };
}

export function tail(text: unknown, lines = 120): string {
  const all = String(text || '').trimEnd().split(/\r?\n/);
  return (all.length > lines ? ['… (truncated)', ...all.slice(-lines)] : all).join('\n');
}
