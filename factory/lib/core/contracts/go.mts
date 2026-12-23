// Part of factory/lib/core.mts, split by area: the contracts area, whose index.mts lists its public names. Callers import from core.mts, not from here.
import type { Declaration } from './declarations.mts';
import { atColumn0, listHasItems } from './scan.mts';

/** A Go line with its strings, runes and any // comment removed, so braces can be counted. */
const goCode = (line: string): string => line.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`]*`/g, '""').replace(/\/\/.*$/, '');
const GO_FUNC = /^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/;
const GO_TYPE = /^type\s+([A-Za-z_]\w*)\b/;

/** Go exported (capitalized) functions, methods and types at column 0, each with the // lines directly above it. */
export function goDeclarations(lines: string[]): Declaration[] {
  const found: Declaration[] = [];
  const lineAt = (n: number): string => lines[n] ?? '';
  for (let i = 0; i < lines.length; i += 1) {
    const fn = lineAt(i).match(GO_FUNC);
    const ty = fn ? null : lineAt(i).match(GO_TYPE);
    const name = fn?.[1] ?? ty?.[1];
    if (!name || !/^[A-Z]/.test(name)) continue;
    let depth = 0;
    let opened = false;
    let last = lines.length - 1;
    outer: for (let j = i; j < lines.length; j += 1) {
      for (const ch of goCode(lineAt(j))) {
        if (ch === '{') { depth += 1; opened = true; } else if (ch === '}') depth -= 1;
        if (opened && depth === 0) { last = j; break outer; }
      }
      if (!opened && j > i && atColumn0(lineAt(j))) { last = j - 1; break; }
      if (!opened && j === i) { last = i; break; }
    }
    if (last === i) continue;
    let start = i - 1;
    while (start >= 0 && lineAt(start).startsWith('//')) start -= 1;
    const doc = start < i - 1 ? { start: start + 1, end: i - 1 } : null;
    const at = lineAt(i).indexOf(name, fn ? lineAt(i).indexOf(')') + 1 : 0) + name.length;
    found.push({ kind: fn ? 'function' : 'class', name, first: i, last, doc, params: Boolean(fn) && listHasItems(lines, i, at), ownLineOnly: false });
  }
  return found;
}
