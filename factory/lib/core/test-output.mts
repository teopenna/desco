// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
// The node --test summary in a check's output: its counts and failing test names, read by the gate and by routing.
import { normalise } from './markdown.mts';
import { OPTIONAL_COUNTS } from './results.mts';
import type { OptionalCount } from './results.mts';

/** A node --test summary as summarizeTestOutput reads it. `failing` is null when the names cannot be read exactly. */
export interface TestSummary {
  format: 'node-tap' | 'node-spec';
  tests: number;
  pass: number;
  fail: number;
  cancelled?: number;
  skipped?: number;
  todo?: number;
  failing: string[] | null;
}

/** The counts fullPassingRun reads from a summary. */
export type SummaryCounts = Pick<TestSummary, 'tests' | 'pass' | 'fail'> & Partial<Record<OptionalCount, number>>;

// A reviewer may trust this record instead of re-running the suite, so the parser is an allowlist:
// anything it does not recognise exactly gives null (no counts) or `failing: null` (no names).

const SUMMARY_LINE = /^(# |ℹ )(tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) (\d+(?:\.\d+)?)$/;
const SPEC_FAILURE = /^✖ (.+) \(\d+(?:\.\d+)?ms\)$/;
const TAP_FAILURE = /^( *)not ok \d+ - (.*)$/;

// The one summary block holding tests, pass and fail, as a Map; null when there is not exactly one.
function summaryBlock(lines: readonly string[]): { prefix: string; counts: Map<string, number> } | null {
  const blocks: { prefix: string; entries: [string, number][] }[] = [];
  let current: { prefix: string; entries: [string, number][] } | null = null;
  for (const line of lines) {
    const m = SUMMARY_LINE.exec(line);
    const [prefix, key, value] = m ? [m[1] ?? '', m[2] ?? '', m[3] ?? ''] : ['', '', ''];
    if (!m || (key !== 'duration_ms' && value.includes('.'))) { current = null; continue; }
    if (!current || current.prefix !== prefix) blocks.push(current = { prefix, entries: [] });
    current.entries.push([key, Number(value)]);
  }
  const complete = blocks.filter((b) => ['tests', 'pass', 'fail'].every((k) => b.entries.some(([key]) => key === k)));
  const only = complete[0];
  if (complete.length !== 1 || !only) return null;
  const counts = new Map(only.entries);
  return counts.size === only.entries.length ? { prefix: only.prefix, counts } : null;
}

// A TAP test name: `\#` and `\\` unescaped; an unescaped `#` starts a directive. Returns { name, directive } or null.
function tapName(raw: string): { name: string; directive: string | null } {
  let name = '';
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === '\\' && (raw[i + 1] === '#' || raw[i + 1] === '\\')) name += raw[++i];
    else if (raw[i] === '#') return { name: name.trimEnd(), directive: raw.slice(i + 1).trim() };
    else name += raw[i];
  }
  return { name, directive: null };
}

function tapFailures(lines: readonly string[]): string[] | null {
  const names: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = TAP_FAILURE.exec(lines[i] ?? '');
    if (!m) continue;
    const indent = (m[1] ?? '').length;
    const { name, directive } = tapName(m[2] ?? '');
    if (directive !== null) {
      if (/^(TODO|SKIP)\b/i.test(directive)) continue;
      return null; // a directive this parser does not know: the names cannot be trusted
    }
    let excluded = false;
    for (let j = i + 1; j < lines.length && (/^ */.exec(lines[j] ?? '')?.[0] ?? '').length > indent; j++) {
      if (/^ *failureType: '(subtestsFailed|cancelledByParent)'$/.test(lines[j] ?? '')) excluded = true;
    }
    if (!excluded) names.push(name);
  }
  return names;
}

function specFailures(lines: readonly string[]): string[] | null {
  const start = lines.indexOf('✖ failing tests:');
  if (start === -1 || lines.indexOf('✖ failing tests:', start + 1) !== -1) return null;
  const names: string[] = [];
  for (const line of lines.slice(start + 1)) {
    const m = SPEC_FAILURE.exec(line);
    if (m) names.push(m[1] ?? '');
  }
  return names;
}

/**
 * The node --test summary in a check's output (spec or TAP reporter):
 * `{ format, tests, pass, fail, cancelled?, skipped?, todo?, failing }`, or null when the output holds no single,
 * complete summary. `failing` lists the failing tests' names only when they can be read exactly, else null.
 */
export function summarizeTestOutput(text: unknown): TestSummary | null {
  try {
    if (typeof text !== 'string') return null;
    const lines = normalise(text).replace(/\x1b\[[0-9;]*m/g, '').split('\n');
    const block = summaryBlock(lines);
    if (!block) return null;
    const { counts } = block;
    const format = block.prefix === '# ' ? 'node-tap' : 'node-spec';
    const [tests, pass, fail] = [counts.get('tests'), counts.get('pass'), counts.get('fail')];
    // summaryBlock gives only a block holding all three.
    if (tests === undefined || pass === undefined || fail === undefined) return null;
    const optional: Partial<Record<OptionalCount, number>> = {};
    for (const k of OPTIONAL_COUNTS) {
      const n = counts.get(k);
      if (n !== undefined) optional[k] = n;
    }
    let failing: string[] | null;
    if ((optional.cancelled ?? 0) > 0) failing = null;
    else if (fail === 0) failing = [];
    else {
      const names = format === 'node-tap' ? tapFailures(lines) : specFailures(lines);
      failing = names && names.length === fail ? names : null;
    }
    return { format, tests, pass, fail, ...optional, failing };
  } catch {
    return null;
  }
}

// A reviewer may rely on these counts only when at least one test passed and every test that ran is accounted
// for as passed, skipped or todo (node counts them separately), with nothing failed or cancelled.
export function fullPassingRun(s: SummaryCounts): boolean {
  const counts = [s.tests, s.pass, s.fail, ...OPTIONAL_COUNTS.map((k) => s[k] || 0)];
  return counts.every(Number.isSafeInteger) && s.fail === 0 && !s.cancelled && s.pass >= 1
    && s.pass + (s.skipped || 0) + (s.todo || 0) === s.tests;
}
