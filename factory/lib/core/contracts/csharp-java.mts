// Part of factory/lib/core.mts, split by area: the contracts area, whose index.mts lists its public names. Callers import from core.mts, not from here.
import type { Declaration, DeclKind, Span } from './declarations.mts';
import { csCode, csExtentEnd, isBlank, javadocAbove, listHasItems } from './scan.mts';

const CS_MODIFIERS: ReadonlySet<string> = new Set(['public', 'protected', 'internal', 'private', 'static', 'abstract', 'sealed', 'virtual', 'override', 'async', 'partial', 'readonly', 'unsafe', 'extern', 'new', 'required', 'file']);
const CS_TYPE = /\b(class|record|struct|interface|enum)\s+([A-Za-z_]\w*)/;
const CS_NOT_METHOD = /\b(?:delegate|event|operator)\b|=[^>]/;

/** The /// lines directly above line `i`, past blank lines and [Attribute] lines, as `{ start, end }`, or null. */
function slashDocAbove(lines: string[], i: number): Span | null {
  const lineAt = (n: number): string => lines[n] ?? '';
  let k = i - 1;
  while (k >= 0 && (isBlank(lineAt(k)) || lineAt(k).trim().startsWith('['))) k -= 1;
  let start = k;
  while (start >= 0 && lineAt(start).trim().startsWith('///')) start -= 1;
  return start < k ? { start: start + 1, end: k } : null;
}

/** How a brace language marks its public declarations and their doc comments. */
interface BraceStyle {
  modifiers: ReadonlySet<string>;
  type: RegExp;
  notMethod: RegExp;
  docAbove: (lines: string[], i: number) => Span | null;
  annotation: RegExp;
}

const JAVA_MODIFIERS: ReadonlySet<string> = new Set(['public', 'protected', 'private', 'static', 'final', 'abstract', 'synchronized', 'native', 'default', 'strictfp', 'sealed', 'non-sealed', 'transient', 'volatile']);
const JAVA_TYPE = /\b(class|record|interface|enum)\s+([A-Za-z_$][\w$]*)/;
const JAVA_NOT_METHOD = /=[^=]|\bnew\b/;
const BRACE_STYLES: Record<'csharp' | 'java', BraceStyle> = {
  csharp: { modifiers: CS_MODIFIERS, type: CS_TYPE, notMethod: CS_NOT_METHOD, docAbove: slashDocAbove, annotation: /^\[[^\]]*\]\s*/ },
  java: { modifiers: JAVA_MODIFIERS, type: JAVA_TYPE, notMethod: JAVA_NOT_METHOD, docAbove: javadocAbove, annotation: /^@[\w.]+(?:\([^)]*\))?\s+/ },
};

/**
 * Public and protected types (class, record, struct) and methods of a brace language (C#, Java), each with the doc
 * comment above it. Interfaces and enums are not read: their members carry no body of their own.
 */
export function braceDeclarations(lines: string[], style: 'csharp' | 'java'): Declaration[] {
  const s = BRACE_STYLES[style];
  const found: Declaration[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    let code = csCode(line).trim();
    // Attributes or annotations on the declaration's own line, one at a time.
    for (let next = code.replace(s.annotation, ''); next !== code; next = code.replace(s.annotation, '')) code = next;
    const words = code.split(/\s+/);
    const lead = words[0];
    if (lead !== 'public' && lead !== 'protected') continue;
    if (lead === 'protected' && words[1] === 'private') continue;
    const type = code.match(s.type);
    const paren = code.indexOf('(');
    let kind: DeclKind;
    let name: string;
    if (type && (paren === -1 || (type.index !== undefined && type.index < paren))) {
      if (type[1] === 'interface' || type[1] === 'enum') continue;
      kind = 'class';
      name = type[2] ?? '';
    } else if (paren > 0 && !s.notMethod.test(code.slice(0, paren))) {
      const head = code.slice(0, paren).replace(/<[^<>]*>\s*$/, '').trim();
      name = head.split(/\s+/).at(-1) ?? '';
      if (!/^[A-Za-z_$][\w$]*$/.test(name) || s.modifiers.has(name)) continue;
      kind = 'function';
    } else continue;
    const last = csExtentEnd(lines, i);
    // A one-line declaration (an expression-bodied member, a positional record, an abstract method) is a helper.
    if (last === i) continue;
    const at = line.indexOf(name, line.indexOf(lead)) + name.length;
    found.push({ kind, name, first: i, last, doc: s.docAbove(lines, i), params: kind === 'function' && listHasItems(lines, i, at), ownLineOnly: kind === 'class' });
  }
  return found;
}
