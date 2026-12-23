// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
//
// The mutation check (#487): a test that passes proves little unless it would fail on wrong code. For a job at or
// above `mutation.minRisk`, the gate makes a few small mutants of the lines the build added (a flipped comparison, a
// swapped && or ||, a flipped boolean), runs the branch's test files against each (`regression.cmd` with `{files}`),
// and records which mutants no test caught. Code makes the mutants, so the check costs test runs, not tokens.
import { DEFAULT_CONFIG, RISKS } from './config/index.mts';
import { regressionPlan } from './regression.mts';
import { parseDiff } from './diff.mts';
import { languageOf } from './languages.mts';
import { LINE_BREAKERS } from './base.mts';
import { globMatcher } from './paths.mts';
import { isObject, isOneOf, isPlain, isWhole, lookup } from './values.mts';
import type { CheckMode } from './config-types.mts';
import type { RegressionRule } from './regression.mts';

/** One rewrite of a line: `from` replaced by `to` at offset `at`. */
export interface MutantChange {
  at: number;
  from: string;
  to: string;
}

/** One mutant of an added line: `text` (the line as added, at new-file line `line` of `file`) with its change applied. */
export interface Mutant extends MutantChange {
  file: string;
  line: number;
  text: string;
}

/** Why the mutation check runs or not: regressionPlan's own rules, or the check's. */
export type MutationRule = 'off' | 'below-risk' | 'suite-only' | 'no-mutants' | RegressionRule;

/** What the mutation check does at this gate. */
export interface MutationPlan {
  rule: MutationRule;
  mode: CheckMode;
  cmd: string | null;
  files: string[];
  mutants: Mutant[];
}

/** How one mutant's run ended. */
export type MutantOutcome = 'killed' | 'survived' | 'stale';

/** A mutant as decideMutants reads it from a plan: only its change must be text. */
interface ShownMutant {
  file: unknown;
  line: unknown;
  from: string;
  to: string;
}

/** The gate record's `mutation` entry. */
export type MutationRecord =
  | { rule: string }
  | { rule: 'run'; mode: CheckMode; killed: number; survived: number; stale: number };

/** The mutation check's verdict. */
export interface MutantsVerdict {
  pass: boolean;
  rule: string;
  survived: ShownMutant[];
  reason: string | null;
  section: string | null;
  record: MutationRecord | null;
}

export const MUTATION_MODES: readonly CheckMode[] = Object.freeze(['off', 'flag', 'block']);
const MUTATION_KEYS = ['mode', 'minRisk', 'max'];
export const MUTATION_MAX = 20;

// Languages whose comparison and logic operators the mutants rewrite, and how a comment starts in each.
const SLASH = ['javascript', 'typescript', 'csharp', 'java', 'kotlin', 'go', 'rust', 'php', 'swift', 'c', 'cpp', 'scala', 'dart', 'groovy'];
const HASH = ['python', 'ruby'];
const WORDY = ['python', 'ruby'];

type Rewrite = readonly [string, string];

// Each rewrite, tried in this order on a line; the first that matches is the line's one mutant. The operators carry
// their spaces, so `=>`, `->`, generics and HTML are never read as comparisons.
const SPACED: readonly Rewrite[] = [
  [' === ', ' !== '], [' !== ', ' === '], [' == ', ' != '], [' != ', ' == '],
  [' <= ', ' < '], [' >= ', ' > '], [' < ', ' <= '], [' > ', ' >= '],
  [' && ', ' || '], [' || ', ' && '],
];
const WORDS: readonly Rewrite[] = [[' and ', ' or '], [' or ', ' and ']];
const BOOLEANS: readonly Rewrite[] = [['true', 'false'], ['false', 'true'], ['True', 'False'], ['False', 'True']];

/**
 * What is wrong with the `mutation` key, as sentences; [] when it is missing or well formed.
 * Requires: nothing; any value is read. Ensures: never throws.
 */
