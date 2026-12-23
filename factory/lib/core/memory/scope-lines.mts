// Part of factory/lib/core.mts, split by area: the memory area, whose index.mts lists its public names. Callers import from core.mts, not from here.
import { LINE_BREAKERS } from '../base.mts';
import { countable, filled, isCount, isOneOf, isPlain } from '../values.mts';
import { inlineCode } from '../markdown.mts';
import { SCOPE_ERROR, SCOPE_RULES } from '../spec-scope.mts';
import type { ScopeRule } from '../spec-scope.mts';

const CHANGE_STATUSES = ['added', 'removed', 'changed'] as const;

/** One reason decideSpecScope gives for a full read. */
interface ScopeReason {
  rule: ScopeRule;
  detail: string;
}

/** One spec section that changed since the last round. */
interface ScopeChange {
  key: string;
  status: typeof CHANGE_STATUSES[number];
  added: number;
  removed: number;
}

/** One unchanged spec section that names something the change added or changed. */
interface ScopeTouch {
  key: string;
  by: string[];
}

/** decideSpecScope's result as scopeLines reads it: a full read and why, or the sections to read. */
type ReadableScope =
  | { read: 'full'; reasons: readonly ScopeReason[] }
  | { since: number; read: 'sections'; fraction: { unmatched: number; larger: number }; threshold: number; changed: readonly ScopeChange[]; touched: readonly ScopeTouch[] };

const isScopeReason = (r: unknown): r is ScopeReason => isPlain(r) && isOneOf(SCOPE_RULES, r.rule) && filled(r.detail);
const isScopeChange = (c: unknown): c is ScopeChange => isPlain(c) && typeof c.key === 'string' && isOneOf(CHANGE_STATUSES, c.status) && isCount(c.added) && isCount(c.removed);
const isScopeTouch = (t: unknown): t is ScopeTouch => isPlain(t) && typeof t.key === 'string' && Array.isArray(t.by) && t.by.length > 0 && t.by.every(filled);

/** decideSpecScope's result when it has the shape that function gives, or null. May throw on a hostile getter. */
function readableScope(scope: unknown): ReadableScope | null {
  if (!isPlain(scope)) return null;
  const { round, since, read, reasons, fraction, threshold, changed, touched } = scope;
  if (!countable(round) || round < 2 || since !== round - 1) return null;
  if (!Array.isArray(reasons) || !Array.isArray(changed) || !Array.isArray(touched)) return null;
  const why: readonly unknown[] = reasons;
  const sections: readonly unknown[] = changed;
  const named: readonly unknown[] = touched;
  if (!why.every(isScopeReason)) return null;
  if (!sections.every(isScopeChange)) return null;
  if (!named.every(isScopeTouch)) return null;
  if (read === 'full') return why.length ? { read, reasons: why } : null;
  if (read !== 'sections' || why.length || !sections.length) return null;
  if (!isPlain(fraction)) return null;
  const { unmatched, larger } = fraction;
  if (!isCount(unmatched) || !isCount(larger) || larger < 1 || unmatched > larger) return null;
  if (typeof threshold !== 'number' || !Number.isFinite(threshold) || threshold < 0 || threshold > 1) return null;
  return { since: round - 1, read, fraction: { unmatched, larger }, threshold, changed: sections, touched: named };
}

const fullReadLines = (details: readonly string[]): string[] => [
  '## Read the whole spec', '', 'This round, read the whole spec, not only the sections that changed, because:', '',
  ...details.map((d) => `- ${d.replace(LINE_BREAKERS, ' ')}`), '',
];
const linesWord = (n: number): string => `${n} line${n === 1 ? '' : 's'}`;
const changeLine = ({ key, status, added, removed }: ScopeChange): string => `- ${inlineCode(key)}: ${status === 'changed' ? `changed, ${linesWord(added)} added, ${removed} removed` : `${status}, ${linesWord(status === 'added' ? added : removed)}`}`;

/** The brief's "## Spec changes since round <n>" or "## Read the whole spec" section from decideSpecScope's result; [] for null. Never throws. */
export function scopeLines(scope: unknown): string[] {
  if (scope === null || scope === undefined) return [];
  let s: ReadableScope | null = null;
  try {
    s = readableScope(scope);
  } catch {
    s = null;
  }
  if (!s) return fullReadLines([SCOPE_ERROR]);
  if (s.read === 'full') return fullReadLines(s.reasons.map((r) => r.detail));
  const touched = s.touched.length
    ? ['Touched sections, unchanged but naming something the change added or changed:', '', ...s.touched.map((t) => `- ${inlineCode(t.key)}, naming ${t.by.map(inlineCode).join(', ')}`), '']
    : ['Touched sections: none.', ''];
  return [
    `## Spec changes since round ${s.since}`, '',
    `\`spec-${s.since}.md\` holds the spec as round ${s.since}'s spec check read it. Raise new questions for a human, and new gaps you find by reading the spec, only in the sections listed here as changed or touched, and read the rest of the spec only to check them. The rest of the grill file is not limited by section: each item listed under "## Earlier spec check items" still needs its row in "## Earlier gaps", each row of "## Lessons waiting for a check" judges the whole spec and a gap it finds is raised wherever it sits, and "## Probes beyond the spec" and "## Claims checked" may cover any section.`, '',
    'Changed sections:', '', ...s.changed.map(changeLine), '',
    ...touched,
    `${s.fraction.unmatched} of ${s.fraction.larger} lines changed. The whole spec is read when more than ${s.threshold} of them change (\`grill.fullReadAbove\`).`, '',
  ];
}
