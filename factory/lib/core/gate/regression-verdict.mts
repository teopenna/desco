// Part of factory/lib/core.mts, split by area: the gate area, whose index.mts lists its public names. Callers import from core.mts, not from here.
import { LINE_BREAKERS } from '../base.mts';
import { readTestResults } from '../results.mts';
import { isOneOf, isPlain } from '../values.mts';
import { namedTests, regressionByTest } from '../regression.mts';
import type { RegressionByTest, RegressionRun } from '../regression.mts';
import type { TestResult, TestResults } from '../results.mts';

/** The regression check's rules that fail the gate. */
type RegressionFailure = 'no-test' | 'unsafe-path' | 'fails-on-branch' | 'passes-on-base';

// The regression check's rules that fail the gate.
export const REGRESSION_FAILURES: readonly RegressionFailure[] = ['no-test', 'unsafe-path', 'fails-on-branch', 'passes-on-base'];

/** The plan rules decideRegressionTest judges; any other plan gives `not-bug`. */
const JUDGED_PLANS = ['not-configured', 'config-invalid', 'no-test', 'unsafe-path', 'run'] as const;

/** The regression check's verdict on a bug job, as decideRegressionTest names it. */
export type RegressionRule = 'not-bug' | 'not-configured' | 'config-invalid' | 'base-setup-failed' | 'reproduced' | 'not-reproduced-by-test' | RegressionFailure;

/** decideRegressionTest's answer: whether the gate passes it, the rule, the "Must fix" reason, and the gate file section. */
export interface RegressionVerdict {
  pass: boolean;
  rule: RegressionRule;
  reason: string | null;
  section: string | null;
  byTest?: RegressionByTest;
}

const TEST_STATUSES = ['pass', 'fail', 'skip'] as const;
/** Is `t` one test as readTestResults gives it: a name, the suites around it and how it ended? */
const isTestResult = (t: unknown): t is TestResult => isPlain(t) && typeof t.name === 'string' && Array.isArray(t.path)
  && t.path.every((p) => typeof p === 'string') && isOneOf(TEST_STATUSES, t.status);

/** One run's per-test results for regressionByTest: its tests when every one is a test result, else none. */
const regressionRun = (results: Record<string, unknown> | TestResults | null): RegressionRun | null => {
  if (results === null) return null;
  const { tests } = results;
  return { tests: Array.isArray(tests) && tests.every(isTestResult) ? tests : null };
};

/**
 * The regression check's verdict on `regressionPlan`'s `plan` and the two runs: `branch` is `{ code, out }` or null,
 * `base` is `{ code, out }`, `{ setupFailed: { cmd, code } }` or null. Returns `{ pass, rule, reason, section }`: the
 * reason for the gate file's "Must fix" list when it fails, and its `## Regression test` section (null for `not-bug`).
 * Never throws: anything but a plan regressionPlan can return gives the `not-bug` result.
 */