export function mutationConfigProblems(cfg: unknown): string[] {
  try {
    const m = isPlain(cfg) ? cfg.mutation : undefined;
    if (m === undefined) return [];
    if (!isPlain(m)) return ['mutation must be an object with mode, minRisk and max.'];
    const problems = Object.keys(m).filter((k) => !MUTATION_KEYS.includes(k)).map((k) => `mutation.${k} is not a setting: use ${MUTATION_KEYS.join(', ')}.`);
    if (!isOneOf(MUTATION_MODES, m.mode)) problems.push(`mutation.mode must be one of: ${MUTATION_MODES.join(', ')}.`);
    if (!isOneOf(RISKS, m.minRisk)) problems.push(`mutation.minRisk must be one of: ${RISKS.join(', ')}.`);
    const max = m.max;
    if (!isWhole(max) || max < 1 || max > MUTATION_MAX) problems.push(`mutation.max must be a whole number from 1 to ${MUTATION_MAX}.`);
    return problems;
  } catch {
    return ['mutation could not be read.'];
  }
}

/** The line with every string literal's contents (quotes kept) replaced by `_`, the same length, so offsets carry over. */
function maskStrings(text: string): string {
  let out = '';
  let quote: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i);
    if (quote) {
      if (ch === '\\') { out += '__'; i++; continue; }
      if (ch === quote) { quote = null; out += ch; continue; }
      out += '_';
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') quote = ch;
    out += ch;
  }
  return out.slice(0, text.length);
}

/** The masked line cut at its comment, or null when the whole line is a comment or holds no code. */
function codeOf(text: string, lang: string): string | null {
  const masked = maskStrings(text);
  const trimmed = masked.trim();
  if (!trimmed) return null;
  const hash = HASH.includes(lang);
  if (hash ? trimmed.startsWith('#') : trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*')) return null;
  const cut = masked.indexOf(hash ? '#' : '//');
  return cut < 0 ? masked : masked.slice(0, cut);
}

/** The line's one mutant: { at, from, to } for the first rewrite that matches its code, else null. */
function mutateLine(text: string, lang: string): MutantChange | null {
  const code = codeOf(text, lang);
  if (code === null) return null;
  const spaced = [...SPACED, ...(WORDY.includes(lang) ? WORDS : [])];
  for (const [from, to] of spaced) {
    const at = code.indexOf(from);
    if (at >= 0) return { at, from, to };
  }
  for (const [from, to] of BOOLEANS) {
    let at = code.indexOf(from);
    while (at >= 0) {
      const before = at === 0 ? '' : code.charAt(at - 1);
      const after = code.charAt(at + from.length);
      if (!/[A-Za-z0-9_$.]/.test(before) && !/[A-Za-z0-9_$]/.test(after)) return { at, from, to };
      at = code.indexOf(from, at + 1);
    }
  }
  return null;
}

/**
 * The mutants of a diff (#487): at most one per added line, in source files of a language the rewrites know (C-family
 * and Python or Ruby), leaving out test files (slop.testPaths), generated files (slop.generated) and lines that are
 * comments. Up to `max` of them, taken a file at a time in turn (diff order), so each file gets one before any gets a
 * second. Each is { file, line (its new-file line), text (the line as added), at, from, to }: `text` with `from`
 * replaced by `to` at offset `at` is the mutant. Pure; never throws; [] for anything unreadable.
 */
export function mutantsOf(diff: unknown, cfg: unknown = DEFAULT_CONFIG, max: unknown = 5): Mutant[] {
  try {
    const slopGiven = isObject(cfg) ? cfg.slop : undefined;
    const slop = isPlain(slopGiven) ? slopGiven : {};
    const globs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((g): g is string => typeof g === 'string') : []);
    const isTest = globMatcher(globs(slop.testPaths));
    const isGenerated = globMatcher(globs(slop.generated));
    const perFile: Mutant[][] = [];
    for (const f of parseDiff(diff)) {
      const lang = languageOf(f.path)?.id;
      if (!lang || (!SLASH.includes(lang) && !HASH.includes(lang)) || isTest(f.path) || isGenerated(f.path)) continue;
      const mine: Mutant[] = [];
      for (const { n, text } of f.added) {
        const m = mutateLine(text, lang);
        if (m) mine.push({ file: f.path, line: n, text, ...m });
      }
      if (mine.length) perFile.push(mine);
    }
    const out: Mutant[] = [];
    const limit = isWhole(max) && max > 0 ? max : 0;
    for (let round = 0; out.length < limit && perFile.some((m) => m.length > round); round++) {
      for (const mine of perFile) {
        const next = mine[round];
        if (next !== undefined && out.length < limit) out.push(next);
      }
    }
    return out;
  } catch {
    return [];
  }
}

