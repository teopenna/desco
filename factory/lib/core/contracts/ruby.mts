// Part of factory/lib/core.mts, split by area: the contracts area, whose index.mts lists its public names. Callers import from core.mts, not from here.
import type { Declaration } from './declarations.mts';

const RB_DEF = /^(\s*)(?:(private|protected|public)\s+)?def\s+(?:self\.)?([A-Za-z_]\w*[?!=]?)/;
const RB_TYPE = /^(\s*)(class|module)\s+([A-Z][\w:]*)/;
const RB_MAGIC = /^#\s*(?:frozen_string_literal|typed|encoding|warn_indent):/;

/** Ruby classes, modules and public methods (not after a bare private or protected, no leading underscore), with their # comment. */
export function rubyDeclarations(lines: string[]): Declaration[] {
  const found: Declaration[] = [];
  const hidden = new Map<number, boolean>();
  const lineAt = (n: number): string => lines[n] ?? '';
  for (let i = 0; i < lines.length; i += 1) {
    const line = lineAt(i);
    const indent = line.length - line.trimStart().length;
    const bare = line.trim().match(/^(private|protected|public)$/);
    if (bare) {
      hidden.set(indent, bare[1] !== 'public');
      continue;
    }
    const ty = line.match(RB_TYPE);
    const def = ty ? null : line.match(RB_DEF);
    // A line that is neither a type nor a def has no name.
    const name = ty ? ty[3] : def?.[3];
    if (name === undefined) continue;
    if (ty) for (const k of [...hidden.keys()]) if (k > indent) hidden.delete(k);
    if (def && (def[2] === 'private' || def[2] === 'protected' || hidden.get(indent) || name.startsWith('_'))) continue;
    const rest = line.slice(line.indexOf(name) + name.length);
    // An endless method (def x = 1) or one closed on its own line is a helper.
    if (def && (/^\s*(?:\([^)]*\))?\s*=[^=~]/.test(rest) || /;\s*end\s*$/.test(rest))) continue;
    let last = lines.length - 1;
    for (let j = i + 1; j < lines.length; j += 1) {
      const l = lineAt(j);
      if (l.length - l.trimStart().length === indent && /^end\b/.test(l.trim())) { last = j; break; }
    }
    let start = i - 1;
    while (start >= 0 && lineAt(start).trim().startsWith('#') && !RB_MAGIC.test(lineAt(start).trim())) start -= 1;
    const doc = start < i - 1 ? { start: start + 1, end: i - 1 } : null;
    const params = Boolean(def) && (/^\s*\(\s*[^)\s]/.test(rest) || /^\s+[A-Za-z_*&]/.test(rest));
    found.push({ kind: ty ? 'class' : 'function', name, first: i, last, doc, params, ownLineOnly: Boolean(ty) });
  }
  return found;
}