export function decideRegressionTest(input: unknown): RegressionVerdict {
  const notBug: RegressionVerdict = { pass: true, rule: 'not-bug', reason: null, section: null };
  try {
    if (!isPlain(input) || !isPlain(input.plan)) return notBug;
    const { plan, branch, base, baseRef, baseSha, roots } = input;
    if (!isOneOf(JUDGED_PLANS, plan.rule)) return notBug;
    const line = (v: unknown): string => String(v).replace(LINE_BREAKERS, ' ');
    const code = (run: unknown): number | null => (isPlain(run) && typeof run.code === 'number' && Number.isInteger(run.code) ? run.code : null);
    const files = Array.isArray(plan.files) ? plan.files.filter((f): f is string => typeof f === 'string') : [];
    const list = files.map((f) => `\`${line(f)}\``).join(', ');
    const cmd = typeof plan.cmd === 'string' ? line(plan.cmd) : '?';
    const at = `${typeof baseRef === 'string' && baseRef ? line(baseRef) : 'the base'} at ${typeof baseSha === 'string' && baseSha ? line(baseSha.slice(0, 7)) : 'an unknown commit'}`;
    const setup = isPlain(base) && isPlain(base.setupFailed) ? base.setupFailed : null;
    let rule: Exclude<RegressionRule, 'not-bug'>;
    if (plan.rule === 'run') {
      if (code(branch) !== 0) rule = 'fails-on-branch';
      else if (setup) rule = 'base-setup-failed';
      else rule = code(base) !== null && code(base) !== 0 ? 'reproduced' : 'passes-on-base';
    } else rule = plan.rule;
    // A base run that fails proves the bug only through a test that ran there and failed: a test file that does not
    // load on the base code (it imports what the fix adds) fails the run without testing anything.
    const perTest = (run: unknown): Record<string, unknown> | TestResults | null => (isPlain(run) ? (isPlain(run.perTest) ? run.perTest : readTestResults({ out: run.out })) : null);
    const byTest: RegressionByTest = rule === 'reproduced' ? regressionByTest({ branch: regressionRun(perTest(branch)), base: regressionRun(perTest(base)), roots: Array.isArray(roots) ? roots : undefined }) : { judged: false };
    if (byTest.judged && !byTest.reproduced.length) rule = 'not-reproduced-by-test';
    // The whole suite failing on the base with no per-test results there, while the branch run gave them, is a build
    // that broke: a compiled test file that calls what the fix adds does not compile against the base code.
    const baseUnread = rule === 'reproduced' && plan.mode === 'suite' && !byTest.judged && Array.isArray(perTest(branch)?.tests) && !Array.isArray(perTest(base)?.tests);
    if (baseUnread) rule = 'not-reproduced-by-test';
    const reasons: Readonly<Record<RegressionFailure, string>> = {
      'no-test': 'Regression check (no-test): this is a bug job, but the branch adds or changes no test file. Add a test that fails without the fix and passes with it.',
      'unsafe-path': `Regression check (unsafe-path): the gate cannot pass ${list} to a shell command on every system. Rename each so that every part of its path is non-empty, holds only ASCII letters, digits, ".", "_" and "-", does not start with "-", and is not "." or "..".`,
      'fails-on-branch': `Regression check (fails-on-branch): the regression test files (${list}) fail on the branch: \`${cmd}\` exited with code ${code(branch) ?? '?'}. Make them pass with the fix. If the command cannot run these files, a human must fix \`regression\` in factory/factory.config.json on the base branch.`,
      'passes-on-base': `Regression check (passes-on-base): the regression test files (${list}) pass on ${at} with the fix left out, so they do not reproduce the bug. Change them so that at least one test fails without the fix and passes with it.`,
    };
    const notRun = 'WARNING: this is a bug job, but the regression check did not run: ';
    const verdicts: Readonly<Record<Exclude<RegressionRule, 'not-bug' | RegressionFailure>, string>> = {
      reproduced: 'PASS: the regression test files fail on the base code and pass on the branch.',
      'not-configured': `${notRun}\`regression.cmd\` is not set in factory/factory.config.json on the base branch. Set it to a command that runs only the test files put in place of \`{files}\`, such as \`node --test {files}\`, or to the project's whole test command (\`dotnet test\`, \`mvn test\`, \`go test -json ./...\`), which then runs on the base code with the branch's test files laid over it.`,
      'config-invalid': `${notRun}\`regression\` in factory/factory.config.json on the base branch is not valid. \`regression.cmd\` must be null or a non-blank string holding \`{files}\` at most once, \`regression.paths\` null or a non-empty list of non-empty strings, and \`regression.results\` null or a relative path inside the checkout, or a list of 1 to 20 of them.`,
      'base-setup-failed': 'WARNING: this is a bug job, but the regression check did not finish: a setup command failed on the base code, so the test files were not run there.',
      'not-reproduced-by-test': `WARNING: the regression test files fail on the base code, but no test in them fails there by its own assertion: ${baseUnread ? 'the base run gave no per-test results while the branch run did, so the build most likely broke there (a test file that calls what the fix adds does not compile against the base code)' : byTest.judged && byTest.missing.length ? `${namedTests(byTest.missing)} did not run on the base code at all (a test file that does not load there, for example because it imports what the fix adds, fails without testing anything)` : 'the base run failed outside the tests'}. Write the regression test against code the base already has, so that it fails there and passes with the fix. Not blocking.`,
    };
    const failed = isOneOf(REGRESSION_FAILURES, rule);
    const pass = !failed;
    const reason = isOneOf(REGRESSION_FAILURES, rule) ? reasons[rule] : null;
    const details: string[] = [];
    if (files.length) details.push(`- Files: ${list}`);
    if (typeof plan.cmd === 'string') details.push(`- Command: \`${cmd}\``);
    if (plan.mode === 'suite') details.push('- Runs the whole suite: on the base code, with the files above laid over it, the tests are compared one by one.');
    if (plan.rule === 'run') details.push(`- On the branch: exit code ${code(branch) ?? '?'}`);
    if ((rule === 'reproduced' || rule === 'passes-on-base' || rule === 'not-reproduced-by-test') && code(base) !== null) details.push(`- On ${at}: exit code ${code(base)}`);
    if (rule === 'reproduced' && byTest.judged) details.push(`- Reproduced by: ${namedTests(byTest.reproduced)}`);
    if (rule === 'reproduced' && !byTest.judged) details.push('- Judged by exit code: the per-test results of the two runs could not both be read.');
    if (rule === 'base-setup-failed' && setup) details.push(`- On ${at}: setup \`${typeof setup.cmd === 'string' ? line(setup.cmd) : '?'}\` exit code ${Number.isInteger(setup.code) ? setup.code : '?'}`);
    const verdict = isOneOf(REGRESSION_FAILURES, rule) ? `FAIL: ${reason}` : verdicts[rule];
    const section = ['## Regression test', '', verdict, ...(details.length ? ['', details.join('\n')] : [])].join('\n');
    return { pass, rule, reason, section, byTest };
  } catch {
    return notBug;
  }
}
