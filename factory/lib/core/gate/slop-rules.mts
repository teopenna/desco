// Part of factory/lib/core.mts, split by area: the gate area, whose index.mts lists its public names. Callers import from core.mts, not from here.
import { PatternError, compilePattern } from '../../linear-match.mts';
import { globToRegExp } from '../paths.mts';
import { isObject, isOneOf, isPlain } from '../values.mts';
import { SECRET_RULES } from '../secrets.mts';
import type { LinearPattern } from '../../linear-match.mts';

// CI pipeline files, and scripts and git hook files, matched case-insensitively. Constants, not config keys, like
// SNAPSHOT_PATHS: adding a key later is additive, removing one breaks configs.
const PIPELINE_PATHS: readonly string[] = Object.freeze(['.github/workflows/**', '.gitlab-ci.yml', '**/.gitlab-ci.yml', '.gitlab/ci/**', '.circleci/**',
  'azure-pipelines.yml', '**/azure-pipelines.yml', 'bitbucket-pipelines.yml', 'Jenkinsfile', '**/Jenkinsfile']);
const SCRIPT_PATHS: readonly string[] = Object.freeze(['**/*.sh', '**/*.bash', '**/*.ps1', '**/package.json', '**/Makefile', '**/GNUmakefile', '**/*.mk',
  '.husky/**', '.githooks/**', '.pre-commit-config.yaml', 'lefthook.yml', 'lefthook.yaml']);

/** What a scope admits: test files (`tests`), comment lines (`comments`) and, when present, only files on `paths`. */
interface Scope {
  tests: boolean;
  comments: boolean;
  paths?: readonly string[];
}

type ScopeName = 'code' | 'code-outside-tests' | 'code-statements' | 'statements-outside-tests' | 'pipeline' | 'pipeline-or-script';

// What a SUPPRESSION_RULES row may look at. Every scope skips prose files (PROSE_PATH): the rows match code syntax, and
// in prose they match documentation of a marker, not a lowered bar. `tests: false` skips paths on slop.testPaths;
// `comments: false` skips lines matching COMMENT_LINE; `paths`, when present, admits only files on that glob list.
// A row naming any other scope throws when core.mts loads.
export const SCOPES: Readonly<Record<ScopeName, Scope>> = Object.freeze({
  code: { tests: true, comments: true },
  'code-outside-tests': { tests: false, comments: true },
  'code-statements': { tests: true, comments: false },
  'statements-outside-tests': { tests: false, comments: false },
  pipeline: { tests: true, comments: false, paths: PIPELINE_PATHS },
  'pipeline-or-script': { tests: true, comments: false, paths: Object.freeze([...PIPELINE_PATHS, ...SCRIPT_PATHS]) },
});

/** How a slop finding counts: a block fails the gate when `slop.mode` is `fail`; a flag goes to the reviewers. */
export type Severity = 'block' | 'flag';

export const SEVERITIES: readonly Severity[] = ['block', 'flag'];

/** A row of SUPPRESSION_RULES: [rule, pattern, scope, severity]; no severity is a block. */
type SuppressionRow = readonly [rule: string, pattern: RegExp, scope: ScopeName, severity?: Severity];

/**
 * Throws on a [rule, pattern, scope, severity] row whose scope is not one of SCOPES, or whose severity is neither left
 * out (a block) nor one of SEVERITIES, so a typo fails at import, not silently.
 */
export function checkSlopScopes(rows: Iterable<readonly unknown[]>): void {
  for (const [rule, , scope, severity] of rows) {
    if (typeof scope !== 'string' || !Object.hasOwn(SCOPES, scope)) throw new Error(`unknown scope ${JSON.stringify(scope)} in slop rule ${rule}`);
    if (severity !== undefined && !isOneOf(SEVERITIES, severity)) throw new Error(`unknown severity ${JSON.stringify(severity)} in slop rule ${rule}`);
  }
}

