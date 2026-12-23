// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
//
// Per-test results: which tests a check ran, and whether each passed, failed or was skipped. The gate reads them from
// the check's own output (node --test, TAP or spec reporter) or from JUnit XML report files the check writes (the
// check's `results` setting). The JUnit format is what most other runners can write: pytest --junitxml, Maven
// Surefire, Gradle, dotnet test with a JUnit logger, go-junit-report or gotestsum, cargo nextest, PHPUnit --log-junit,
// rspec_junit_formatter, jest-junit and vitest --reporter=junit.
import { isOneOf, isPlain, lookup } from './values.mts';
import { normalise } from './markdown.mts';

/** How one test ended. */
export type TestStatus = 'pass' | 'fail' | 'skip';

/** One test a check ran: its name, the suites around it, and how it ended. */
export interface TestResult {
  name: string;
  path: string[];
  status: TestStatus;
  classname?: string;
  file?: string;
}

/** How many tests ended each way. */
export type TestCounts = Record<TestStatus, number>;

/** Where per-test results were read from. */
export type TestSource = 'node-tap' | 'node-spec' | 'junit' | 'trx' | 'go-json';

/** Why no per-test results could be read. */
export type UnreadReason = 'config-invalid' | 'too-many' | 'too-large' | 'no-report' | 'stale-report' | 'report-unreadable' | 'output-unreadable';

/** What readTestResults gives: the tests read and where from, or, when nothing could be read, the reason. */
export type TestResults =
  | { source: TestSource; tests: TestResult[]; counts: TestCounts; reason: null }
  | { source: null; tests: null; counts: null; reason: UnreadReason };

/** The `results` setting of one check, read: its paths, or what is wrong with it. */
export type ResultsSetting = { paths: string[] } | { error: string };

const STATUSES = ['pass', 'fail', 'skip'] as const;
// The problems a caller may report when the report files could not be read at all.
const PROBLEMS = ['config-invalid', 'too-many', 'too-large'] as const;

/** The most tests one check's results may hold; a run with more is treated as unreadable rather than cut short. */
export const MAX_TESTS = 100_000;
/** The most report files, and bytes across them, the gate reads for one check. */
export const MAX_REPORT_FILES = 200;
export const MAX_REPORT_BYTES = 64 * 1024 * 1024;
const MAX_RESULT_PATHS = 20;

const SOURCE_NAMES: Readonly<Record<TestSource, string>> = Object.freeze({
  'node-tap': 'the node --test TAP output',
  'node-spec': 'the node --test spec output',
  junit: 'JUnit XML',
  trx: 'TRX (dotnet test)',
  'go-json': 'the go test -json output',
});

/**
 * Requires: value is the `results` value of one configured check, or undefined when the check has none.
 * Ensures: returns `{ paths: [] }` for undefined or null; `{ paths }` with each entry trimmed and written with forward
 * slashes for a non-blank relative path, or a list of 1 to 20 of them, that never leaves the checkout (no `..` part,
 * no leading `/`, no drive letter); otherwise `{ error }` saying what the value must be.
 */
export function resultsSetting(value: unknown): ResultsSetting {
  if (value === undefined || value === null) return { paths: [] };
  const list = typeof value === 'string' ? [value] : value;
  const error = { error: '`results` must be a relative path inside the checkout (a JUnit XML file, or a folder whose .xml files are read), or a list of 1 to 20 of them' };
  if (!Array.isArray(list) || !list.length || list.length > MAX_RESULT_PATHS) return error;
  const paths: string[] = [];
  for (const raw of list) {
    if (typeof raw !== 'string') return error;
    const p = raw.trim().replaceAll('\\', '/');
    const parts = p.split('/');
    if (!p || p.startsWith('/') || /^[A-Za-z]:/.test(p) || parts.includes('..')) return error;
    paths.push(p);
  }
  return { paths };
}

// ---------------------------------------------------------------- node --test TAP