/** A mutant's line with its rewrite applied. */
export function mutatedLine(m: Pick<Mutant, 'text' | 'at' | 'from' | 'to'>): string {
  return `${m.text.slice(0, m.at)}${m.to}${m.text.slice(m.at + m.from.length)}`;
}

/**
 * What the mutation check does at this gate (#487): { rule, mode, cmd, files, mutants }. `run` when mutation.mode is
 * flag or block, the job's risk is at or above mutation.minRisk, regressionPlan (asked as for a bug) gives a command
 * that takes the branch's test files (`{files}`), and the diff has mutants (mutantsOf, at most mutation.max). Otherwise
 * the rule says why not: off, config-invalid, below-risk, suite-only (regression.cmd has no `{files}`, so each mutant
 * would run the whole suite), no-mutants, or regressionPlan's own rule (not-configured, no-test, unsafe-path).
 * Pure; never throws.
 */
export function mutationPlan(input: unknown, cfg: unknown = DEFAULT_CONFIG): MutationPlan {
  const plan = (rule: MutationRule, extra: Partial<MutationPlan> = {}): MutationPlan => ({ rule, mode: 'off', cmd: null, files: [], mutants: [], ...extra });
  try {
    const given = isObject(cfg) ? cfg.mutation : undefined;
    const m = isPlain(given) ? given : null;
    if (!m || m.mode === 'off') return plan('off');
    // mutationConfigProblems has passed on mode, minRisk and max; they are read again here only to narrow their types.
    const { mode, minRisk, max } = m;
    if (mutationConfigProblems(cfg).length || !isOneOf(MUTATION_MODES, mode) || !isOneOf(RISKS, minRisk)) return plan('config-invalid');
    const risk = isPlain(input) ? input.risk : undefined;
    if (!isPlain(input) || !isOneOf(RISKS, risk) || RISKS.indexOf(risk) < RISKS.indexOf(minRisk)) return plan('below-risk', { mode });
    const reg = regressionPlan({ type: 'bug', nameStatus: input.nameStatus }, cfg);
    if (reg.rule !== 'run') return plan(reg.rule, { mode });
    if (reg.mode === 'suite') return plan('suite-only', { mode });
    const mutants = mutantsOf(input.diff, cfg, max);
    if (!mutants.length) return plan('no-mutants', { mode, files: reg.files });
    return { rule: 'run', mode, cmd: reg.cmd, files: reg.files, mutants };
  } catch {
    return plan('config-invalid');
  }
}

const RULE_TEXT: Readonly<Record<string, string | null>> = {
  off: null,
  'config-invalid': 'not run: the `mutation` or `regression` setting cannot be read.',
  'below-risk': 'not run: the job is below `mutation.minRisk`.',
  'not-configured': 'not run: `regression.cmd` is not set, so there is no command that runs only the test files.',
  'no-test': 'not run: the branch adds or changes no test file for the mutants to be run against.',
  'unsafe-path': 'not run: a test file path cannot be passed to a shell command safely.',
  'suite-only': 'not run: `regression.cmd` has no `{files}`, so each mutant would run the whole suite.',
  'no-mutants': 'not run: no added source line has a comparison, `&&`, `||` or boolean to flip.',
  'baseline-failed': 'not run: the test files fail without any mutant, so a failure would prove nothing.',
};