// Ways an agent gets to green by lowering the bar instead of meeting it: [rule, pattern, scope, severity]. The first
// row that is not skipped by its scope and matches a line gives that line's one finding; a row with no severity
// blocks. A rule may span rows with other scopes.
export const SUPPRESSION_RULES: readonly SuppressionRow[] = [
  ['lint-suppression', /eslint-disable|biome-ignore|#\s*noqa|#\s*pylint:\s*disable|\/\/\s*nolint/, 'code'],
  ['type-suppression', /@ts-ignore|@ts-nocheck|#\s*type:\s*ignore/, 'code'],
  ['skipped-test', /\b(?:it|test|describe)\.skip\(|\bx(?:it|describe)\(|@pytest\.mark\.skip|@unittest\.skip|\bt\.Skip\(|@Disabled\b|@Ignore\b/, 'code'],
  ['focused-test', /\b(?:it|test|describe)\.only\(|\bf(?:it|describe)\(/, 'code'],
  ['lint-suppression', /@SuppressWarnings\b|#\s*rubocop:\s*(?:disable|todo)\b/, 'code'],
  ['type-suppression', /@ts-expect-error/, 'code-outside-tests'],
  ['skipped-test', /^\s*#\[ignore\b/, 'code'],
  ['coverage-exclusion', /\bistanbul\s+ignore\b|\bc8\s+ignore\b|#\s*pragma:?\s*no\s*cover\b/i, 'code'],
  // The JS statement only when it is the whole line (`if (x) debugger;` is missed on purpose); Rust's dbg macro anywhere.
  ['debugger-statement', /^\s*debugger\s*(?:;\s*)?(?:\/\/.*)?$/, 'code-statements'],
  ['debugger-statement', /(?<![\w.$])dbg!\(/, 'code-statements'],
  // Rust's todo and unimplemented macros.
  ['stub-marker', /(?<![\w.$])(?:todo|unimplemented)!\(/, 'statements-outside-tests'],
  // Python's raise of NotImplementedError, bare or called. A flag: it is also how an abstract method is written.
  ['stub-marker', /^\s*raise\s+NotImplementedError\b/, 'statements-outside-tests', 'flag'],
  // C#'s NotImplementedException.
  ['stub-marker', /(?<![\w.$])throw\s+new\s+NotImplementedException\b/, 'statements-outside-tests'],
  // A statement that throws or raises with a message ending "not (yet) implemented"; only the first string literal is read.
  ['stub-marker', /^\s*(?:throw|raise)\b[^'"`]*['"`][^'"`]*?\bnot\s+(?:yet\s+)?implemented(?:\s+yet)?[.!]?\s*['"`]/i, 'statements-outside-tests'],
  // A CI step or job allowed to fail, with a literal true.
  ['gate-bypass', /^\s*(?:-\s*)?(?:continue-on-error|continueOnError|allow_failure)\s*:\s*['"]?(?:true|True|TRUE)['"]?\s*(?:#.*)?$/, 'pipeline'],
  // git's no-verify flag, not part of a longer flag, on a line that does not name cargo (Cargo has its own flag of that spelling).
  ['gate-bypass', /^(?!.*(?<![\w-])cargo\b).*?(?<![\w-])--no-verify(?![\w-])/, 'pipeline-or-script'],
  // The bracketed skip-CI commit markers. A flag: release bots and `if:` conditions use them legitimately.
  ['gate-bypass', /\[(?:skip ci|ci skip|no ci|skip actions|actions skip)\]/i, 'pipeline-or-script', 'flag'],
];
checkSlopScopes(SUPPRESSION_RULES);

/** Every rule name scanDiff can emit, and `threshold-lowered`, kept for a built-in flag (#22). slop.rules may not reuse one. */
export const BUILTIN_RULES: readonly string[] = Object.freeze([...new Set([...SECRET_RULES, ...SUPPRESSION_RULES].map(([name]) => name)),
  'oversized-new-file', 'test-cases-removed', 'assertions-removed', 'unlisted-test-edit', 'swallowed-error', 'snapshot-without-test', 'added-dependency',
  'dependency-without-lockfile', 'deleted-test-file', 'merge-leftover-file', 'diff-too-large', 'threshold-lowered', 'invalid-slop-rule']);
export const MAX_SLOP_RULES = 50;
const RULE_KEYS = ['name', 'pattern', 'paths', 'message', 'severity'];
const RULE_NAME = /^[a-z][a-z0-9-]{0,63}$/;
const nonBlank = (x: unknown): x is string => typeof x === 'string' && x.trim() !== '';

// A compiled pattern, or the PatternError that refused it. Any other error is a bug and propagates.
export function attempt(source: unknown): LinearPattern | PatternError {
  try {
    return compilePattern(source);
  } catch (err) {
    if (err instanceof PatternError) return err;
    throw err;
  }
}

/** One of a project's slop rules, ready to run: `test` reads one added line, `admits` one path. */
export interface CompiledSlopRule {
  name: string;
  severity: Severity;
  message: string;
  test: (text: unknown) => boolean;
  admits: (path: string) => boolean;
}

/** A slop.rules entry the gate refuses: its index and name (null when the whole list is refused or it has none), and why. */
export interface SlopRuleProblem {
  index: number | null;
  name: string | null;
  error: string;
}

/** compileSlopRules' answer: the rules that run, and one problem per entry refused. */
export interface SlopRules {
  rules: CompiledSlopRule[];
  problems: SlopRuleProblem[];
}

/** One slop.rules entry as `{ rule }`, or `{ error }` for the first check it fails. `earlier` holds the entries before it. */
function slopRule(entry: unknown, earlier: readonly unknown[]): { rule: CompiledSlopRule } | { error: string } {
  const fail = (error: string): { error: string } => ({ error });
  if (!isPlain(entry)) return fail('must be an object');
  const unknown = Object.keys(entry).find((k) => !RULE_KEYS.includes(k));
  if (unknown !== undefined) return fail(`unknown key ${JSON.stringify(unknown)}`);
  const { name, pattern, paths, message, severity } = entry;
  if (typeof name !== 'string' || !RULE_NAME.test(name)) return fail(`name must match ${RULE_NAME.source}`);
  if (BUILTIN_RULES.includes(name)) return fail(`name ${JSON.stringify(name)} is a built-in rule`);
  const j = earlier.findIndex((e) => isPlain(e) && e.name === name);
  if (j >= 0) return fail(`name ${JSON.stringify(name)} is also used by slop.rules[${j}]`);
  if (!isOneOf(SEVERITIES, severity)) return fail('severity must be "block" or "flag"');
  if (!nonBlank(message)) return fail('message must be a non-blank string');
  let globList: string[] = [];
  if (paths !== undefined) {
    if (!(Array.isArray(paths) && paths.length && paths.every(nonBlank))) return fail('paths must be a non-empty list of non-blank strings');
    globList = paths;
  }
  if (typeof pattern !== 'string' || !pattern) return fail('pattern must be a non-empty string');
  const matcher = attempt(pattern);
  if (matcher instanceof PatternError) return fail(`pattern: ${matcher.message}`);
  if (matcher.test('')) return fail('pattern matches an empty line, so it would fire on every line');
  const globs: LinearPattern[] = [];
  for (const [k, glob] of globList.entries()) {
    const g = attempt(globToRegExp(glob).source);
    if (g instanceof PatternError) return fail(`paths[${k}]: ${g.message}`);
    globs.push(g);
  }
  const admits = (path: string): boolean => !globs.length || globs.some((g) => g.test(path.replace(/\\/g, '/')));
  return { rule: { name, severity, message, test: matcher.test, admits } };
}

/** Config slop rules ready to run, and one problem per entry the gate refuses. Pure; never throws. */
export function compileSlopRules(rules: unknown): SlopRules {
  const whole = (error: string): SlopRules => ({ rules: [], problems: [{ index: null, name: null, error }] });
  if (rules === undefined) return { rules: [], problems: [] };
  if (!Array.isArray(rules)) return whole('slop.rules must be a list');
  if (rules.length > MAX_SLOP_RULES) return whole(`slop.rules has ${rules.length} entries; at most ${MAX_SLOP_RULES}`);
  const out: SlopRules = { rules: [], problems: [] };
  const list: readonly unknown[] = rules;
  list.forEach((entry, index) => {
    let name: string | null = null;
    let checked: { rule: CompiledSlopRule } | { error: string };
    try {
      const given = isObject(entry) ? entry.name : undefined;
      name = typeof given === 'string' ? given : null;
      checked = slopRule(entry, list.slice(0, index));
    } catch (err) {
      const message = isObject(err) ? err.message : undefined;
      checked = { error: `could not be read: ${message ?? err}` };
    }
    if ('rule' in checked) out.rules.push(checked.rule);
    else out.problems.push({ index, name, error: checked.error });
  });
  return out;
}
