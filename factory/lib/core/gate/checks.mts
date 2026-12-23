// Part of factory/lib/core.mts, split by area: the gate area, whose index.mts lists its public names. Callers import from core.mts, not from here.
import { LINE_BREAKERS } from '../base.mts';
import { optionalCounts, renderTestResults } from '../results.mts';
import { isObject, isPlain } from '../values.mts';
import { fullPassingRun, summarizeTestOutput } from '../test-output.mts';

export function formatDuration(ms: unknown): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

// ---------------------------------------------------------------- the gate's record of a check
const MAX_NAMES = 20;
const MAX_NAME_LENGTH = 200;


const FULL_SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

/** A check's run as the gate takes it from the builder's record: always a pass, and marked reused. */
export interface ReusedCheckRun {
  cmd: string;
  pass: true;
  code: 0;
  ms: number;
  out: string;
  reused: true;
}

/**
 * The result the gate may take from the builder's own `node factory/bin/checks.mjs` run instead of running `check`
 * again, or null when it must run it. `record` is what checks.mjs wrote: `{ head, clean, results: [{ cmd, pass, code,
 * ms, out }] }`. Reused only when the record names `head` (the commit the gate checks, a full hash), says the tree was
 * clean before and after the run, and holds a passing run (pass true, exit code 0) of exactly `check.cmd`. A failed
 * run is never reused: the gate runs that check itself, so its own output is what the builder sees. Never throws.
 */
export function reusableCheckRun({ record, head, check }: { record?: unknown; head?: unknown; check?: unknown } = {}): ReusedCheckRun | null {
  if (!isPlain(record) || !isPlain(check) || typeof check.cmd !== 'string') return null;
  if (typeof head !== 'string' || !FULL_SHA.test(head) || record.head !== head || record.clean !== true) return null;
  if (!Array.isArray(record.results)) return null;
  const results: unknown[] = record.results;
  const r = results.find((x): x is Record<string, unknown> => isPlain(x) && x.cmd === check.cmd);
  if (!r || r.pass !== true || r.code !== 0 || typeof r.ms !== 'number' || !Number.isFinite(r.ms) || r.ms < 0 || typeof r.out !== 'string') return null;
  // A check with a `results` setting writes report files the record does not keep: the gate runs it, so they are fresh.
  if (check.results !== undefined && check.results !== null) return null;
  return { cmd: check.cmd, pass: true, code: 0, ms: r.ms, out: r.out, reused: true };
}

/** One check's result as the gate file shows it. Every field is read as it comes: a command's result is outside data. */
export interface CheckView {
  cmd?: unknown;
  pass?: unknown;
  code?: unknown;
  ms?: unknown;
  out?: unknown;
  reused?: unknown;
  perTest?: unknown;
  resultsConfigured?: unknown;
}

/** One check's lines in the gate file. The first starts with `- `, every other with two spaces. */
export function renderCheck({ cmd, pass, code, ms, out, reused, perTest, resultsConfigured }: CheckView): string {
  const lines = checkLines({ cmd, pass, code, ms, out, reused });
  const results = renderTestResults(perTest, resultsConfigured === true);
  return results ? `${lines}\n${results}` : lines;
}

function checkLines({ cmd, pass, code, ms, out, reused }: CheckView): string {
  const clean = (s: unknown): string => String(s).replace(LINE_BREAKERS, ' ');
  const from = reused === true ? " Reused the builder's `node factory/bin/checks.mjs` run on this commit." : '';
  const head = `- ${pass ? 'PASS' : 'FAIL'} \`${clean(cmd)}\` (${formatDuration(ms)}). Exit code ${code}.${from}`;
  const s = summarizeTestOutput(out);
  if (!s) return `${head} Test counts unavailable: the output has no node --test summary.`;
  const line = `${head} Tests: ${s.tests} run, ${s.pass} passed, ${s.fail} failed${optionalCounts(s)}.`;
  if (s.failing === null) return `${line} The failing test names could not be read${pass ? '.' : '; see the output below.'}`;
  if (!s.failing.length) return fullPassingRun(s) ? line : `${line} The counts do not describe a full passing run.`;
  const shown = s.failing.slice(0, MAX_NAMES).map((n) => {
    const name = clean(n);
    return `  - ${name.length > MAX_NAME_LENGTH ? `${name.slice(0, MAX_NAME_LENGTH - 1)}…` : name}`;
  });
  if (s.failing.length > MAX_NAMES) shown.push(`  - … and ${s.failing.length - MAX_NAMES} more`);
  return [line, '  Failing tests:', ...shown].join('\n');
}

/** A check is slow when its run took strictly more than this many times its `baselineMs`. */
export const SLOW_FACTOR = 2;