// A TAP test name: `\#` and `\\` unescaped; an unescaped `#` starts a directive. Returns { name, directive }.
function tapName(raw: string): { name: string; directive: string | null } {
  let name = '';
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === '\\' && (raw[i + 1] === '#' || raw[i + 1] === '\\')) name += raw.charAt(++i);
    else if (raw[i] === '#') return { name: name.trimEnd(), directive: raw.slice(i + 1).trim() };
    else name += raw.charAt(i);
  }
  return { name, directive: null };
}

const TAP_RESULT = /^( *)(ok|not ok) \d+(?: - (.*))?$/;
const TAP_SUBTEST = /^( *)# Subtest: (.*)$/;
const indentOf = (line: string): number => line.length - line.trimStart().length;

// The indent of the innermost open container, or -1 when none is open: an indent is never negative, so -1 is deeper
// than nothing and equal to nothing.
const topIndent = (open: readonly { indent: number }[]): number => open.at(-1)?.indent ?? -1;

// The status a result line gives: SKIP and TODO directives are skips, whether the line says ok or not ok.
function directiveStatus(ok: boolean, directive: string | null): TestStatus {
  if (directive !== null && /^(SKIP|TODO)\b/i.test(directive)) return 'skip';
  return ok ? 'pass' : 'fail';
}

// Every leaf test in node --test TAP output. A subtest with subtests of its own is a container: it is not a test here,
// and its name is part of its children's path. Returns the tests, or null when the output is not node TAP.
function tapTests(lines: readonly string[]): TestResult[] | null {
  if (!lines.some((l) => l.trim() === 'TAP version 13' || l.trim() === 'TAP version 14')) return null;
  const tests: TestResult[] = [];
  const open: { indent: number; name: string; children: boolean }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const sub = TAP_SUBTEST.exec(line);
    if (sub) {
      const indent = (sub[1] ?? '').length;
      while (topIndent(open) >= indent) open.pop();
      open.push({ indent, name: tapName(sub[2] ?? '').name, children: false });
      continue;
    }
    const m = TAP_RESULT.exec(line);
    if (!m) continue;
    const indent = (m[1] ?? '').length;
    // The YAML block after a result line belongs to it: skip it, so nothing inside is read as a result.
    if (lines[i + 1]?.trim() === '---') {
      let j = i + 2;
      while (j < lines.length) {
        const l = lines[j] ?? '';
        if (l.trim() === '...' && indentOf(l) <= indent + 2) break;
        j++;
      }
      i = j;
    }
    while (topIndent(open) > indent) open.pop();
    const mine = topIndent(open) === indent ? open.pop() : null;
    for (const o of open) o.children = true;
    if (mine?.children) continue;
    const { name, directive } = tapName(m[3] ?? '');
    tests.push({ name, path: open.map((o) => o.name), status: directiveStatus(m[2] === 'ok', directive) });
    if (tests.length > MAX_TESTS) return null;
  }
  return tests;
}

// ---------------------------------------------------------------- node --test spec

const SPEC_MARKS: Readonly<Record<string, TestStatus>> = Object.freeze({ '✔': 'pass', '✖': 'fail', '﹣': 'skip' });

// One spec line after its marker, `name (1.2ms) # SKIP`: the name, and the directive or null.
function specName(rest: string): { name: string; directive: string | null } {
  let text = rest;
  let directive: string | null = null;
  const hash = text.lastIndexOf(') # ');
  if (hash !== -1 && /^(SKIP|TODO)\b/i.test(text.slice(hash + 4))) {
    directive = text.slice(hash + 4);
    text = text.slice(0, hash + 1);
  }
  const paren = text.lastIndexOf(' (');
  if (paren !== -1 && text.endsWith('ms)') && /^\d+(\.\d+)?ms\)$/.test(text.slice(paren + 2))) text = text.slice(0, paren);
  return { name: text, directive };
}

