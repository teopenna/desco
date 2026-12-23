// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
//
// Criterion evidence that ran: an acceptance criterion the build note proves with tests counts as proven only when
// each test it quotes ran in this gate's checks and passed. The note quotes test names after a cited file, as the
// builder instructions ask: `test/split.test.mjs` ("splits evenly (#12 AC1)"). The per-test results come from
// readTestResults (results.mts).
import { LINE_BREAKERS } from './base.mts';
import { DEFAULT_CONFIG } from './config/index.mts';
import { languageTestGlobs } from './languages.mts';
import { globMatcher } from './paths.mts';
import { dig, isObject, isOneOf, isPlain, isWhole, lookup } from './values.mts';
import { CRITERION_ITEM, INDENTED, LIST_ITEM, fenced, itemEvidence, noteItems, sectionLines } from './markdown.mts';
import { namedTests } from './regression.mts';
import { documentCitations } from './citations.mts';
import type { CheckMode } from './config-types.mts';

/** One per-test result as the evidence check reads it: readTestResults' TestResult, read loosely. */
export interface RanTest {
  name: string;
  path: readonly unknown[];
  status?: unknown;
  classname?: unknown;
  file?: unknown;
}

/** A test a criterion quotes in the build note: the cited test file and the quoted name. */
export interface QuotedTest {
  path: string;
  test: string;
}

/** How one quoted name fared across the runs. */
export type QuotedStatus = 'passed' | 'failed' | 'skipped' | 'not-run';

/** A quoted test with how it fared, or 'unverified' when no run could speak for its file. */
export interface JudgedTest extends QuotedTest {
  status: QuotedStatus | 'unverified';
}

/** A criterion's status in the evidence check. */
export type CriterionStatus = 'ran-passed' | 'cited-failed' | 'cited-skipped' | 'cited-not-run' | 'no-test-named' | 'unverified';

/** One criterion's row in the evidence check. */
export interface CriterionRow {
  id: string;
  status: CriterionStatus;
  tests: JudgedTest[];
}

/** A finding of the evidence check: its rule is the criterion's status. */
export interface EvidenceFinding {
  rule: CriterionStatus;
  criterion: string;
  message: string;
}

/** What criterionEvidence gives. */
export interface CriterionEvidence {
  mode: CheckMode;
  rows: CriterionRow[];
  findings: EvidenceFinding[];
  readable: boolean;
}

/** One criterion of an evidence record. */
export interface EvidenceCriterion {
  id: string;
  note: string | null;
  files: string[];
  byHand: string | null;
  run: CriterionStatus | null;
  tests: JudgedTest[];
}

/** One check of an evidence record; tests is `{ source, pass, fail, skip }` as the run gave them, or null. */
export interface EvidenceCheck {
  name: string | null;
  cmd: string | null;
  set: string | null;
  code: number | null;
  pass: boolean;
  tests: Record<string, unknown> | null;
}

/** The regression verdict of an evidence record. */
export interface EvidenceRegression {
  rule: string | null;
  reproduced: unknown[];
  missing: unknown[];
}

/** The evidence record of one gate round, as evidenceRecord builds it. */
export interface EvidenceRecord {
  version: typeof EVIDENCE_RECORD_VERSION;
  round: number | null;
  head: string | null;
  base: string | null;
  criteria: EvidenceCriterion[];
  checks: EvidenceCheck[];
  regression: EvidenceRegression | null;
}

/** A criterion the pull request's Evidence section names as not proven by a test that ran and passed. */
export interface Unproven {
  id: string;
  why: string;
}

const MODES: readonly CheckMode[] = Object.freeze(['off', 'flag', 'block']);

/**
 * Requires: nothing; any value is read.
 * Ensures: returns cfg.evidence when it is 'off', 'flag' or 'block', else 'block'.
 */
export function evidenceMode(cfg: unknown): CheckMode {
  const value = isPlain(cfg) ? cfg.evidence : undefined;
  return isOneOf(MODES, value) ? value : 'block';
}

const NODE_TEST_FILE = /\.(?:[cm]?js|jsx|[cm]?ts|tsx)$/i;

/** A run that gave per-test results: where they came from, and the tests. */
interface ReadableRun {
  source: unknown;
  tests: RanTest[];
}

