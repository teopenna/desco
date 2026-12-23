// Part of factory/lib/core.mts, split by area: the contracts area, whose index.mts lists its public names. Callers import from core.mts, not from here.
import type { Declaration, Span } from './declarations.mts';
import { atColumn0, isBlank, listHasItems } from './scan.mts';

const PY_DEF = /^(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/;
const PY_CLASS = /^class\s+([A-Za-z_]\w*)/;
const PY_DOC_OPEN = /^[rRuUbBfF]{0,2}("""|''')/;

/** Python top-level public functions and classes (names without a leading underscore), each with its docstring. */
export function pythonDeclarations(lines: string[]): Declaration[] {
  const found: Declaration[] = [];
  const lineAt = (n: number): string => lines[n] ?? '';
  for (let i = 0; i < lines.length; i += 1) {
    const def = lineAt(i).match(PY_DEF);
    const cls = def ? null : lineAt(i).match(PY_CLASS);
    const name = def?.[1] ?? cls?.[1];
    if (!name || name.startsWith('_')) continue;
    // The signature ends at the first line, outside brackets, whose code ends with ':'.
    let depth = 0;
    let sigEnd = -1;
    let tail = '';
    for (let j = i; j < lines.length && sigEnd === -1; j += 1) {
      const code = lineAt(j).replace(/(["'])(?:(?!\1)[^\\]|\\.)*\1/g, '""').replace(/#.*$/, '');
      for (let c = 0; c < code.length; c += 1) {
        const ch = code.charAt(c);
        if ('([{'.includes(ch)) depth += 1;
        else if (')]}'.includes(ch)) depth -= 1;
        else if (ch === ':' && depth === 0) {
          sigEnd = j;
          tail = code.slice(c + 1).trim();
          break;
        }
      }
    }
    if (sigEnd === -1) continue;
    let last = sigEnd;
    for (let j = sigEnd + 1; j < lines.length; j += 1) {
      const l = lineAt(j);
      if (atColumn0(l) && !l.startsWith('#') && !')]}'.includes(l.charAt(0))) break;
      if (!isBlank(l)) last = j;
    }
    // A one-line function (`def f(x): return x`) is a helper; a class always needs its docstring.
    if (def && tail && last === sigEnd) continue;
    let b = sigEnd + 1;
    while (b <= last && isBlank(lineAt(b))) b += 1;
    let doc: Span | null = null;
    const open = b <= last ? lineAt(b).trim().match(PY_DOC_OPEN) : null;
    if (open) {
      // The match ends with its quote group, three characters long.
      const quote = open[0].slice(-3);
      const after = lineAt(b).trim().slice(open[0].length);
      let end = after.includes(quote) ? b : -1;
      for (let j = b + 1; end === -1 && j <= last; j += 1) if (lineAt(j).includes(quote)) end = j;
      doc = { start: b, end: end === -1 ? last : end };
    }
    let first = i;
    while (first > 0 && lineAt(first - 1).startsWith('@')) first -= 1;
    found.push({ kind: def ? 'function' : 'class', name, first: i, top: first, last, doc, params: Boolean(def) && listHasItems(lines, i), ownLineOnly: false });
  }
  return found;
}
