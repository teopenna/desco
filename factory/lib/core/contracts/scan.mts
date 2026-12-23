// Part of factory/lib/core.mts, split by area: the contracts area, whose index.mts lists its public names. Callers import from core.mts, not from here.
import type { Span } from './declarations.mts';

/** True for a line of only spaces and tabs. */
export const isBlank = (line: string): boolean => line.replace(/[ \t]/g, '') === '';
/** True for a line that starts at column 0 with something other than a space or a tab. */
export const atColumn0 = (line: string): boolean => !isBlank(line) && line[0] !== ' ' && line[0] !== '\t';
/** The index of the first character at or after `i` that is not a space or a tab. */
export function skipBlanks(line: string, i: number): number {
  while (line[i] === ' ' || line[i] === '\t') i += 1;
  return i;
}

/** A C# line with its string and character literals and any // comment removed, so braces and semicolons can be counted. */
export const csCode = (line: string): string => line.replace(/@?"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '""').replace(/\/\/.*$/, '');

/** The index of the last line of a C# declaration starting at `i`: its block's closing brace, or its `;` when it has none. */
export function csExtentEnd(lines: string[], i: number): number {
  let depth = 0;
  let opened = false;
  for (let j = i; j < lines.length; j += 1) {
    for (const ch of csCode(lines[j] ?? '')) {
      if (ch === '{') { depth += 1; opened = true; } else if (ch === '}') depth -= 1;
      else if (ch === ';' && !opened && depth === 0) return j;
      if (opened && depth === 0) return j;
    }
  }
  return lines.length - 1;
}

/** True when the parameter list opened by the first `(` at or after line `i` holds something before its `)`. */
export function listHasItems(lines: string[], i: number, from = 0): boolean {
  const k = (lines[i] ?? '').indexOf('(', from);
  if (k === -1) return false;
  for (let j = i; j < lines.length && j < i + 20; j += 1) {
    const line = lines[j] ?? '';
    const text = j === i ? line.slice(k + 1) : line;
    const next = text.trim();
    if (next) return next[0] !== ')';
  }
  return false;
}

/** The /** *\/ block directly above line `i`, at any indentation, past blank lines and @Annotation lines, or null. */
export function javadocAbove(lines: string[], i: number): Span | null {
  const lineAt = (n: number): string => lines[n] ?? '';
  let k = i - 1;
  while (k >= 0 && (isBlank(lineAt(k)) || lineAt(k).trim().startsWith('@'))) k -= 1;
  if (k < 0 || !lineAt(k).trim().endsWith('*/')) return null;
  for (let open = k; open >= 0; open -= 1) {
    const text = lineAt(open).trim();
    if (text.startsWith('/*')) return text.startsWith('/**') ? { start: open, end: k } : null;
  }
  return null;
}