// Every leaf test in node --test spec output, up to its `✖ failing tests:` recap, which repeats lines already read.
// `▶ name` opens a container that a line with the same name at the same indent closes. Returns null when the output
// holds no spec result line.
function specTests(lines: readonly string[]): TestResult[] | null {
  const tests: TestResult[] = [];
  const open: { indent: number; name: string }[] = [];
  let seen = false;
  for (const line of lines) {
    if (line === '✖ failing tests:') break;
    const indent = indentOf(line);
    const body = line.slice(indent);
    const mark = body.charAt(0);
    if (body.charAt(1) !== ' ') continue;
    if (mark === '▶') {
      seen = true;
      // Older Node closes a suite with a second `▶ name (1.2ms)` line rather than a ✔ or ✖ one.
      const { name } = specName(body.slice(2));
      while (topIndent(open) > indent) open.pop();
      const top = open.at(-1);
      if (top && top.indent === indent && top.name === name) open.pop();
      else {
        while (topIndent(open) >= indent) open.pop();
        open.push({ indent, name });
      }
      continue;
    }
    const markStatus = lookup(SPEC_MARKS, mark);
    if (markStatus === undefined) continue;
    seen = true;
    const { name, directive } = specName(body.slice(2));
    while (topIndent(open) > indent) open.pop();
    const top = open.at(-1);
    if (top && top.indent === indent && top.name === name) {
      open.pop();
      continue;
    }
    const status = directive !== null ? 'skip' : markStatus;
    tests.push({ name, path: open.map((o) => o.name), status });
    if (tests.length > MAX_TESTS) return null;
  }
  return seen ? tests : null;
}

// ---------------------------------------------------------------- JUnit XML