/**
 * Whether a run's per-test results can say that a test in this file did not run.
 * Requires: run is a check run with perTest.tests an array; path is the test file the build note cites.
 * Ensures: true for `node --test` output (node-tap, node-spec) and a JavaScript or TypeScript file; true for JUnit
 * results when one of its tests names the file (`file`) or a classname holding the file's base name (`test_split`
 * in `tests.test_split`, `SplitTests` in `Acme.SplitTests`); false otherwise, so a test of a check that gave no
 * results stays unverified rather than not run.
 */
function speaksFor(run: ReadableRun, path: string): boolean {
  const source = run.source;
  if (source === 'node-tap' || source === 'node-spec') return NODE_TEST_FILE.test(path);
  if (source === 'go-json') return /_test\.go$/.test(path);
  const file = path.replace(/\\/g, '/');
  const stem = (file.split('/').pop() ?? '').replace(/\.[^.]*$/, '').toLowerCase();
  if (!stem) return false;
  return run.tests.some((t) => {
    if (typeof t.file === 'string' && t.file.replace(/\\/g, '/').replace(/^\.\//, '') === file.replace(/^\.\//, '')) return true;
    return typeof t.classname === 'string' && t.classname.toLowerCase().split(/[.:/\\]/).includes(stem);
  });
}

/**
 * What is wrong with the `evidence` key, for job.mjs's start-up check.
 * Requires: nothing; any value is read.
 * Ensures: returns [] for a missing key or one of the three modes, else one problem naming the value as JSON on one line.
 */
export function evidenceConfigProblems(cfg: unknown): string[] {
  const value = isPlain(cfg) ? cfg.evidence : undefined;
  if (value === undefined || isOneOf(MODES, value)) return [];
  return [`evidence must be one of: ${MODES.join(', ')} (it is ${JSON.stringify(value).replace(LINE_BREAKERS, ' ')}).`];
}

// The criterion id each line of the note's Acceptance criteria section belongs to, by 1-based line number, with the
// same item rules as noteItems: an item starts at a column-0 criterion id and goes on over indented lines.
function criterionLines(note: string): Map<number, string> {
  const owner = new Map<number, string>();
  const lines = fenced(note, true).map((l, i) => ({ ...l, n: i + 1 }));
  let id: string | null = null;
  // The id of the item whose indented fence this line is inside, else null.
  let itemFence: string | null = null;
  for (const { line, inFence, opens, n } of sectionLines(lines, 'Acceptance criteria') || []) {
    if (itemFence !== null && inFence && !opens) {
      owner.set(n, itemFence);
      continue;
    }
    itemFence = null;
    if (id && opens && INDENTED.test(line)) {
      itemFence = id;
      owner.set(n, id);
      continue;
    }
    const found = inFence ? undefined : CRITERION_ITEM.exec(line)?.[1];
    if (found !== undefined) id = found.toUpperCase();
    else if (!(id && !inFence && !LIST_ITEM.test(line) && INDENTED.test(line) && line.trim())) id = null;
    if (id) owner.set(n, id);
  }
  return owner;
}

/**
 * The tests each criterion quotes in the build note.
 * Requires: note is the build note's text, or anything else for none.
 * Ensures: returns a Map from criterion id (upper case) to its quoted tests `[{ path, test }]`, distinct, in the
 * note's order. A name counts only when it is quoted in parentheses straight after a cited file on the criterion's
 * own item lines.
 */
export function criterionTests(note: unknown): Map<string, QuotedTest[]> {
  const tests = new Map<string, QuotedTest[]>();
  if (typeof note !== 'string') return tests;
  const owner = criterionLines(note);
  for (const c of documentCitations({ document: 'build-note', text: note })) {
    const id = owner.get(c.line);
    if (c.claim !== 'test' || id === undefined) continue;
    const list = tests.get(id) ?? [];
    if (!list.some((t) => t.path === c.path && t.test === c.test)) list.push({ path: c.path, test: c.test });
    tests.set(id, list);
  }
  return tests;
}

const squash = (s: unknown): string => String(s).replaceAll('\\', '').replace(/\s+/g, ' ').trim();

// The names one result answers to: its own, its suite path joined, and the classname forms JUnit runners print.
function namesOf(t: RanTest): string[] {
  const names = new Set<unknown>([t.name, [...t.path, t.name].join(' > '), [...t.path, t.name].join(' ')]);
  if (t.classname) for (const sep of ['.', '::', ' ', '#']) names.add(`${String(t.classname)}${sep}${t.name}`);
  // A parametrised case answers to its bare name too: pytest's `test_even[2-3]`, an xUnit or NUnit `Rounds(x: 2.5)`.
  for (const open of ['[', '(']) {
    const at = t.name.indexOf(open);
    if (at > 0) {
      names.add(t.name.slice(0, at));
      if (t.classname) names.add(`${String(t.classname)}.${t.name.slice(0, at)}`);
    }
  }
  return [...names].map(squash);
}

/**
 * How one quoted name fared across the runs: 'passed', 'failed', 'skipped' or 'not-run'.
 * Requires: name is the quoted test name; tests is every per-test result of the gate's checks.
 * Ensures: a name matches a result by its own name, its suite path, a JUnit classname form, or a parametrised name
 * without its `[...]`, after backslashes are dropped and spaces collapsed; it also matches every test inside a suite
 * or parent test of that name. Any failing match gives 'failed', else any passing one 'passed', else any match
 * 'skipped', else 'not-run'.
 */
export function quotedTestStatus(name: unknown, tests: readonly RanTest[]): QuotedStatus {
  const want = squash(name);
  const hits = tests.filter((t) => namesOf(t).includes(want) || t.path.some((p, i) => squash(t.path.slice(0, i + 1).join(' > ')) === want || squash(p) === want));
  if (hits.some((t) => t.status === 'fail')) return 'failed';
  if (hits.some((t) => t.status === 'pass')) return 'passed';
  return hits.length ? 'skipped' : 'not-run';
}

const STATUS_OF = Object.freeze({ failed: 'cited-failed', 'not-run': 'cited-not-run', skipped: 'cited-skipped' });
const WORST = ['failed', 'not-run', 'skipped'] as const;

// A per-test result the evidence check can match: a string name and a suite path.
const isRanTest = (t: unknown): t is RanTest => isObject(t) && typeof t.name === 'string' && Array.isArray(t.path);

/**
 * Whether each criterion's quoted tests ran and passed in this gate's checks.
 * Requires: input is `{ spec, note, runs, cfg }`: spec and note the texts checkBuildNote read; runs the gate's check
 * results, each with the `perTest` readTestResults gave; cfg the config, for `evidence` and the test path globs.
 * Ensures: returns `{ mode, rows, findings, readable }`. `readable` is true when at least one run gave per-test
 * results. Each row is `{ id, status, tests }` for a criterion whose note item cites a test file (slop.testPaths or a
 * language's test file names) or quotes a test: status 'ran-passed', 'cited-failed', 'cited-skipped',
 * 'cited-not-run', 'no-test-named' (a test file cited with no name quoted) or 'unverified' (no run gave per-test
 * results), and tests `[{ path, test, status }]`. Every status but 'ran-passed' and 'unverified' is a finding
 * `{ rule, criterion, message }`. Mode 'off' gives no rows. Never throws.
 */
export function criterionEvidence(input: unknown): CriterionEvidence {
  const empty = (mode: CheckMode): CriterionEvidence => ({ mode, rows: [], findings: [], readable: false });
  const given: Record<string, unknown> = isPlain(input) ? input : {};
  const { note, runs } = given;
  const cfg = given.cfg === undefined ? DEFAULT_CONFIG : given.cfg;
  const mode = evidenceMode(cfg);
  try {
    if (mode === 'off' || typeof note !== 'string') return empty(mode);
    const readableRuns: ReadableRun[] = [];
    for (const r of Array.isArray(runs) ? runs : []) {
      const perTest: unknown = isObject(r) ? r.perTest : undefined;
      if (isObject(perTest) && Array.isArray(perTest.tests)) readableRuns.push({ source: perTest.source, tests: perTest.tests.filter(isRanTest) });
    }
    const readable = readableRuns.length > 0;
    const globs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((g): g is string => typeof g === 'string') : []);
    const isTestFile = globMatcher([...globs(dig(cfg, 'slop', 'testPaths') ?? DEFAULT_CONFIG.slop.testPaths), ...languageTestGlobs()]);
    const quoted = criterionTests(note);
    const items = noteItems(sectionLines(fenced(note, true), 'Acceptance criteria') || []);
    const rows: CriterionRow[] = [];
    const findings: EvidenceFinding[] = [];
    for (const id of new Set(items.map((i) => i.id))) {
      const { cites, notMet } = itemEvidence(items.filter((i) => i.id === id));
      const named = quoted.get(id) ?? [];
      if (notMet || (!named.length && !cites.some(isTestFile))) continue;
      if (!named.length) {
        rows.push({ id, status: 'no-test-named', tests: [] });
        findings.push({ rule: 'no-test-named', criterion: id, message: `${id} cites a test file but quotes no test name, so the gate cannot tell which test proves it. Quote each test's name in parentheses after the file, as the file writes it: \`path/to/file\` ("the test name").` });
        continue;
      }
      if (!readable) {
        rows.push({ id, status: 'unverified', tests: named.map((t) => ({ ...t, status: 'unverified' })) });
        continue;
      }
      // A quoted test is judged only against the runs that can speak for its file; else it stays unverified.
      const judged = named.map((t): JudgedTest => {
        const covering = readableRuns.filter((r) => speaksFor(r, t.path));
        return { ...t, status: covering.length ? quotedTestStatus(t.test, covering.flatMap((r) => r.tests)) : 'unverified' };
      });
      const worst = WORST.find((s) => judged.some((t) => t.status === s));
      const status: CriterionStatus = worst ? STATUS_OF[worst] : judged.every((t) => t.status === 'passed') ? 'ran-passed' : 'unverified';
      rows.push({ id, status, tests: judged });
      if (worst) {
        const bad = judged.filter((t) => t.status === worst).map((t) => `"${t.test}"`).join(', ');
        const why = {
          failed: 'failed in this gate\'s checks',
          'not-run': 'is not among the tests this gate\'s checks ran: it was renamed, never runs, or the name is not quoted exactly as the test file writes it',
          skipped: 'was skipped in this gate\'s checks, so it proves nothing',
        }[worst];
        findings.push({ rule: status, criterion: id, message: `${id} quotes ${bad}, which ${why}. Make the test run and pass, or quote the test that does prove ${id}.` });
      }
    }
    return { mode, rows, findings, readable };
  } catch {
    return empty(mode);
  }
}

const cell = (s: unknown): string => String(s).replace(/\|/g, '\\|').replace(LINE_BREAKERS, ' ');
const MAX_ROWS_TESTS = 5;

/**
 * The gate file's `## Acceptance criteria tests` section, or null when there is nothing to show.
 * Requires: result is what criterionEvidence returned.
 * Ensures: null in mode 'off' or with no rows; otherwise a table of each criterion, its status and its quoted tests
 * (at most five shown), a line saying whether findings block, and one bullet per finding.
 */
export function renderCriterionEvidence(result: CriterionEvidence | null | undefined): string | null {
  if (!isPlain(result) || result.mode === 'off' || !Array.isArray(result.rows) || !result.rows.length) return null;
  const testsCell = (r: CriterionRow): string => {
    if (!r.tests.length) return '-';
    const shown = r.tests.slice(0, MAX_ROWS_TESTS).map((t) => `"${cell(t.test)}" ${t.status}`);
    return shown.join('; ') + (r.tests.length > MAX_ROWS_TESTS ? `; and ${r.tests.length - MAX_ROWS_TESTS} more` : '');
  };
  const table = ['| Criterion | Status | Quoted tests |', '|---|---|---|', ...result.rows.map((r) => `| ${cell(r.id)} | ${r.status} | ${testsCell(r)} |`)];
  const lead = result.readable
    ? 'Each quoted test is looked up among the tests this gate\'s checks ran.'
    : 'No check printed results the gate can read per test, so no quoted test could be looked up (unverified). Give the test check a `results` setting, or run node --test (Configuration: checks).';
  const how = result.findings.length
    ? (result.mode === 'block' ? 'These block the gate (evidence: block):' : 'Warnings, not blocking (evidence: flag):')
    : '';
  return ['## Acceptance criteria tests', '', lead, '', table.join('\n'), ...(how ? ['', how, '', result.findings.map((f) => `- ${f.message}`).join('\n')] : [])].join('\n');
}

// ---------------------------------------------------------------- the evidence record of one gate round

/** The version of the evidence record's shape; a reader skips a record of another version. */
export const EVIDENCE_RECORD_VERSION = 1;

const CRITERION_STATUSES: readonly CriterionStatus[] = ['ran-passed', 'cited-failed', 'cited-skipped', 'cited-not-run', 'no-test-named', 'unverified'];
const JUDGED_STATUSES: readonly JudgedTest['status'][] = ['passed', 'failed', 'skipped', 'not-run', 'unverified'];
const isJudgedTest = (t: unknown): t is JudgedTest => isPlain(t) && typeof t.path === 'string' && typeof t.test === 'string' && isOneOf(JUDGED_STATUSES, t.status);
// A row of criterionEvidence's result.
const isCriterionRow = (r: unknown): r is CriterionRow => isPlain(r) && typeof r.id === 'string' && isOneOf(CRITERION_STATUSES, r.status) && Array.isArray(r.tests) && r.tests.every(isJudgedTest);

/**
 * The evidence record of one gate round, which the gate writes to `evidence-<round>.json` in the job folder.
 * Requires: input is `{ round, head, base, rows, criteria, checks, regression }`: rows checkBuildNote's rows, criteria
 * what criterionEvidence returned (or null when the checks did not run), checks the check results with their
 * `perTest`, regression `{ rule, reproduced, missing }` or null.
 * Ensures: returns a plain object that JSON keeps whole: `{ version, round, head, base, criteria, checks, regression }`.
 * Each criterion is `{ id, note, files, byHand, run, tests }`: note the build-note status ('proven', 'by-hand',
 * 'unproven', 'missing' or 'not-met'), run the criterion-test status or null when it has none, tests its quoted tests
 * with how each fared. Each check is `{ name, cmd, set, code, pass, tests }`, tests `{ source, pass, fail, skip }` or
 * null when the run gave no per-test results. Never throws.
 */
export function evidenceRecord(input: unknown): EvidenceRecord {
  const given: Record<string, unknown> = isPlain(input) ? input : {};
  const { round = null, head = null, base = null, rows = [], criteria = null, checks = [], regression = null } = given;
  const criteriaRows = isObject(criteria) && Array.isArray(criteria.rows) ? criteria.rows.filter(isCriterionRow) : [];
  const byId = new Map<unknown, CriterionRow>(criteriaRows.map((r) => [r.id, r]));
  const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
  return {
    version: EVIDENCE_RECORD_VERSION,
    round: typeof round === 'number' && Number.isSafeInteger(round) ? round : null,
    head: str(head),
    base: str(base),
    criteria: (Array.isArray(rows) ? rows : []).filter(isPlain).map((r) => {
      const run = byId.get(r.id);
      return {
        id: String(r.id),
        note: str(r.status),
        files: Array.isArray(r.files) ? r.files.filter((f): f is string => typeof f === 'string') : [],
        byHand: str(r.byHand),
        run: run ? run.status : null,
        tests: run ? run.tests.map((t) => ({ path: t.path, test: t.test, status: t.status })) : [],
      };
    }),
    checks: (Array.isArray(checks) ? checks : []).filter(isPlain).map((c) => {
      const perTest = c.perTest;
      return {
        name: str(c.name),
        cmd: str(c.cmd),
        set: str(c.set),
        code: isWhole(c.code) ? c.code : null,
        pass: c.pass === true,
        tests: isObject(perTest) && Array.isArray(perTest.tests) ? { source: perTest.source, ...(isObject(perTest.counts) ? perTest.counts : {}) } : null,
      };
    }),
    regression: isPlain(regression) ? {
      rule: str(regression.rule),
      reproduced: Array.isArray(regression.reproduced) ? regression.reproduced : [],
      missing: Array.isArray(regression.missing) ? regression.missing : [],
    } : null,
  };
}

const NOTE_WHY = Object.freeze({ 'by-hand': 'verified by hand', unproven: 'its evidence is missing', missing: 'no item in the build note', 'not-met': 'marked not met' });

/** A criterion of an evidence record as renderEvidenceSummary reads it. */
interface ReadCriterion {
  id: string;
  note?: unknown;
  files: unknown[];
  run: string | null;
  tests: Record<string, unknown>[];
}

/** A check's per-test counts as renderEvidenceSummary reads them. */
interface ReadCounts {
  pass: number;
  fail: number;
  skip: number;
}

const isReadCriterion = (c: unknown): c is ReadCriterion => isPlain(c) && typeof c.id === 'string' && (c.run === null || typeof c.run === 'string') && Array.isArray(c.files) && Array.isArray(c.tests) && c.tests.every(isPlain);
const isReadCounts = (t: unknown): t is ReadCounts => isPlain(t) && typeof t.pass === 'number' && typeof t.fail === 'number' && typeof t.skip === 'number';
// A check reads when it has no per-test counts or has all three.
const isReadCheck = (c: unknown): c is Record<string, unknown> => isPlain(c) && (!c.tests || isReadCounts(c.tests));

/**
 * The pull request's `### Evidence` section, built from an evidence record and nothing the builder wrote.
 * Requires: record is a parsed evidence-<round>.json, or anything else.
 * Ensures: returns null for anything but a record of this version; otherwise `{ text, unproven }`: text the section,
 * a table of each criterion with what proves it and how its quoted tests fared, a line per check with per-test
 * results, the regression verdict, and a closing line naming every criterion not proven by a test that ran and
 * passed; unproven those criteria as `{ id, why }`, plus `{ id: 'regression', why }` when a bug fix's regression
 * test fails on the base only because it never ran there. A record whose criteria, checks or regression do not have
 * the shape evidenceRecord writes also gives null.
 */
export function renderEvidenceSummary(record: unknown): { text: string; unproven: Unproven[] } | null {
  if (!isPlain(record) || record.version !== EVIDENCE_RECORD_VERSION || !Array.isArray(record.criteria)) return null;
  const criteria = record.criteria;
  if (!criteria.every(isReadCriterion)) return null;
  const allChecks = Array.isArray(record.checks) ? record.checks : [];
  if (!allChecks.every(isReadCheck)) return null;
  const r = record.regression;
  if (r !== null && r !== undefined && !(isPlain(r) && Array.isArray(r.reproduced) && Array.isArray(r.missing))) return null;
  const unproven: Unproven[] = [];
  const proof = (c: ReadCriterion): string => {
    if (c.run) return c.tests.length ? 'tests' : 'a test file';
    if (c.note === 'by-hand') return 'by hand';
    return c.files.length ? c.files.map((f) => `\`${cell(f)}\``).join(', ') : '-';
  };
  const rows = criteria.map((c) => {
    const noteWhy = c.run ? undefined : lookup(NOTE_WHY, c.note);
    if (c.run && c.run !== 'ran-passed') unproven.push({ id: c.id, why: c.run });
    else if (noteWhy !== undefined) unproven.push({ id: c.id, why: noteWhy });
    const tests = c.tests.length ? c.tests.slice(0, MAX_ROWS_TESTS).map((t) => `"${cell(t.test)}" ${String(t.status)}`).join('; ') + (c.tests.length > MAX_ROWS_TESTS ? `; and ${c.tests.length - MAX_ROWS_TESTS} more` : '') : '-';
    return `| ${cell(c.id)} | ${proof(c)} | ${tests} |`;
  });
  const checks: string[] = [];
  for (const c of allChecks) {
    const t = c.tests;
    if (isReadCounts(t)) checks.push(`- \`${cell(c.cmd)}\`: ${t.pass + t.fail + t.skip} tests read, ${t.pass} passed, ${t.fail} failed, ${t.skip} skipped.`);
  }
  let regression = '';
  if (isPlain(r) && Array.isArray(r.reproduced) && Array.isArray(r.missing)) {
    if (r.rule === 'reproduced') regression = r.reproduced.length ? `Regression test: reproduced by ${namedTests(r.reproduced)}.` : 'Regression test: reproduced, judged by exit code.';
    else if (r.rule === 'not-reproduced-by-test') {
      regression = `Regression test: not reproduced by a test; ${r.missing.length ? `${namedTests(r.missing)} did not run on the base code` : 'the base run failed outside the tests'}.`;
      unproven.push({ id: 'regression', why: 'the regression test fails on the base only because it never ran there' });
    } else if (r.rule) regression = `Regression test: ${cell(r.rule)}.`;
  }
  const at = typeof record.head === 'string' ? ` on ${record.head.slice(0, 7)}` : '';
  const closing = unproven.length
    ? `**Not proven by a test that ran and passed:** ${unproven.map((u) => `${cell(u.id)} (${cell(u.why)})`).join(', ')}.`
    : 'Every criterion with a test is proven by a test that ran and passed.';
  const text = [
    '### Evidence',
    '',
    `Built from \`evidence-${String(record.round ?? '?')}.json\`, which the gate wrote${at}; the builder does not write it.`,
    '',
    '| Criterion | Proven by | Quoted tests |',
    '|---|---|---|',
    ...rows,
    ...(checks.length ? ['', ...checks] : []),
    ...(regression ? ['', regression] : []),
    '',
    closing,
  ].join('\n');
  return { text, unproven };
}
