// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
//
// Acceptance tests (#488): the builder writes the code and the tests that prove it, so a misreading of the spec shows
// up in both and the tests pass. For a job at or above `acceptance.minRisk`, a separate agent writes one test per
// acceptance criterion from the spec and the interface (the design's stubs, or the base code), never from the build,
// into the job folder. The gate lays those files over the worktree, runs them through `regression.cmd`, and takes them
// away again. The builder may read them: they are independent because someone else wrote them from the spec, and the
// gate runs the copy whose hash it recorded, so editing them changes nothing.
import { DEFAULT_CONFIG, RISKS } from './config/index.mts';
import { regressionPlan } from './regression.mts';
import type { RegressionPlan, RegressionRule } from './regression.mts';
import { LINE_BREAKERS } from './base.mts';
import { isOneOf, isPlain, isWhole, lookup, stringList } from './values.mts';

/** What the acceptance check does: off, flag a failure to the reviewers, or block the gate. */
export type AcceptanceMode = 'off' | 'flag' | 'block';

/** A kind of job whose criteria describe behaviour a test can check. */
export type AcceptanceType = 'feature' | 'bug' | 'refactor';

/** What acceptancePlan decided: off, config-invalid, or regressionPlan's own rule. */
export type AcceptanceRule = 'off' | RegressionRule;

/** One run of the acceptance tests: the files laid over, and the command that runs them. */
export interface AcceptanceRun {
  files: string[];
  cmd: string | null;
}

/** What the acceptance check does at this gate. */
export interface AcceptancePlan {
  rule: AcceptanceRule;
  mode: AcceptanceMode;
  runs: AcceptanceRun[];
}

/** The gate record's `acceptance` entry: the rule alone when the tests did not run. */
export type AcceptanceRecord =
  | { rule: Exclude<AcceptanceRule, 'off' | 'run'> }
  | { rule: 'run'; mode: AcceptanceMode; runs: number; failed: number; disputed: number; changed: number };

/** The acceptance check's verdict. */
export interface AcceptanceVerdict {
  pass: boolean;
  rule: AcceptanceRule;
  failed: string[];
  disputed: string[];
  reason: string | null;
  section: string | null;
  record: AcceptanceRecord | null;
}

export const ACCEPTANCE_MODES: readonly AcceptanceMode[] = Object.freeze(['off', 'flag', 'block']);
/** The kinds of job whose criteria describe behaviour a test can check; docs, chores and spikes get none. */
export const ACCEPTANCE_TYPES: readonly AcceptanceType[] = Object.freeze(['feature', 'bug', 'refactor']);
/** The most acceptance test files one job may have: each is a test run at every gate. */
export const ACCEPTANCE_MAX_FILES = 20;
const ACCEPTANCE_KEYS: readonly string[] = ['mode', 'minRisk'];
const DISPUTES_HEAD = '## Acceptance disputes';

// Every rule an acceptance plan can carry.
const ACCEPTANCE_RULES: readonly AcceptanceRule[] = ['off', 'not-bug', 'not-configured', 'config-invalid', 'no-test', 'unsafe-path', 'run'];

/** A value with its line breaks turned to spaces, so it stays on one line of the gate file. */
const oneLine = (v: string): string => v.replace(LINE_BREAKERS, ' ');

/**
 * What is wrong with the `acceptance` key, as sentences; [] when it is missing or well formed.
 * Requires: nothing; any value is read. Ensures: never throws.
 */
export function acceptanceConfigProblems(cfg: unknown): string[] {
  try {
    const a = isPlain(cfg) ? cfg.acceptance : undefined;
    if (a === undefined) return [];
    if (!isPlain(a)) return ['acceptance must be an object with mode and minRisk.'];
    const problems = Object.keys(a).filter((k) => !ACCEPTANCE_KEYS.includes(k)).map((k) => `acceptance.${k} is not a setting: use ${ACCEPTANCE_KEYS.join(', ')}.`);
    if (!isOneOf(ACCEPTANCE_MODES, a.mode)) problems.push(`acceptance.mode must be one of: ${ACCEPTANCE_MODES.join(', ')}.`);
    if (!isOneOf(RISKS, a.minRisk)) problems.push(`acceptance.minRisk must be one of: ${RISKS.join(', ')}.`);
    return problems;
  } catch {
    return ['acceptance could not be read.'];
  }
}