const ENTITIES: Readonly<Record<string, string>> = Object.freeze({ lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" });

// XML text with its five named entities and numeric character references decoded; an unknown entity stays as written.
function decodeXml(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const amp = text.indexOf('&', i);
    if (amp === -1) return out + text.slice(i);
    out += text.slice(i, amp);
    const semi = text.indexOf(';', amp);
    const ref = semi === -1 ? '' : text.slice(amp + 1, semi);
    let ch: string | null = null;
    const named = lookup(ENTITIES, ref);
    if (named !== undefined) ch = named;
    else if (/^#\d{1,7}$/.test(ref)) ch = codePoint(Number(ref.slice(1)));
    else if (/^#x[0-9A-Fa-f]{1,6}$/.test(ref)) ch = codePoint(parseInt(ref.slice(2), 16));
    if (ch === null) {
      out += '&';
      i = amp + 1;
    } else {
      out += ch;
      i = semi + 1;
    }
  }
  return out;
}

const codePoint = (n: number): string | null => (n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : null);

// The attributes of one start tag's text after its name: { name: value }, or null when a value is not quoted.
function xmlAttributes(text: string): Record<string, string> | null {
  const attrs: Record<string, string> = {};
  let i = 0;
  while (i < text.length) {
    while (i < text.length && /\s/.test(text.charAt(i))) i++;
    if (i >= text.length) break;
    const eq = text.indexOf('=', i);
    if (eq === -1) return null;
    const key = text.slice(i, eq).trim();
    let q = eq + 1;
    while (q < text.length && /\s/.test(text.charAt(q))) q++;
    const quote = text[q];
    if (quote !== '"' && quote !== "'") return null;
    const end = text.indexOf(quote, q + 1);
    if (end === -1 || !key) return null;
    attrs[key] = decodeXml(text.slice(q + 1, end));
    i = end + 1;
  }
  return attrs;
}

// The end of the tag that starts at `start`, past any `>` inside a quoted attribute value; -1 when it never ends.
function tagEnd(text: string, start: number): number {
  let quote: string | null = null;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '>') return i;
  }
  return -1;
}

const SKIPPED_SECTIONS = Object.freeze([['<!--', '-->'], ['<![CDATA[', ']]>'], ['<?', '?>'], ['<!', '>']] as const);

const TRX_SKIPS = ['NotExecuted', 'Inconclusive', 'Pending'] as const;

// A TRX outcome (dotnet test's VSTest TRX logger) as a status: Passed passes; NotExecuted, Inconclusive and Pending
// skip; anything else (Failed, Error, Timeout, Aborted) fails.
const trxStatus = (outcome: unknown): TestStatus => (outcome === 'Passed' ? 'pass' : isOneOf(TRX_SKIPS, outcome) ? 'skip' : 'fail');

// Every testcase in one JUnit XML document: its name, the testsuite names around it, its classname and file when the
// report gives them, and its status (a failure or error child fails it, a skipped child skips it). A TRX document
// (root TestRun) gives each UnitTestResult instead: its testName split at the last dot before any argument list, the
// method as the name and the rest as the classname, and its outcome. Null when the text is not well-formed enough to read: a tag that never ends, a closing tag that does
// not match, or no root element. The array carries `trx`: true when the root element was TestRun.
function junitTests(text: string): (TestResult[] & { trx: boolean }) | null {
  const tests: TestResult[] = [];
  let trx: boolean | null = null;
  const stack: { tag: string; name: string; test: TestResult | null }[] = [];
  let root = false;
  let i = 0;
  while (i < text.length) {
    const lt = text.indexOf('<', i);
    if (lt === -1) break;
    const section = SKIPPED_SECTIONS.find(([open]) => text.startsWith(open, lt));
    if (section) {
      const end = text.indexOf(section[1], lt + section[0].length);
      if (end === -1) return null;
      i = end + section[1].length;
      continue;
    }
    const gt = tagEnd(text, lt + 1);
    if (gt === -1) return null;
    const inner = text.slice(lt + 1, gt);
    i = gt + 1;
    if (inner.startsWith('/')) {
      const tag = inner.slice(1).trim();
      if (!stack.length || stack.at(-1)?.tag !== tag) return null;
      stack.pop();
      continue;
    }
    const selfClosing = inner.endsWith('/');
    const body = selfClosing ? inner.slice(0, -1) : inner;
    const space = body.search(/\s/);
    const tag = space === -1 ? body : body.slice(0, space);
    const attrs = xmlAttributes(space === -1 ? '' : body.slice(space));
    if (!tag || attrs === null) return null;
    if (trx === null) trx = tag === 'TestRun';
    root = true;
    const parentTest = stack.at(-1)?.test ?? null;
    let test: TestResult | null = null;
    if (trx && tag === 'UnitTestResult') {
      const name = attrs.testName ?? '';
      const dot = name.lastIndexOf('.', name.includes('(') ? name.indexOf('(') : name.length);
      test = { name: dot > 0 ? name.slice(dot + 1) : name, path: [], status: trxStatus(attrs.outcome) };
      if (dot > 0) test.classname = name.slice(0, dot);
      tests.push(test);
      if (tests.length > MAX_TESTS) return null;
    } else if (tag === 'testcase') {
      test = { name: attrs.name ?? '', path: stack.filter((s) => s.tag === 'testsuite' && s.name).map((s) => s.name), status: 'pass' };
      if (attrs.classname) test.classname = attrs.classname;
      if (attrs.file) test.file = attrs.file;
      tests.push(test);
      if (tests.length > MAX_TESTS) return null;
    } else if (parentTest && (tag === 'failure' || tag === 'error')) parentTest.status = 'fail';
    else if (parentTest && tag === 'skipped' && parentTest.status !== 'fail') parentTest.status = 'skip';
    if (!selfClosing) stack.push({ tag, name: tag === 'testsuite' ? attrs.name ?? '' : '', test: tag === 'testcase' ? test : parentTest });
  }
  if (!root || stack.length) return null;
  return Object.assign(tests, { trx: trx === true });
}

// ---------------------------------------------------------------- go test -json

// The tests of `go test -json` output (test2json): one JSON object per line, each with an Action. A test's status is
// its last pass, fail or skip; a test with subtests (`TestA` of `TestA/case`) is a container, left out, its name
// going into its subtests' path. Each test's classname is its Package. Null when no line is a test2json event with a
// Test, so other output is not taken for Go's.
function goJsonTests(lines: readonly string[]): TestResult[] | null {
  const last = new Map<string, { pkg: string; test: string; status: TestStatus }>(); // "package\ttest" -> { pkg, test, status }
  let events = 0;
  for (const line of lines) {
    const s = line.trim();
    if (!s.startsWith('{') || !s.endsWith('}')) continue;
    let e: unknown;
    try { e = JSON.parse(s); } catch { continue; }
    if (!isPlain(e) || typeof e.Action !== 'string') continue;
    events++;
    const action = e.Action;
    const name = e.Test;
    if (typeof name !== 'string' || !name || !isOneOf(STATUSES, action)) continue;
    const pkg = typeof e.Package === 'string' ? e.Package : '';
    last.set(`${pkg}\t${name}`, { pkg, test: name, status: action });
    if (last.size > MAX_TESTS) return null;
  }
  if (!events || !last.size) return null;
  const parents = new Set<string>();
  for (const { pkg, test } of last.values()) {
    const parts = test.split('/');
    for (let i = 1; i < parts.length; i++) parents.add(`${pkg}\t${parts.slice(0, i).join('/')}`);
  }
  const tests: TestResult[] = [];
  for (const [key, { pkg, test, status }] of last) {
    if (parents.has(key)) continue;
    const parts = test.split('/');
    tests.push({ name: parts.at(-1) ?? '', path: parts.slice(0, -1), status, ...(pkg ? { classname: pkg } : {}) });
  }
  return tests;
}

// ---------------------------------------------------------------- the whole run

// The counts of a list of tests by status.
function countTests(tests: readonly TestResult[]): TestCounts {
  const counts = { pass: 0, fail: 0, skip: 0 };
  for (const t of tests) counts[t.status]++;
  return counts;
}

/**
 * The per-test results of one check run.
 * Requires: input is `{ out, reports, configured, stale, problem }`: `out` the check's output; `reports` the JUnit
 * XML files this run wrote, `[{ path, text }]`; `configured` true when the check has a `results` setting; `stale` how
 * many files under that setting were left from an earlier run and not read; `problem` the reason the files could not
 * be read at all (`config-invalid`, `too-many`, `too-large`), or null.
 * Ensures: returns `{ source, tests, counts, reason }`. With a `results` setting the tests come only from the reports
 * (`source` 'junit'); without one, from the output, read as node --test TAP and then as spec. `tests` is
 * `[{ name, path, status, classname?, file? }]` with status 'pass', 'fail' or 'skip' (a TODO test is a skip), and
 * `reason` null. When nothing can be read, `source`, `tests` and `counts` are null and `reason` is one of
 * 'config-invalid', 'too-many', 'too-large', 'no-report', 'stale-report', 'report-unreadable' or 'output-unreadable'.
 * Never throws.
 */
export function readTestResults(input: unknown): TestResults {
  const none = (reason: UnreadReason): TestResults => ({ source: null, tests: null, counts: null, reason });
  try {
    const given: Record<string, unknown> = isPlain(input) ? input : {};
    const { out = '', reports = [], configured = false, stale = 0, problem = null } = given;
    if (configured) {
      // The files could not be read at all: one of the three named problems, and anything else as an unreadable report.
      if (problem) return none(isOneOf(PROBLEMS, problem) ? problem : 'report-unreadable');
      const files = Array.isArray(reports) ? reports.filter((r): r is Record<string, unknown> & { text: string } => isPlain(r) && typeof r.text === 'string') : [];
      // Number(stale) > 0 is how `stale > 0` compares any value with a number.
      if (!files.length) return none(Number(stale) > 0 ? 'stale-report' : 'no-report');
      const tests: TestResult[] = [];
      let allTrx = true;
      for (const r of files) {
        const read = junitTests(normalise(r.text));
        if (read === null) return none('report-unreadable');
        allTrx &&= read.trx;
        tests.push(...read);
        if (tests.length > MAX_TESTS) return none('report-unreadable');
      }
      return { source: allTrx ? 'trx' : 'junit', tests, counts: countTests(tests), reason: null };
    }
    const lines = normalise(out).replace(/\x1b\[[0-9;]*m/g, '').split('\n');
    const tap = tapTests(lines);
    if (tap !== null) return { source: 'node-tap', tests: tap, counts: countTests(tap), reason: null };
    const spec = specTests(lines);
    if (spec !== null) return { source: 'node-spec', tests: spec, counts: countTests(spec), reason: null };
    const go = goJsonTests(lines);
    if (go !== null) return { source: 'go-json', tests: go, counts: countTests(go), reason: null };
    return none('output-unreadable');
  } catch {
    return none('output-unreadable');
  }
}

const REASONS: Readonly<Record<string, string>> = Object.freeze({
  'config-invalid': 'the check\'s `results` setting is not valid: it must be a relative path inside the checkout, or a list of 1 to 20 of them',
  'too-many': `the check's \`results\` paths hold more than ${MAX_REPORT_FILES} report files`,
  'too-large': `the check's report files hold more than ${MAX_REPORT_BYTES / 1024 / 1024} MB`,
  'no-report': 'the check wrote no JUnit XML file under its `results` setting. Make the check\'s command write its report there',
  'stale-report': 'the report files under the check\'s `results` setting were left from an earlier run; this run wrote none. Make the check\'s command write its report there',
  'report-unreadable': 'a report file under the check\'s `results` setting is not readable JUnit XML',
});

/**
 * The per-test results line under one check in the gate file, or null when there is nothing to say.
 * Requires: results is what readTestResults returned for the check; configured is true when the check has a
 * `results` setting.
 * Ensures: read results give `  Per-test results: N tests read from <source>: P passed, F failed, S skipped.`; a check
 * with a `results` setting whose results could not be read gives `  WARNING: per-test results unavailable: <why>. Not
 * blocking.`; output with no per-test lines and no `results` setting gives null (many checks are not test runs).
 */
export function renderTestResults(results: unknown, configured: unknown): string | null {
  if (!isPlain(results)) return null;
  if (results.tests) {
    // The results come back from job state: anything that is not what readTestResults gives renders nothing.
    const { tests, counts } = results;
    const from = lookup(SOURCE_NAMES, results.source);
    if (!Array.isArray(tests) || !isPlain(counts) || from === undefined) return null;
    const n = tests.length;
    return `  Per-test results: ${n} test${n === 1 ? '' : 's'} read from ${from}: ${counts.pass} passed, ${counts.fail} failed, ${counts.skip} skipped.`;
  }
  if (!configured) return null;
  const why = lookup(REASONS, results.reason);
  if (why === undefined) return null;
  return `  WARNING: per-test results unavailable: ${why}. Not blocking.`;
}

/** The counts a node --test summary may add to tests, pass and fail. */
export const OPTIONAL_COUNTS = ['cancelled', 'skipped', 'todo'] as const;

/** One of the optional counts. */
export type OptionalCount = typeof OPTIONAL_COUNTS[number];

// `, <n> skipped` and `, <n> todo` (and cancelled) for each optional count above 0, as a check line prints them.
export const optionalCounts = (s: Partial<Record<OptionalCount, number>>): string => OPTIONAL_COUNTS.filter((k) => (s[k] ?? 0) > 0).map((k) => `, ${s[k]} ${k}`).join('');