const MUTANT_OUTCOMES: readonly MutantOutcome[] = ['killed', 'survived', 'stale'];

const isShownMutant = (v: unknown): v is ShownMutant => isPlain(v) && typeof v.from === 'string' && typeof v.to === 'string';

/**
 * The mutation check's verdict (#487) on mutationPlan's `plan` and `results`, one per mutant run in plan order:
 * { outcome: 'killed' | 'survived' | 'stale' } (stale: the file no longer held the line, so it was not run).
 * `baseline` is the unmutated run's exit code (null when it did not run). Returns { pass, rule, survived, reason,
 * section, record }: a survivor fails the gate only in block mode; `section` is the gate file's `## Mutants` (null when
 * the check is off); `record` the gate record's `mutation` entry (null when off). Pure; never throws.
 */
export function decideMutants(input: unknown): MutantsVerdict {
  const off: MutantsVerdict = { pass: true, rule: 'off', survived: [], reason: null, section: null, record: null };
  try {
    if (!isPlain(input) || !isPlain(input.plan) || input.plan.rule === 'off') return off;
    const { plan } = input;
    const line = (v: unknown): string => String(v).replace(LINE_BREAKERS, ' ');
    const head = '## Mutants';
    const notRun = (rule: string): MutantsVerdict => ({ ...off, rule, section: `${head}\n\nMutation check ${lookup(RULE_TEXT, rule) ?? 'not run.'}`, record: { rule } });
    if (typeof plan.rule !== 'string') return off;
    if (plan.rule !== 'run') return notRun(plan.rule);
    if (input.baseline !== 0) return notRun('baseline-failed');
    const { mode, files: planFiles, mutants } = plan;
    if (!isOneOf(MUTATION_MODES, mode) || !Array.isArray(planFiles) || !Array.isArray(mutants) || !mutants.every(isShownMutant)) return off;
    const files: unknown[] = planFiles;
    const results: unknown[] = Array.isArray(input.results) ? input.results : [];
    const outcomeOf = (r: unknown): MutantOutcome => (isPlain(r) && isOneOf(MUTANT_OUTCOMES, r.outcome) ? r.outcome : 'stale');
    const rows = mutants.map((m, i) => ({ m, outcome: outcomeOf(results[i]) }));
    const survived = rows.filter((r) => r.outcome === 'survived').map((r) => r.m);
    const count = (o: MutantOutcome): number => rows.filter((r) => r.outcome === o).length;
    const where = (m: ShownMutant): string => `\`${line(m.file)}:${m.line}\``;
    const change = (m: ShownMutant): string => `\`${line(m.from.trim())}\` to \`${line(m.to.trim())}\``;
    const table = ['| Where | Change | Result |', '|---|---|---|', ...rows.map(({ m, outcome }) => `| ${where(m)} | ${change(m)} | ${outcome === 'survived' ? 'survived: no test failed' : outcome} |`)];
    const blocking = mode === 'block' && survived.length > 0;
    const verdict = survived.length
      ? `${survived.length} of ${rows.length} mutant${rows.length === 1 ? '' : 's'} survived: the test files (${files.map((f) => `\`${line(f)}\``).join(', ')}) still pass with ${survived.length === 1 ? 'this change' : 'these changes'} to the code. Add or tighten a test that fails on each, or say in the build note why the change cannot alter behaviour.${blocking ? '' : ' Reviewers: judge each survivor as a missing test.'}`
      : rows.length === 1 ? 'The mutant was caught by the test files.' : `All ${rows.length} mutants were caught by the test files.`;
    const reason = blocking ? `Mutation check: ${survived.length} mutant${survived.length === 1 ? '' : 's'} of the added code survived the test files (listed under "Mutants").` : null;
    return {
      pass: !blocking, rule: 'run', survived, reason,
      section: [head, '', verdict, '', ...table].join('\n'),
      record: { rule: 'run', mode, killed: count('killed'), survived: survived.length, stale: count('stale') },
    };
  } catch {
    return off;
  }
}
