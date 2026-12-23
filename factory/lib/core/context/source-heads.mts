// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
import { BODY_GOES_ON, DECLARED } from '../spec/index.mts';

/** The line a source line is at, or '' past the end: every caller reads an index it already knows is in range. */
export const lineAt = (lines: readonly string[], index: number): string => lines[index] ?? '';

export const IDENT = /^[A-Za-z_$][\w$]*/;
// `a.b`, `a['b']` or `a["b"]` at the start, as a span names a member and a column-0 assignment defines one.
export const MEMBER = /^([A-Za-z_$][\w$]*)(?:\.([A-Za-z_$][\w$]*)|\['([^'"\]]+)'\]|\["([^'"\]]+)"\])/;
const MEMBER_HEAD = new RegExp(`${MEMBER.source}[ \\t]*=(?!=)`);
const CLASS_HEAD = /^(?:export[ \t]+)?(?:default[ \t]+)?class[ \t]+([A-Za-z_$][\w$]*)/;

/** What an inline code span names: a tracked path, a member (`a.b`) or a plain name. */
export type CodeNameKind = 'path' | 'member' | 'name';

/** What one span or column-0 head names. */
export interface Candidate {
  kind: CodeNameKind;
  name: string;
}

export const memberLabel = (m: RegExpMatchArray): string => `${m[1]}.${m[2] ?? m[3] ?? m[4]}`;

/** The column-0 head a source line opens: a declared name (function, class, const, let, var) or an assigned member. */
export function headOf(line: string): Candidate | null {
  const declared = line.match(DECLARED) || line.match(CLASS_HEAD);
  // Each of the two patterns captures the name in group 1 or 2 whenever it matches.
  if (declared) return { kind: 'name', name: declared[1] ?? declared[2] ?? '' };
  const member = line.match(MEMBER_HEAD);
  return member ? { kind: 'member', name: memberLabel(member) } : null;
}

/** Does the token at `index` come directly after a single `.` (a property read), not after a spread `...`? */
export const afterSingleDot = (line: string, index: number): boolean => line[index - 1] === '.' && line[index - 2] !== '.';

/** The index just past the body of the head at `index`: the lines BODY_GOES_ON keeps going, less the blank lines at its end. */
export function bodyEnd(lines: readonly string[], index: number): number {
  let end = index + 1;
  while (end < lines.length && BODY_GOES_ON.test(lineAt(lines, end))) end++;
  while (end > index + 1 && !lineAt(lines, end - 1).trim()) end--;
  return end;
}