/**
 * Does a job planned now get the acceptance stage? Only when acceptance.mode is flag or block and well formed, the job's
 * `type` is one of ACCEPTANCE_TYPES and its `risk` is at or above acceptance.minRisk. Decided once, when the job is planned.
 * Requires: nothing. Ensures: a boolean; never throws.
 */
export function acceptanceWanted(input: unknown, cfg: unknown = DEFAULT_CONFIG): boolean {
  try {
    const a = isPlain(cfg) && isPlain(cfg.acceptance) ? cfg.acceptance : null;
    if (!a || a.mode === 'off' || acceptanceConfigProblems(cfg).length) return false;
    const type = isPlain(input) ? input.type : undefined;
    const risk = isPlain(input) ? input.risk : undefined;
    const minRisk = a.minRisk;
    return isOneOf(ACCEPTANCE_TYPES, type) && isOneOf(RISKS, risk) && isOneOf(RISKS, minRisk) && RISKS.indexOf(risk) >= RISKS.indexOf(minRisk);
  } catch {
    return false;
  }
}

/** regressionPlan asked as for a bug that added exactly `files`: the command that runs them, and which of them it takes. */
const runOf = (files: readonly string[], cfg: unknown): RegressionPlan => regressionPlan({ type: 'bug', nameStatus: files.map((f) => `A\t${f}`).join('\n') }, cfg);

/**
 * Why the acceptance agent's files cannot be accepted, as sentences; [] when they can. `paths` are the files' paths
 * relative to `<job dir>/acceptance/`, with forward slashes, which are the repository paths they are laid over at.
 * Each must be a test file by `regression.paths` (or `slop.testPaths`), outside `slop.generated`, with a path a shell
 * command can carry; there must be 1 to ACCEPTANCE_MAX_FILES of them; `regression.cmd` must be set.
 * Requires: nothing. Ensures: never throws.
 */
export function acceptanceFileProblems(paths: unknown, cfg: unknown = DEFAULT_CONFIG): string[] {
  try {
    const files = stringList(paths);
    if (!files.length) return ['The acceptance folder holds no test file: write one test per acceptance criterion.'];
    if (files.length > ACCEPTANCE_MAX_FILES) return [`The acceptance folder holds ${files.length} files, more than ${ACCEPTANCE_MAX_FILES}: group the criteria's tests into fewer files.`];
    const plan = runOf(files, cfg);
    if (plan.rule === 'not-configured' || plan.rule === 'config-invalid') return ['`regression.cmd` is not set or cannot be read, so the gate has no command to run acceptance tests with.'];
    if (plan.rule === 'unsafe-path') return plan.files.map((f) => `\`${oneLine(f)}\` cannot be passed to a shell command safely: use letters, digits, \`.\`, \`_\` and \`-\` in each part of the path.`);
    const taken = new Set(plan.rule === 'run' ? plan.files : []);
    return files.filter((f) => !taken.has(f)).map((f) => `\`${oneLine(f)}\` is not a test file by \`regression.paths\` (or \`slop.testPaths\`), or is a generated file: the gate would not run it.`);
  } catch {
    return ['The acceptance files could not be checked.'];
  }
}

/**
 * What the acceptance check does at this gate: { rule, mode, runs }. `run` when acceptance.mode is flag or block and
 * `files` (the paths recorded when the tests were accepted) can be run: one run per file when `regression.cmd` takes
 * `{files}`, else one run of the whole suite with every file laid over. Each run is { files, cmd }. Otherwise the rule
 * says why not: off (no files, or the mode is off now), config-invalid, or regressionPlan's own rule.
 * Requires: nothing. Ensures: never throws.
 */