/** checkPace's reading of one check's time against its baseline; `baselineMs` is null unless the baseline is valid. */
export type CheckPace = { state: 'none' | 'invalid'; baselineMs: null } | { state: 'slow' | 'within'; baselineMs: number };

/**
 * How a check result's time `ms` compares with its `baselineMs`: `none` (no baseline: not a plain object, or the key is
 * missing, undefined or null), `invalid` (not a safe integer above 0), `slow` (a finite `ms` over SLOW_FACTOR times it)
 * or `within` (otherwise, including an `ms` that is missing or not finite). Never throws.
 */
export function checkPace(input: unknown): CheckPace {
  if (!isPlain(input) || input.baselineMs === undefined || input.baselineMs === null) return { state: 'none', baselineMs: null };
  const { baselineMs, ms } = input;
  if (typeof baselineMs !== 'number' || !Number.isSafeInteger(baselineMs) || baselineMs <= 0) return { state: 'invalid', baselineMs: null };
  return { state: typeof ms === 'number' && Number.isFinite(ms) && ms > SLOW_FACTOR * baselineMs ? 'slow' : 'within', baselineMs };
}

/**
 * The `## Check timing` section of a gate file: one line per check result that checkPace finds slow or whose baseline
 * it ignores, in input order. '' when there is no such line or `results` is not an array; never throws.
 */
export function renderCheckPace(results: unknown): string {
  if (!Array.isArray(results)) return '';
  const lines: string[] = [];
  for (const r of results) {
    if (!isPlain(r) || typeof r.cmd !== 'string') continue;
    const { state, baselineMs } = checkPace(r);
    const name = `\`${r.cmd.replace(LINE_BREAKERS, ' ')}\`${r.set === 'job' ? " (this job's config)" : ''}`;
    if (state === 'slow') lines.push(`- ${name} took ${formatDuration(r.ms)}, more than twice its baseline of ${formatDuration(baselineMs)}. Not blocking.`);
    if (state === 'invalid') lines.push(`- ${name}: baseline ignored, \`baselineMs\` must be a whole number of milliseconds above 0.`);
  }
  return lines.length ? ['## Check timing', '', ...lines].join('\n') : '';
}

/** How much of a failed check's output the gate file shows: the first failures and the runner's summary. */
export const CHECK_OUTPUT_LINES = { head: 40, tail: 80 };

const outputLines = (text: unknown): string[] => {
  const trimmed = String(text ?? '').trimEnd();
  return trimmed === '' ? [] : trimmed.split(/\r?\n/);
};

/** The text unchanged when it fits in `head` + `tail` lines; otherwise those lines around one line that counts the rest. */
export function headAndTail(text: unknown, { head = CHECK_OUTPUT_LINES.head, tail = CHECK_OUTPUT_LINES.tail }: { head?: unknown; tail?: unknown } = {}): string {
  const size = (v: unknown): number => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : 0);
  const [h, t] = [size(head), size(tail)];
  const lines = outputLines(text);
  const left = lines.length - h - t;
  if (left <= 0) return lines.join('\n');
  return [...lines.slice(0, h), `… ${left} ${left === 1 ? 'line' : 'lines'} left out …`, ...lines.slice(lines.length - t)].join('\n');
}

/** One log file name per failed check, `<stem>-<set>-<name>.log`: unique in the list, and always one safe path segment. */
export function checkLogNames(stem: unknown, results: unknown): string[] {
  if (!Array.isArray(results)) return [];
  const slug = (s: unknown, fallback: string): string => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '') || fallback;
  const field = (r: unknown, key: string): string => {
    const v = isObject(r) ? r[key] : undefined;
    return typeof v === 'string' ? v : '';
  };
  const used = new Set<string>();
  const list: readonly unknown[] = results;
  return list.map((r) => {
    const base = `${slug(stem, 'gate')}-${slug(field(r, 'set'), 'set')}-${slug(field(r, 'name'), 'check')}`;
    let name = `${base}.log`;
    for (let n = 2; used.has(name); n++) name = `${base}-${n}.log`;
    used.add(name);
    return name;
  });
}

/** The gate file's section for one failed check: its trimmed output, then where the full output is. */
export function renderCheckOutput({ cmd, out }: { cmd?: unknown; out?: unknown }, log: unknown): string {
  const count = outputLines(out).length;
  return `### Output of \`${cmd}\`\n\n\`\`\`\n${headAndTail(out)}\n\`\`\`\n\nFull output, ${count} ${count === 1 ? 'line' : 'lines'}: \`${log}\`. It is in the job folder, which is not committed: read it, but never copy its path into anything that leaves this machine (build note, pr.md, comments, lessons).`;
}
