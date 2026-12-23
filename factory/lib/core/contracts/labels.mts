// Part of factory/lib/core.mts, split by area: the contracts area, whose index.mts lists its public names. Callers import from core.mts, not from here.
import type { DiffLine } from '../diff.mts';
import { finding } from './findings.mts';
import type { ContractFinding } from './findings.mts';
import { skipBlanks } from './scan.mts';

const LABELS = ['Requires', 'Ensures', 'Throws'];

const TAG_ID = /^AC-?\d+[A-Za-z]?$/i;

/** A label line's parts: its label, its parenthesised group (null without one) and the text after its colon. */
interface LabelParts {
  label: string;
  group: string | null;
  rest: string;
}

/**
 * A label line's parts, or null. A label line holds, after an optional comment marker, Requires, Ensures or Throws,
 * an optional parenthesised group holding no ')', and a colon. String scans only: each line is read in one pass.
 */
function labelLine(line: string): LabelParts | null {
  let i = skipBlanks(line, 0);
  if (line.startsWith('/**', i) || line.startsWith('///', i) || line.startsWith('"""', i) || line.startsWith("'''", i)) i += 3;
  else if (line.startsWith('//', i)) i += 2;
  else if (line[i] === '#') i += 1;
  else while (line[i] === '*') i += 1;
  i = skipBlanks(line, i);
  const label = LABELS.find((l) => line.startsWith(l, i));
  if (!label) return null;
  i = skipBlanks(line, i + label.length);
  let group: string | null = null;
  if (line[i] === '(') {
    const close = line.indexOf(')', i);
    if (close === -1) return null;
    group = line.slice(i + 1, close);
    i = skipBlanks(line, close + 1);
  }
  return line[i] === ':' ? { label, group, rest: line.slice(i + 1) } : null;
}

/** The criterion ids a label group names, upper-cased without '-', or [] when any piece is not an id (then it is no tag). */
function tagIds(group: string | null): string[] {
  if (group === null) return [];
  const pieces = group.split(',').map((p) => p.trim());
  return pieces.every((p) => TAG_ID.test(p)) ? pieces.map((p) => p.toUpperCase().replace('-', '')) : [];
}

/** True when a label line, of one of `labels`, has text after its colon (one trailing comment close aside). */
function hasText(line: string, labels: readonly string[]): boolean {
  const parts = labelLine(line);
  if (!parts || !labels.includes(parts.label)) return false;
  let rest = parts.rest.trimEnd();
  if (rest.endsWith('*/')) rest = rest.slice(0, -2);
  return rest.trim() !== '';
}

/** True when a Requires or Ensures label line has text after its colon. */
export const completes = (line: string): boolean => hasText(line, ['Requires', 'Ensures']);
/** True when a Requires label line has text after its colon. */
export const statesRequires = (line: string): boolean => hasText(line, ['Requires']);

/** The unknown-criterion findings of one file's added lines: one per distinct id per line, in order of first appearance. */
export function tagFindings(file: string, added: DiffLine[], criteria: Set<unknown>): ContractFinding[] {
  const findings: ContractFinding[] = [];
  for (const { n, text } of added) {
    const parts = labelLine(text);
    const ids = parts ? [...new Set(tagIds(parts.group))] : [];
    for (const id of ids) if (!criteria.has(id)) findings.push(finding('contract-unknown-criterion', file, n, `${id} is not a criterion of spec.md`));
  }
  return findings;
}