export function acceptancePlan(files: unknown, cfg: unknown = DEFAULT_CONFIG): AcceptancePlan {
  const plan = (rule: AcceptanceRule, mode: AcceptanceMode = 'off'): AcceptancePlan => ({ rule, mode, runs: [] });
  try {
    const list = stringList(files);
    const a = isPlain(cfg) && isPlain(cfg.acceptance) ? cfg.acceptance : null;
    if (!list.length || !a || a.mode === 'off') return plan('off');
    const mode = a.mode;
    // A well-formed setting has a known mode; the second test only tells the type checker so.
    if (acceptanceConfigProblems(cfg).length || !isOneOf(ACCEPTANCE_MODES, mode)) return plan('config-invalid');
    const all = runOf(list, cfg);
    if (all.rule !== 'run') return plan(all.rule, mode);
    if (all.mode === 'suite') return { rule: 'run', mode, runs: [{ files: all.files, cmd: all.cmd }] };
    return { rule: 'run', mode, runs: all.files.map((f) => ({ files: [f], cmd: runOf([f], cfg).cmd })) };
  } catch {
    return plan('config-invalid');
  }
}

/**
 * The acceptance test files the build note disputes: each path in inline code on a list item under its
 * `## Acceptance disputes` heading, up to the next heading of level 1 or 2. Requires: nothing. Ensures: a sorted array
 * of distinct strings; never throws.
 */
