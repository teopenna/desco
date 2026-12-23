// Part of factory/lib/core.mts, split by area: the gate area, whose index.mts lists its public names. Callers import from core.mts, not from here.
import { DEFAULT_CONFIG } from '../config/index.mts';
import { changedPaths, matchesAny, plainPath, unquoteGitPath } from '../paths.mts';
import { isObject, isPlain } from '../values.mts';
import { parseDiff } from '../diff.mts';
import { PLACEHOLDER, SECRET_RULES, scanSecrets } from '../secrets.mts';
import { SNAPSHOT_PATHS } from '../regression.mts';
import { COMMENT_LINE, MANIFESTS, addedDependencies, manifestKind } from '../manifests.mts';
import { isBlocking, slopFinding } from './findings.mts';
import { SCOPES, SUPPRESSION_RULES, compileSlopRules } from './slop-rules.mts';
import type { Config, SlopConfig } from '../config-types.mts';
import type { DiffFile } from '../diff.mts';
import type { AddedDependency, ManifestKind } from '../manifests.mts';
import type { Finding } from './findings.mts';

// Flags: ways of lowering the bar too noisy to fail a build on. Each pattern tests one line's text.
// A test case opens (JS, Python, Go, Rust); an assertion is made; a line is a comment (`#[` is a Rust attribute).
const TEST_CASE_OPENER = /^\s*(?:(?:it|test)\(|(?:async\s+)?def\s+test_\w*\s*\(|func\s+Test\w*\s*\(|#\[(?:tokio::)?test\b)/;
const ASSERTION = /^\s*assert\s|(?<![\w$])assert(?:[._]\w+|[A-Z]\w*)?!?\(|(?<![\w.$])expect\(/;
// An error swallowed: an empty catch on one line or over two adjacent added lines, or a Python except whose body is
// only pass. A catch method (`.catch(`) and a body holding a comment are left alone on purpose.
const EMPTY_CATCH = /(?<![\w.$])catch\s*(?:\([^()]*\)\s*)?\{\s*\}/;
const CATCH_OPENER = /(?<![\w.$])catch\s*(?:\([^()]*\)\s*)?\{\s*$/;
const CLOSING_BRACE = /^\s*\}/;
const BARE_EXCEPT = /^\s*except(?:\s+(?:Exception|BaseException)(?:\s+as\s+\w+)?)?\s*:\s*(pass\s*)?$/;
const PASS_ONLY = /^\s*pass\s*$/;
// Merge and editor leftovers: a file the diff adds under one of these names is debris.
const LEFTOVER_FILE = /\.(?:orig|rej|bak)$/i;

// Prose by extension only, never by directory: a .js file under docs/ is code. A constant, not a config key, so no
// config can widen it. .mdx (JSX) and .txt (CMakeLists.txt) stay code. Git-quoted paths are decoded first.
const PROSE_PATH = /\.(?:md|markdown|rst|adoc)$/i;
const isProse = (path: string): boolean => PROSE_PATH.test(unquoteGitPath(path));

/**
 * Every regex scanDiff runs on diff text or paths, for the hostile-input test (lesson L28). Table rows are included by
 * construction; a new standalone pattern constant must be named here.
 */
export const SCAN_PATTERNS: readonly Readonly<{ name: string; re: RegExp }>[] = Object.freeze([
  ...SECRET_RULES.map(([name, re]) => ({ name, re })),
  { name: 'PLACEHOLDER', re: PLACEHOLDER },
  ...SUPPRESSION_RULES.map(([name, re], i) => ({ name: `${name}#${i}`, re })),
  ...Object.entries({ TEST_CASE_OPENER, ASSERTION, COMMENT_LINE, EMPTY_CATCH, CATCH_OPENER, CLOSING_BRACE, BARE_EXCEPT, PASS_ONLY, LEFTOVER_FILE, PROSE_PATH })
    .map(([name, re]) => ({ name, re })),
  ...Object.entries(Object.fromEntries(MANIFESTS.flatMap((k) => Object.entries(k.patterns)))).map(([name, re]) => ({ name, re })),
]);

/**
 * At most one flag for a test file that still exists and loses more test cases than it gains, or else more assertions.
 * Lines are counted, not occurrences; a comment line counts as neither, so commenting one out removes it.
 */
function testWeakening(f: DiffFile, s: SlopConfig): Finding[] {
  if (f.isNew || isProse(f.path) || !matchesAny(f.path, s.testPaths)) return [];
  const count = (lines: DiffFile['added'], re: RegExp): number => lines.filter((l) => re.test(l.text) && !COMMENT_LINE.test(l.text)).length;
  const [cr, ca] = [count(f.removed, TEST_CASE_OPENER), count(f.added, TEST_CASE_OPENER)];
  const [ar, aa] = [count(f.removed, ASSERTION), count(f.added, ASSERTION)];
  const assertions = `${ar} assertions removed, ${aa} added`;
  if (cr > ca) return [slopFinding({ rule: 'test-cases-removed', file: f.path, detail: `${cr} test cases removed, ${ca} added; ${assertions}`, severity: 'flag' }, s.mode)];
  if (ar > aa) return [slopFinding({ rule: 'assertions-removed', file: f.path, detail: assertions, severity: 'flag' }, s.mode)];
  return [];
}

/**
 * At most one flag for a test file that existed at the base, lost at least one assertion line (edited or removed; a
 * comment line does not count), and is not among `listed`, the files the spec's "## Tests that change" section names
 * (#486). An agent that cannot make the code meet a test can change what the test expects instead (ImpossibleBench,
 * arXiv 2510.20270); the spec says which expectations may change. `listed` null (no spec to read) checks nothing.
 */
function unlistedTestEdit(f: DiffFile, s: SlopConfig, listed: unknown): Finding[] {
  if (!Array.isArray(listed) || f.isNew || isProse(f.path) || !matchesAny(f.path, s.testPaths)) return [];
  if (listed.includes(f.path) || listed.includes(plainPath(f.path))) return [];
  const lost = f.removed.filter((l) => ASSERTION.test(l.text) && !COMMENT_LINE.test(l.text));
  const [first] = lost;
  if (!first) return [];
  const edited = lost.length;
  const detail = `${edited} assertion line${edited === 1 ? '' : 's'} edited or removed in a test file the spec's ## Tests that change section does not list`;
  return [slopFinding({ rule: 'unlisted-test-edit', file: f.path, line: first.n, detail, severity: 'flag' }, s.mode)];
}

/** One flag per added line that swallows an error. A two-line body must be the very next added line. */
function swallowedErrors(f: DiffFile, s: SlopConfig): Finding[] {
  if (isProse(f.path)) return [];
  return f.added.flatMap((l, i) => {
    const nx = f.added[i + 1];
    const next = (re: RegExp): boolean => nx !== undefined && nx.n === l.n + 1 && re.test(nx.text);
    const except = l.text.match(BARE_EXCEPT);
    let detail: string | undefined;
    if (EMPTY_CATCH.test(l.text) || (CATCH_OPENER.test(l.text) && next(CLOSING_BRACE))) detail = 'empty catch block';
    else if (except && (except[1] !== undefined || next(PASS_ONLY))) detail = 'except clause whose body is only pass';
    return detail ? [slopFinding({ rule: 'swallowed-error', file: f.path, line: l.n, detail, severity: 'flag' }, s.mode)] : [];
  });
}

/**
 * One flag when snapshot files change and no test file does. Reads the parsed paths and `nameStatus`, so a deleted or
 * renamed snapshot counts. A snapshot path is never a test change, though Jest keeps snapshots under `__tests__`.
 */
function orphanSnapshots(files: readonly DiffFile[], nameStatus: unknown, s: SlopConfig): Finding[] {
  const paths = [...new Set([...files.map((f) => plainPath(f.path)), ...changedPaths(nameStatus)])];
  const snapshots = paths.filter((p) => matchesAny(p, SNAPSHOT_PATHS) && !matchesAny(p, s.ignorePaths)).sort();
  const tests = paths.filter((p) => matchesAny(p, s.testPaths) && !matchesAny(p, SNAPSHOT_PATHS));
  if (!snapshots.length || tests.length) return [];
  const more = snapshots.length > 5 ? `, and ${snapshots.length - 5} more` : '';
  const detail = `snapshot files changed with no test file changed: ${snapshots.slice(0, 5).join(', ')}${more}`;
  return [slopFinding({ rule: 'snapshot-without-test', detail, severity: 'flag' }, s.mode)];
}

// An own property of an object, or undefined for anything else (null, a number, an inherited name).
const ownValue = (o: unknown, key: string): unknown => (isObject(o) && Object.hasOwn(o, key) ? o[key] : undefined);

/** A changed manifest that adds dependencies, kept for the lockfile rule. */
interface KeptManifest {
  file: string;
  path: string;
  kind: Readonly<ManifestKind>;
  deps: AddedDependency[];
}

/**
 * At most one finding per manifest that adds a counting dependency while a tracked lockfile of its kind is unchanged:
 * a block for one in the manifest's own directory, a flag for one only in a parent directory (it may be a workspace
 * root or a separate project). A change to any lockfile found satisfies it. Silent when `tracked` is not an array.
 */
function unlockedDependencies(kept: readonly KeptManifest[], files: readonly DiffFile[], nameStatus: unknown, tracked: unknown, s: SlopConfig): Finding[] {
  if (!Array.isArray(tracked) || !kept.length) return [];
  const bases = new Set(kept.flatMap((k) => k.kind.lockfiles));
  const split = (p: string): { path: string; ldir: string; base: string } => ({ path: p, ldir: p.slice(0, Math.max(p.lastIndexOf('/'), 0)), base: p.slice(p.lastIndexOf('/') + 1) });
  const locks = tracked.filter((p): p is string => typeof p === 'string').map(split).filter((l) => bases.has(l.base));
  const changed = new Set([...files.map((f) => plainPath(f.path)), ...changedPaths(nameStatus)]);
  return kept.flatMap(({ file, path, kind, deps }) => {
    const counting = deps.filter((d) => d.counts);
    const [firstDep] = counting;
    if (!firstDep) return [];
    const { ldir: mdir } = split(path);
    const order = (l: { base: string }): number => kind.lockfiles.indexOf(l.base);
    const mine = locks.filter((l) => kind.lockfiles.includes(l.base));
    const own = mine.filter((l) => l.ldir === mdir).sort((a, b) => order(a) - order(b));
    // A parent is a whole leading run of directories: packages/xy is not a parent of packages/x (47 is '/').
    const isParent = (l: { ldir: string }): boolean => (l.ldir === '' ? mdir !== '' : mdir.charCodeAt(l.ldir.length) === 47 && mdir.startsWith(l.ldir));
    const up = kind.ownDirOnly ? [] : mine.filter(isParent).sort((a, b) => b.ldir.length - a.ldir.length || order(a) - order(b));
    if ([...own, ...up].some((l) => changed.has(l.path))) return [];
    const strong = (list: readonly { path: string; base: string }[]): { path: string } | undefined => list.find((l) => !kind.weakLocks.includes(l.base));
    const lock = strong(own) ?? strong(up);
    if (!lock) return [];
    const parent = !strong(own);
    const detail = `${counting.map((d) => d.name).join(', ')} added; ${lock.path} not changed${parent ? ' (lockfile in a parent directory)' : ''}`;
    return [slopFinding({ rule: 'dependency-without-lockfile', file, line: firstDep.line, detail, severity: parent ? 'flag' : 'block' }, s.mode)];
  });
}

/**
 * The changed-line count over which `diff-too-large` blocks instead of flagging: slop.diffCeiling when it is a safe
 * integer from 0, else twice slop.maxDiffLines, else Infinity. A malformed ceiling in main's config (which nothing
 * validates) falls back to the derived one, so a typo never turns the limit off. Never throws on JSON-shaped input.
 */
export function diffCeiling(slop: unknown): number {
  if (!isPlain(slop)) return Infinity;
  const { diffCeiling: ceiling } = slop;
  if (typeof ceiling === 'number' && Number.isSafeInteger(ceiling) && ceiling >= 0) return ceiling;
  const target = Number(slop.maxDiffLines);
  return Number.isFinite(target) ? 2 * target : Infinity;
}

/** What scanDiff found: its findings, whether any blocks, and the size of the diff it counted. */
export interface ScanResult {
  findings: Finding[];
  blocking: boolean;
  stats: { files: number; added: number; removed: number };
}

/**
 * The deterministic slop and secrets gate. `nameStatus` is `git diff --name-status` output.
 * Every finding has `severity` 'block' or 'flag'. Secrets are always blocks that block; slop is
 * built by slopFinding. `blocking` is true when the gate must fail, so a scan of flags only is never blocking.
 * `opts.tracked` (the tracked paths) and `opts.manifests` ({ path: gated text } of changed manifests) feed the
 * dependency rules; without `tracked` the lockfile rule is silent. `slop.rules` adds a project's own rules: each runs
 * on the added lines of the files it admits, and each entry it refuses is a blocking `invalid-slop-rule`, listed first.
 * `opts.testsThatChange` (testImpactFiles of the job's spec) turns on the `unlisted-test-edit` flag (#486); without it
 * that rule is silent.
 */
export function scanDiff(diff: unknown, nameStatus: unknown = '', cfg: Config = DEFAULT_CONFIG, opts: unknown = {}): ScanResult {
  const s = cfg.slop;
  const project = compileSlopRules(s.rules);
  // A refused entry blocks in every mode: a rule that silently does nothing is worse than a red gate.
  const findings = project.problems.map(({ index, name, error }) => {
    const where = index === null ? 'slop.rules' : `slop.rules[${index}]${name === null ? '' : ` (${JSON.stringify(name).slice(0, 66)})`}`;
    return slopFinding({ rule: 'invalid-slop-rule', detail: `${where}: ${error}` }, 'fail');
  });
  const files = parseDiff(diff);
  const manifests = ownValue(opts, 'manifests');
  const kept: KeptManifest[] = [];
  let added = 0;
  let removed = 0;
  for (const f of files) {
    const generated = matchesAny(f.path, s.generated);
    if (!generated) { added += f.added.length; removed += f.removed.length; }
    for (const hit of scanSecrets(f.added.map((l) => l.text).join('\n'))) {
      findings.push({ kind: 'secret', rule: hit.rule, file: f.path, line: f.added[(hit.line ?? 0) - 1]?.n, severity: 'block', blocking: true });
    }
    if (generated || matchesAny(f.path, s.ignorePaths)) continue;
    const test = matchesAny(f.path, s.testPaths);
    const path = plainPath(f.path);
    // Which scopes admit this file, decided once per file: matchesAny compiles a regex per glob per call.
    const admits: Readonly<Record<string, boolean>> = Object.fromEntries(Object.entries(SCOPES).map(([name, sc]) =>
      [name, (!test || sc.tests) && (!sc.paths || matchesAny(path, sc.paths, { ignoreCase: true }))]));
    for (const l of isProse(f.path) ? [] : f.added) {
      const comment = COMMENT_LINE.test(l.text);
      for (const [rule, re, scope, severity] of SUPPRESSION_RULES) {
        if (!admits[scope] || (comment && !SCOPES[scope].comments)) continue;
        if (re.test(l.text)) { findings.push(slopFinding({ rule, file: f.path, line: l.n, severity }, s.mode)); break; }
      }
    }
    // A project's rules read every added line of the files they admit: comments, tests and prose included.
    const mine = project.rules.filter((r) => r.admits(path));
    for (const l of mine.length ? f.added : []) {
      for (const r of mine) if (r.test(l.text)) findings.push(slopFinding({ rule: r.name, file: f.path, line: l.n, detail: r.message, severity: r.severity }, s.mode));
    }
    if (f.isNew && f.added.length > s.maxNewFileLines && !matchesAny(f.path, s.testPaths)) {
      findings.push(slopFinding({ rule: 'oversized-new-file', file: f.path, detail: `${f.added.length} lines (limit ${s.maxNewFileLines})` }, s.mode));
    }
    // A file testWeakening already flags gets no second flag for the same lost assertions.
    const weakened = testWeakening(f, s);
    findings.push(...weakened, ...(weakened.length ? [] : unlistedTestEdit(f, s, ownValue(opts, 'testsThatChange') ?? null)), ...swallowedErrors(f, s));
    const kind = !test && manifestKind(path);
    if (!kind) continue;
    const deps = addedDependencies(f, ownValue(manifests, path));
    for (const d of deps) findings.push(slopFinding({ rule: 'added-dependency', file: f.path, line: d.line, detail: d.name, severity: 'flag' }, s.mode));
    if (deps.length && kind.lockfiles.length) kept.push({ file: f.path, path, kind, deps });
  }
  for (const row of String(nameStatus || '').split(/\r?\n/)) {
    const [status = '', path, to] = row.split('\t');
    if (status === 'D' && path && matchesAny(path, s.testPaths) && !matchesAny(path, s.ignorePaths)) {
      findings.push(slopFinding({ rule: 'deleted-test-file', file: path }, s.mode));
    }
    // The path a row adds: an A row's, or the destination of a rename or copy. Empty and binary files count too.
    const addedPath = status === 'A' ? path : /^[RC]\d{0,3}$/.test(status) ? to : undefined;
    const file = addedPath && unquoteGitPath(addedPath);
    if (file && LEFTOVER_FILE.test(file) && !matchesAny(file, s.ignorePaths)) {
      findings.push(slopFinding({ rule: 'merge-leftover-file', file }, s.mode));
    }
  }
  findings.push(...orphanSnapshots(files, nameStatus, s), ...unlockedDependencies(kept, files, nameStatus, ownValue(opts, 'tracked'), s));
  // slop.maxDiffLines is a target: over it the diff is a flag for the reviewers; over the ceiling it blocks.
  const n = added + removed;
  const target = Number(s.maxDiffLines);
  const ceiling = diffCeiling(s);
  if (n > ceiling) {
    findings.push(slopFinding({ rule: 'diff-too-large', detail: `${n} changed lines, over the ceiling of ${ceiling} (target ${target}). Split the work or cut scope.` }, s.mode));
  } else if (n > target) {
    findings.push(slopFinding({ rule: 'diff-too-large', detail: `${n} changed lines, over the target of ${target} (blocks over ${ceiling}). Check that the diff holds only what the spec asks for.`, severity: 'flag' }, s.mode));
  }
  return { findings, blocking: findings.some(isBlocking), stats: { files: files.length, added, removed } };
}
