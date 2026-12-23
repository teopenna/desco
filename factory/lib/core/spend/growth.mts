// Part of factory/lib/core.mts: the spend area (#574), whose public names spend/index.mts lists.
// Code growth: the spec's size estimate, the repository's size, and lines grown against the estimate.
// Callers import from core.mts, not from here.
import { DEFAULT_CONFIG } from '../config/index.mts';
import { globMatcher } from '../paths.mts';
import { isCount, isPlain } from '../values.mts';
import { fenced, sectionLines, trimSpaceTab } from '../markdown.mts';

// ---------------------------------------------------------------- code growth: lines against the spec's size estimate (#110)

const DIGITS_ONLY = /^[0-9]+$/;

/** The rules growthOf applies. */
export interface GrowthRules {
  overFactor: number;
  minExcess: number;
}

/**
 * Usable growth rules: each value of `raw` when usable (overFactor a finite number above 1, minExcess a count), else
 * its default. Each value is read in its own try, so a throwing getter costs only that value. Never throws.
 */
export function growthRules(raw: unknown): GrowthRules {
  const { overFactor, minExcess } = DEFAULT_CONFIG.growth;
  const rules = { overFactor, minExcess };
  if (!isPlain(raw)) return rules;
  try {
    const v = raw.overFactor;
    if (typeof v === 'number' && Number.isFinite(v) && v > 1) rules.overFactor = v;
  } catch { /* the default stays */ }
  try {
    const v = raw.minExcess;
    if (isCount(v)) rules.minExcess = v;
  } catch { /* the default stays */ }
  return rules;
}

// A column-0 `- Added:` or `* removed :` item of the size estimate; the value is the rest of the line.
const SIZE_ITEM = /^[-*][ \t]+(added|removed)[ \t]*:/i;

/** Lines a job adds and removes, as estimated or counted. */
export interface LineCounts {
  added: number;
  removed: number;
}

/**
 * The spec's size estimate, from its first `## Size estimate` section outside a code fence: exactly one `Added:` and
 * one `Removed:` item, each a whole number in digits only. `{ estimate: { added, removed } | null, problem }`, where
 * problem names the first rule broken (null when read). Never throws.
 */
export function readSizeEstimate(spec: unknown): { estimate: LineCounts | null; problem: string | null } {
  const none = (problem: string): { estimate: null; problem: string } => ({ estimate: null, problem });
  if (typeof spec !== 'string') return none('not text');
  const section = sectionLines(fenced(spec), 'Size estimate');
  if (!section) return none('no ## Size estimate section');
  const values: Record<'added' | 'removed', string[]> = { added: [], removed: [] };
  for (const { line, inFence } of section) {
    const m = inFence ? null : SIZE_ITEM.exec(line);
    const key = m?.[1]?.toLowerCase();
    if (m && (key === 'added' || key === 'removed')) values[key].push(trimSpaceTab(line.slice(m[0].length)));
  }
  // The value of one item, or the problem with it.
  const read = (key: 'added' | 'removed', label: string): number | string => {
    const found = values[key];
    const [only] = found;
    if (only === undefined) return `no ${label}: item`;
    if (found.length > 1) return `more than one ${label}: item`;
    const n = Number(only);
    if (!DIGITS_ONLY.test(only) || !Number.isSafeInteger(n)) return `the ${label}: value is not a whole number of lines`;
    return n;
  };
  const added = read('added', 'Added');
  if (typeof added === 'string') return none(added);
  const removed = read('removed', 'Removed');
  if (typeof removed === 'string') return none(removed);
  return { estimate: { added, removed }, problem: null };
}

/** The size of a tree: its files, their lines, and how many are binary. */
export interface RepoSize {
  files: number;
  lines: number;
  binary: number;
}

// A list of strings.
const isStringList = (v: unknown): v is string[] => Array.isArray(v) && v.every((g) => typeof g === 'string');

/**
 * The size of a tree from `git diff --numstat -z --no-renames <empty tree> <commit>`: `{ files, lines, binary }`, the
 * files matching the generated globs (cfg.slop.generated when a list of strings, else the default) left out. A text
 * file counts its added column as its lines; a binary one (`-` in both columns) counts as a file with no lines. Null
 * when the text is not a string or any record is malformed. Never throws: a throw anywhere gives null.
 */