export function acceptanceDisputes(note: unknown): string[] {
  try {
    if (typeof note !== 'string') return [];
    const lines = note.split(/\r?\n/);
    const start = lines.findIndex((l) => l.trim() === DISPUTES_HEAD);
    if (start < 0) return [];
    const found = new Set<string>();
    for (const l of lines.slice(start + 1)) {
      if (/^#{1,2} /.test(l)) break;
      if (!/^\s*[-*] /.test(l)) continue;
      const path = /`([^`\r\n]+)`/.exec(l)?.[1];
      if (path !== undefined) found.add(path.trim());
    }
    return [...found].sort();
  } catch {
    return [];
  }
}

const RULE_TEXT: Readonly<Record<string, string>> = {
  'config-invalid': 'not run: the `acceptance` or `regression` setting cannot be read.',
  'not-configured': 'not run: `regression.cmd` is not set, so there is no command to run them with.',
  'no-test': 'not run: none of the recorded files is a test file by the current `regression.paths` or `slop.testPaths`.',
  'unsafe-path': 'not run: a recorded path cannot be passed to a shell command safely.',
};

/** The runs of a value that should be a plan from acceptancePlan, each with its files; null when one is not readable. */
function runsOf(v: unknown): { files: string[] }[] | null {
  if (!Array.isArray(v)) return null;
  const runs: { files: string[] }[] = [];
  for (const run of v) {
    const files: unknown = isPlain(run) ? run.files : undefined;
    if (!Array.isArray(files) || !files.every((f): f is string => typeof f === 'string')) return null;
    runs.push({ files });
  }
  return runs;
}

/**
 * The acceptance check's verdict (#488). `input` is { plan, results, disputed, files }: `plan` from acceptancePlan;
 * `results` one per run in plan order, { code } or { error } (the files could not be laid over, so it did not run);
 * `disputed` the paths the build note disputes (acceptanceDisputes); `files` per path: 'ok', 'changed' (its bytes no
 * longer match the hash recorded when it was accepted) or 'missing'. A failing run, or a changed or missing file, fails
 * the gate only under block, and only when not every file it holds is disputed; a disputed failure goes to the
 * reviewers. Returns { pass, rule, failed, disputed, reason, section, record }: `section` is the gate file's
 * `## Acceptance tests` (null when off), `record` the gate record's `acceptance` entry (null when off).
 * Requires: nothing. Ensures: never throws.
 */
export function decideAcceptance(input: unknown): AcceptanceVerdict {
  const off: AcceptanceVerdict = { pass: true, rule: 'off', failed: [], disputed: [], reason: null, section: null, record: null };
  try {
    if (!isPlain(input) || !isPlain(input.plan) || input.plan.rule === 'off') return off;
    const { plan } = input;
    const rule = plan.rule;
    // A plan acceptancePlan did not make is read as off.
    if (!isOneOf(ACCEPTANCE_RULES, rule) || rule === 'off') return off;
    const head = '## Acceptance tests';
    const code = (f: string): string => `\`${oneLine(f)}\``;
    if (rule !== 'run') return { ...off, rule, section: `${head}\n\nAcceptance tests ${lookup(RULE_TEXT, rule) ?? 'not run.'}`, record: { rule } };
    const mode = plan.mode;
    const runs = runsOf(plan.runs);
    if (!isOneOf(ACCEPTANCE_MODES, mode) || runs === null) return off;
    const disputes = new Set<unknown>(Array.isArray(input.disputed) ? input.disputed : []);
    const states = isPlain(input.files) ? input.files : {};
    const results: unknown[] = Array.isArray(input.results) ? input.results : [];
    const rows = runs.map((run, i) => {
      const given = results[i];
      const r = isPlain(given) ? given : { error: 'not run' };
      const outcome = isWhole(r.code) ? (r.code === 0 ? 'pass' : 'fail') : 'error';
      return { run, outcome, disputed: run.files.every((f) => disputes.has(f)) };
    });
    const tampered = Object.keys(states).filter((f) => states[f] === 'changed' || states[f] === 'missing').sort();
    const failing = rows.filter((r) => r.outcome !== 'pass');
    const failed = failing.filter((r) => !r.disputed).flatMap((r) => r.run.files);
    const disputed = failing.filter((r) => r.disputed).flatMap((r) => r.run.files);
    const blocking = mode === 'block' && (failed.length > 0 || tampered.length > 0);
    const result = (r: (typeof rows)[number]): string => (r.outcome === 'pass' ? 'pass' : `${r.outcome === 'error' ? 'did not run' : 'fail'}${r.disputed ? ', disputed in the build note' : ''}`);
    const table = ['| Files | Result |', '|---|---|', ...rows.map((r) => `| ${r.run.files.map(code).join(', ')} | ${result(r)} |`)];
    const parts: string[] = [];
    if (!failing.length && !tampered.length) parts.push(rows.length === 1 ? 'The acceptance tests pass.' : `All ${rows.length} acceptance test runs pass.`);
    if (failed.length) parts.push(`${failed.map(code).join(', ')} ${failed.length === 1 ? 'fails' : 'fail'}: the build does not do what the spec's criteria say, as a test written from the spec alone reads them. Change the code, not the test; if the test misreads the spec, say why under \`${DISPUTES_HEAD}\` in the build note.`);
    if (disputed.length) parts.push(`${disputed.map(code).join(', ')} ${disputed.length === 1 ? 'fails' : 'fail'} and the build note disputes ${disputed.length === 1 ? 'it' : 'them'}. Reviewers: judge each dispute against the spec; a test that reads the spec correctly is a failed criterion.`);
    if (tampered.length) parts.push(`${tampered.map(code).join(', ')} ${tampered.length === 1 ? 'was' : 'were'} changed or removed in the job folder after the tests were accepted. The gate ran the files as they are now; only the acceptance agent writes them.`);
    if (!blocking && (failed.length || tampered.length)) parts.push('Reviewers: treat each as a failed acceptance criterion.');
    const reason = blocking ? `Acceptance tests: ${[failed.length && `${failed.length} file${failed.length === 1 ? '' : 's'} written from the spec ${failed.length === 1 ? 'fails' : 'fail'} on this build`, tampered.length && `${tampered.length} changed after ${tampered.length === 1 ? 'it was' : 'they were'} accepted`].filter(Boolean).join(', and ')} (listed under "Acceptance tests").` : null;
    return {
      pass: !blocking, rule: 'run', failed, disputed, reason,
      section: [head, '', parts.join(' '), '', ...table].join('\n'),
      record: { rule: 'run', mode, runs: rows.length, failed: failed.length, disputed: disputed.length, changed: tampered.length },
    };
  } catch {
    return off;
  }
}
