// Part of factory/lib/core.mts: the routing area (#576), whose public names routing/index.mts lists.
// What a job's own branch config adds at the gate, a replaced check, and how main's rules and the job's combine.
// Callers import from core.mts, not from here.
import { DEFAULT_CONFIG, mergeConfig } from '../config/index.mts';
import { slopValue } from '../paths.mts';
import { optionalCounts, resultsSetting } from '../results.mts';
import { isObject, isPlain } from '../values.mts';
import { cleanText } from '../markdown.mts';
import { fullPassingRun, summarizeTestOutput } from '../test-output.mts';
import type { Config } from '../config-types.mts';

// The keys a check may have: name and cmd always, baselineMs and results when set.
const CHECK_KEYS = Object.freeze(['name', 'cmd', 'baselineMs', 'results']);

/** One check a job's own branch config adds, and main's check it replaces when it is a replacement (markReplacements). */
export interface BranchCheck {
  name: string;
  cmd: string;
  baselineMs?: number;
  results?: unknown;
  replaces?: { name: string; cmd: unknown };
}

/** What a job's own branch config adds at the gate: its checks, its slop settings when they differ from main's, or why it cannot be read. */
export interface JobRules {
  checks: BranchCheck[];
  slop: Record<string, unknown> | null;
  error: string | null;
}

/** What a job's own branch config adds at the gate: `checks` and `slop` only, on top of main's, so a job cannot lower its own bar. raw: the parsed file, or null. mainChecks: main's resolved checks. Any other shape is an `error`; never throws. */
export function jobRules(mainCfg: Pick<Config, 'slop'>, raw: unknown, mainChecks: unknown): JobRules {
  const none: JobRules = { checks: [], slop: null, error: null };
  const invalid = (error: string): JobRules => ({ ...none, error });
  if (raw === null || raw === undefined) return none;
  if (!isPlain(raw)) return invalid('the file is not a JSON object');
  const checks: BranchCheck[] = [];
  if (Object.hasOwn(raw, 'checks')) {
    if (!Array.isArray(raw.checks)) return invalid('checks must be an array');
    const given: readonly unknown[] = raw.checks;
    const mains: readonly unknown[] = Array.isArray(mainChecks) ? mainChecks : [];
    const seen = new Set(mains.map((c) => (isObject(c) ? c.cmd : undefined)));
    // An entry equal to one of main's is main's own, which a branch carries in its copy of the file: main's value
    // governs it, so a baselineMs that main shows as ignored does not fail every job's own rules.
    const same = (a: Record<string, unknown>, b: Record<string, unknown>): boolean => Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((k) => Object.hasOwn(b, k) && a[k] === b[k]);
    const mainsOwn = (c: unknown): boolean => isPlain(c) && mains.some((m) => isPlain(m) && same(m, c));
    for (const [i, c] of given.entries()) {
      if (mainsOwn(c)) continue;
      if (!isPlain(c) || !['name', 'cmd'].every((k) => Object.hasOwn(c, k)) || Object.keys(c).some((k) => !CHECK_KEYS.includes(k))) return invalid(`checks[${i}] must have the keys name and cmd, and may have baselineMs and results`);
      const { name, cmd } = c;
      if (typeof name !== 'string' || !name.trim()) return invalid(`checks[${i}].name must be a non-blank string`);
      if (typeof cmd !== 'string' || !cmd.trim()) return invalid(`checks[${i}].cmd must be a non-blank string`);
      const timed = Object.hasOwn(c, 'baselineMs');
      const baselineMs = c.baselineMs;
      if (timed && !(typeof baselineMs === 'number' && Number.isSafeInteger(baselineMs) && baselineMs > 0)) return invalid(`checks[${i}].baselineMs must be a whole number of milliseconds above 0`);
      const reports = Object.hasOwn(c, 'results') ? resultsSetting(c.results) : null;
      if (reports && 'error' in reports) return invalid(`checks[${i}].results: ${reports.error}`);
      if (!seen.has(cmd)) checks.push({ name, cmd, ...(timed && typeof baselineMs === 'number' && { baselineMs }), ...(reports && { results: c.results }) });
      seen.add(cmd);
    }
    // Every entry left is a plain object: anything else returned invalid above.
    markReplacements(checks, given.filter(isPlain), mainChecks);
  }
  let slop: Record<string, unknown> | null = null;
  if (Object.hasOwn(raw, 'slop')) {
    if (!isPlain(raw.slop)) return invalid('slop must be an object');
    for (const [key, v] of Object.entries(raw.slop)) {
      if (!Object.hasOwn(DEFAULT_CONFIG.slop, key)) return invalid(`slop.${key} is not a slop setting`);
      if (!slopValue(key, v)) return invalid(`slop.${key} has a value it cannot take`);
    }
    // Two plain objects merge into a plain object.
    const merged = mergeConfig(mainCfg.slop, raw.slop);
    if (isPlain(merged) && JSON.stringify(merged) !== JSON.stringify(mainCfg.slop)) slop = merged;
  }
  return { checks, slop, error: null };
}