export function repoSizeFrom(numstatZ: unknown, cfg: unknown = DEFAULT_CONFIG): RepoSize | null {
  try {
    if (typeof numstatZ !== 'string') return null;
    const globs = isPlain(cfg) && isPlain(cfg.slop) ? cfg.slop.generated : undefined;
    const generated = globMatcher(isStringList(globs) ? globs : DEFAULT_CONFIG.slop.generated);
    const records = numstatZ.split('\0');
    if (records.at(-1) === '') records.pop();
    const size = { files: 0, lines: 0, binary: 0 };
    for (const record of records) {
      const a = record.indexOf('\t');
      const b = a < 0 ? -1 : record.indexOf('\t', a + 1);
      if (b < 0) return null;
      const [added, removed, path] = [record.slice(0, a), record.slice(a + 1, b), record.slice(b + 1)];
      const binary = added === '-' && removed === '-';
      if (!path || !(binary || (DIGITS_ONLY.test(added) && DIGITS_ONLY.test(removed)))) return null;
      if (generated(path)) continue;
      size.files += 1;
      if (binary) size.binary += 1;
      else size.lines += Number(added);
    }
    return size;
  } catch {
    return null;
  }
}

/** One job's growth against its spec's size estimate. */
export interface Growth {
  estimate: LineCounts | null;
  actual: (LineCounts & { net: number }) | null;
  verdict: 'no-actual' | 'no-estimate' | 'over' | 'within';
  factor: number | null;
  excess: number | null;
}

/**
 * One job's growth against its spec's size estimate: `{ estimate, actual, verdict, factor, excess }`. The actual is the
 * last gate's count (none on a conflict record); the verdict is 'no-actual', 'no-estimate', 'over' or 'within', in that
 * order. Over: at least rules.minExcess added lines past the estimate and more than rules.overFactor times it. Advisory:
 * nothing the factory decides reads it. Never throws: a throwing read gives the no-actual result with no estimate.
 */
export function growthOf(job: unknown, rules: unknown): Growth {
  const result = (estimate: Growth['estimate'], actual: Growth['actual'], verdict: Growth['verdict'], factor: number | null = null, excess: number | null = null): Growth => ({ estimate, actual, verdict, factor, excess });
  try {
    if (!isPlain(job)) return result(null, null, 'no-actual');
    const [e, gate] = [job.estimate, job.lastGate];
    let estimate: LineCounts | null = null;
    if (isPlain(e)) {
      const [added, removed] = [e.added, e.removed];
      if (isCount(added) && isCount(removed)) estimate = { added, removed };
    }
    let actual: Growth['actual'] = null;
    const stats = isPlain(gate) && gate.conflict !== true ? gate.stats : undefined;
    if (isPlain(stats)) {
      const [added, removed] = [stats.added, stats.removed];
      if (isCount(added) && isCount(removed)) actual = { added, removed, net: added - removed };
    }
    if (!actual) return result(estimate, null, 'no-actual');
    if (!estimate) return result(null, actual, 'no-estimate');
    const { overFactor, minExcess } = growthRules(rules);
    const excess = actual.added - estimate.added;
    const factor = estimate.added > 0 ? actual.added / estimate.added : null;
    const over = excess >= minExcess && actual.added > overFactor * estimate.added;
    return result(estimate, actual, over ? 'over' : 'within', factor, excess);
  } catch {
    return result(null, null, 'no-actual');
  }
}

/** One job's `growth:` line for `job.mjs status`, from growthOf; ` so far` until the job is merged. Never throws. */
export function growthStatus(job: unknown, rules: unknown): string {
  const { estimate, actual, verdict, factor, excess } = growthOf(job, rules);
  const planned = estimate ? `+${estimate.added} -${estimate.removed}` : '';
  if (!actual) return estimate ? `growth: no gate count yet, estimate ${planned}` : 'growth: no gate count yet, no size estimate';
  let soFar = ' so far';
  try {
    if (isPlain(job) && job.stage === 'merged') soFar = '';
  } catch { /* an unreadable stage is not merged */ }
  const net = actual.net >= 0 ? `+${actual.net}` : String(actual.net);
  const counted = `growth: +${actual.added} -${actual.removed} (net ${net})${soFar}`;
  if (!estimate) return `${counted}, no size estimate`;
  const against = `${counted} against an estimate of ${planned}`;
  if (verdict === 'within') return `${against}: within`;
  return `${against}: over, ${factor === null ? '' : `${factor.toFixed(1)}x, `}${excess} lines past it`;
}