/**
 * Marks each branch check that is a replacement with `replaces: { name, cmd }` (main's check): the only branch check
 * with that name, exactly one of main's checks has it, and no branch check keeps that main check's cmd. Names are
 * keyed in a Map, so `constructor` or `__proto__` count like any other name.
 */
function markReplacements(checks: BranchCheck[], branchChecks: readonly Record<string, unknown>[], mainChecks: unknown): void {
  // name -> the one entry with it, or null when two or more have it.
  const byName = (list: readonly Record<string, unknown>[]): Map<unknown, Record<string, unknown> | null> => {
    const m = new Map<unknown, Record<string, unknown> | null>();
    for (const c of list) m.set(c.name, m.has(c.name) ? null : c);
    return m;
  };
  const mains: readonly unknown[] = Array.isArray(mainChecks) ? mainChecks : [];
  const main = byName(mains.filter(isPlain));
  const branch = byName(branchChecks);
  const branchCmds = new Set(branchChecks.map((c) => c.cmd));
  for (const c of checks) {
    const m = main.get(c.name);
    // m.name is c.name: main's entry was found by it.
    if (m && branch.get(c.name) && !branchCmds.has(m.cmd)) c.replaces = { name: c.name, cmd: m.cmd };
  }
}

/** Why main's check was skipped or ran too, as decideReplacement names it. */
export type ReplacementRule = 'replaced-failed' | 'replaced-proven' | 'replacement-unproven';

/** Whether main's check is skipped because its replacement ran instead, why, and the gate file's line for it. */
export interface ReplacementDecision {
  skip: boolean;
  rule: ReplacementRule;
  reason: string;
  line: string;
}

/**
 * Whether main's check is skipped because its replacement ran instead: `replaced-failed` (the replacement failed,
 * so the gate fails anyway), `replaced-proven` (it passed with a full passing node --test summary), else
 * `replacement-unproven` and main's check runs too. input: `{ main, job, result }`. Never throws.
 */
export function decideReplacement(input: unknown): ReplacementDecision {
  const main = isPlain(input) ? input.main : undefined;
  const job = isPlain(input) ? input.job : undefined;
  const result = isPlain(input) ? input.result : undefined;
  const readable = isPlain(main) && isPlain(job) && typeof main.cmd === 'string' && typeof job.cmd === 'string';
  const r = readable && isPlain(result) ? result : {};
  const s = r.pass === true ? summarizeTestOutput(r.out) : null;
  const by = `this job's config replaced it with \`${cleanText(isPlain(job) ? job.cmd : undefined)}\`, which`;
  let d: Omit<ReplacementDecision, 'line'>;
  if (r.pass === false) {
    d = { skip: true, rule: 'replaced-failed', reason: `${by} failed with exit code ${Number.isSafeInteger(r.code) ? r.code : '?'}; the gate fails on that, so main's check did not run.` };
  } else if (s && fullPassingRun(s)) {
    d = { skip: true, rule: 'replaced-proven', reason: `${by} passed a full node --test run (${s.tests} run, ${s.pass} passed${optionalCounts(s)}), so main's check did not run.` };
  } else {
    d = { skip: false, rule: 'replacement-unproven', reason: `${by} did not show a full passing node --test run, so main's check ran too.` };
  }
  const named = isPlain(main) ? main : {};
  return { ...d, line: `- ${d.skip ? 'SKIPPED' : 'RAN BOTH'} \`${cleanText(named.cmd)}\` (main's check "${cleanText(named.name)}"): ${d.reason}` };
}

/** The pull request table's rows for the checks the gate skipped; none when `skipped` is not a list. */
export function skippedCheckRows(skipped: unknown): string[] {
  if (!Array.isArray(skipped)) return [];
  const list: readonly unknown[] = skipped;
  return list.map((e) => {
    const s = isPlain(e) ? e : {};
    return `| \`${cleanText(s.cmd)}\` | skipped: replaced by \`${cleanText(s.replacedBy)}\` | - |`;
  });
}

/** One set of gate rules as combineRuleSets reads it. */
export interface RuleSet {
  scanBlocking?: unknown;
  checksPass?: unknown;
  error?: unknown;
}

/** Whether the gate passes on both sets of rules, and which failed. */
export interface CombinedRules {
  pass: boolean;
  failed: ('main' | 'job')[];
}

/** Main's rules and the job's, each `{ scanBlocking, checksPass, error }`: the gate passes only when neither set fails. */
export function combineRuleSets({ main, job }: { main?: RuleSet | null; job?: RuleSet | null }): CombinedRules {
  const fails = (set: RuleSet | null | undefined): boolean => Boolean(set) && (Boolean(set?.scanBlocking) || set?.checksPass === false || Boolean(set?.error));
  const failed = ([['main', main], ['job', job]] as const).filter(([, set]) => fails(set)).map(([name]) => name);
  return { pass: failed.length === 0, failed };
}

/** The job's own findings that main's scan did not already report: whole-finding equality, `own`'s order kept. */
export function jobOnlyFindings<T>(main: readonly unknown[], own: readonly T[]): T[] {
  const reported = new Set(main.map((f) => JSON.stringify(f)));
  return own.filter((f) => !reported.has(JSON.stringify(f)));
}
