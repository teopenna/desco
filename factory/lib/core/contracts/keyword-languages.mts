// Part of factory/lib/core.mts, split by area: the contracts area, whose index.mts lists its public names. Callers import from core.mts, not from here.
import type { Declaration, DeclKind, Span } from './declarations.mts';
import { atColumn0, csCode, csExtentEnd, isBlank, javadocAbove, listHasItems } from './scan.mts';

/** The leading modifier words of a declaration's code, and the code after them. */
function splitModifiers(code: string, modifiers: ReadonlySet<string>): { mods: Set<string>; rest: string } {
  const mods = new Set<string>();
  let rest = code;
  for (;;) {
    const word = rest.match(/^[A-Za-z_]\w*(?:\([^)]*\)|\[[^\]]*\])?/)?.[0];
    if (!word) break;
    const bare = word.replace(/[([].*$/, '');
    if (!modifiers.has(bare) || !/^\s/.test(rest.slice(word.length))) break;
    mods.add(word);
    rest = rest.slice(word.length).trimStart();
  }
  return { mods, rest };
}

/** The identifier just before the first '(' of a code line, or null. */
function nameBeforeParen(code: string): string | null {
  const paren = code.indexOf('(');
  if (paren <= 0) return null;
  return code.slice(0, paren).trimEnd().match(/[A-Za-z_]\w*$/)?.[0] ?? null;
}

const indentOf = (line: string): number => line.length - line.trimStart().length;

/** The last line of a body that continues on lines indented deeper than `indent` after line `j`. */
function indentEnd(lines: string[], j: number, indent: number): number {
  let last = j;
  for (let m = j + 1; m < lines.length; m += 1) {
    const line = lines[m] ?? '';
    if (isBlank(line)) continue;
    if (indentOf(line) <= indent) break;
    last = m;
  }
  return last;
}

/**
 * The last line of a declaration in a language with optional semicolons (Kotlin, Scala, Swift): its brace block, or an
 * expression body after '=' or a Scala 3 ':' that runs on deeper-indented lines. A declaration with neither is one line.
 */
function bodyExtent(lines: string[], i: number): number {
  const own = lines[i] ?? '';
  const indent = indentOf(own);
  let depth = 0;
  for (let j = i; j < lines.length && j < i + 30; j += 1) {
    const code = csCode(lines[j] ?? '');
    for (let c = 0; c < code.length; c += 1) {
      const ch = code[c];
      if (ch === '(' || ch === '[') depth += 1;
      else if (ch === ')' || ch === ']') depth -= 1;
      else if (depth === 0 && ch === '{') return csExtentEnd(lines, j);
      else if (depth === 0 && ch === '=' && !'=>'.includes(code[c + 1] ?? ' ') && !'=!<>'.includes(code[c - 1] ?? ' ')) return indentEnd(lines, j, indent);
    }
    if (depth <= 0 && /:\s*$/.test(code) && j > i - 1 && /^\s*(?:class|object|trait|enum)\b|\bdef\b/.test(own)) return indentEnd(lines, j, indent);
    if (depth <= 0) return j;
  }
  return i;
}

/** The last line of a brace declaration, or -1 when a ';' ends it before any '{' (a prototype or a call). */
function definitionEnd(lines: string[], i: number): number {
  for (let j = i; j < lines.length && j < i + 30; j += 1) {
    const code = csCode(lines[j] ?? '');
    const brace = code.indexOf('{');
    const semi = code.indexOf(';');
    if (semi !== -1 && (brace === -1 || semi < brace)) return -1;
    if (brace !== -1) return csExtentEnd(lines, j);
  }
  return -1;
}

/** A doc comment directly above line `i` in either form, past blank lines and lines `skip` matches: /** *\/ first, then ///. */
function eitherDocAbove(lines: string[], i: number, skip: RegExp): Span | null {
  const lineAt = (n: number): string => lines[n] ?? '';
  let k = i - 1;
  while (k >= 0 && (isBlank(lineAt(k)) || skip.test(lineAt(k).trim()))) k -= 1;
  if (k < 0) return null;
  const text = lineAt(k).trim();
  if (text.endsWith('*/')) {
    for (let open = k; open >= 0; open -= 1) {
      const head = lineAt(open).trim();
      if (head.startsWith('/*')) return head.startsWith('/**') ? { start: open, end: k } : null;
    }
    return null;
  }
  let start = k;
  while (start >= 0 && lineAt(start).trim().startsWith('///')) start -= 1;
  return start < k ? { start: start + 1, end: k } : null;
}

const KT_MODIFIERS: ReadonlySet<string> = new Set(['public', 'private', 'protected', 'internal', 'open', 'abstract', 'override', 'final', 'data', 'sealed', 'inline', 'suspend', 'operator', 'infix', 'tailrec', 'external', 'const', 'lateinit', 'enum', 'annotation', 'inner', 'value', 'expect', 'actual', 'companion']);
const SCALA_MODIFIERS: ReadonlySet<string> = new Set(['private', 'protected', 'override', 'final', 'sealed', 'abstract', 'implicit', 'lazy', 'case', 'inline', 'transparent', 'open', 'infix', 'opaque']);
const SWIFT_MODIFIERS: ReadonlySet<string> = new Set(['public', 'open', 'private', 'fileprivate', 'internal', 'final', 'static', 'override', 'mutating', 'nonmutating', 'convenience', 'required', 'dynamic', 'nonisolated', 'indirect', 'lazy', 'weak', 'unowned']);
const RUST_MODIFIERS: ReadonlySet<string> = new Set(['async', 'const', 'unsafe', 'extern', 'default']);
const PHP_MODIFIERS: ReadonlySet<string> = new Set(['public', 'protected', 'private', 'static', 'abstract', 'final', 'readonly']);
const C_SKIP: ReadonlySet<string> = new Set(['static', 'typedef', 'if', 'else', 'for', 'while', 'do', 'switch', 'return', 'using', 'namespace', 'template', 'class', 'union', 'enum', 'extern', 'goto', 'case', 'default', 'sizeof', 'define']);
const hidden = (mods: ReadonlySet<string>, words: readonly string[]): boolean => [...mods].some((m) => words.includes(m.replace(/[([].*$/, '')));

/** A declaration a keyword language's line holds: its kind and its name (null or undefined when none was read). */
interface KeywordHit {
  kind: DeclKind;
  name: string | null | undefined;
}

/** How a keyword language marks its public declarations, where they end and their doc comments. */
interface KeywordLang {
  annotation: RegExp;
  skip: RegExp;
  doc: (lines: string[], i: number) => Span | null;
  extent: (lines: string[], i: number) => number;
  columnZero?: boolean;
  decl(code: string): KeywordHit | null;
}

/** The languages keywordDeclarations reads. */
export type KeywordLangId = 'kotlin' | 'scala' | 'swift' | 'rust' | 'php' | 'c' | 'cpp';

const C_LANG: KeywordLang = {
  annotation: /^\[\[[^\]]*\]\]\s*/, skip: /^\[\[/, doc: (lines, i) => eitherDocAbove(lines, i, /^\[\[/), extent: (lines, i) => { const end = definitionEnd(lines, i); return end === -1 ? i : end; },
  columnZero: true,
  decl(code) {
    const first = code.match(/^[A-Za-z_]\w*/)?.[0];
    if (!first || C_SKIP.has(first) || code.startsWith('#')) return null;
    const paren = code.indexOf('(');
    if (paren <= 0 || code.slice(0, paren).includes('=')) return null;
    const name = nameBeforeParen(code);
    // main is the program's entry, and a name with no return type before it is a macro call.
    if (!name || name === 'main' || C_SKIP.has(name) || code.slice(0, paren).trim() === name) return null;
    return { kind: 'function', name };
  },
};

/** Each language's declaration test on a line's code (annotations removed): `{ kind, name }` or null. */
const KEYWORD_LANGS: Record<KeywordLangId, KeywordLang> = {
  kotlin: {
    annotation: /^@[\w.:]+(?:\([^)]*\))?\s+/, skip: /^@/, doc: javadocAbove, extent: bodyExtent,
    decl(code) {
      const { mods, rest } = splitModifiers(code, KT_MODIFIERS);
      if (hidden(mods, ['private', 'internal']) || mods.has('enum') || mods.has('annotation')) return null;
      if (/^fun\b/.test(rest)) return { kind: 'function', name: nameBeforeParen(rest.slice(3)) };
      const type = rest.match(/^(class|object)\s+([A-Za-z_]\w*)/);
      return type ? { kind: 'class', name: type[2] } : null;
    },
  },
  scala: {
    annotation: /^@[\w.]+(?:\([^)]*\))?\s+/, skip: /^@/, doc: javadocAbove, extent: bodyExtent,
    decl(code) {
      const { mods, rest } = splitModifiers(code, SCALA_MODIFIERS);
      if (hidden(mods, ['private'])) return null;
      const def = rest.match(/^def\s+([A-Za-z_]\w*)/);
      if (def) return { kind: 'function', name: def[1] };
      const type = rest.match(/^(class|object)\s+([A-Za-z_]\w*)/);
      return type ? { kind: 'class', name: type[2] } : null;
    },
  },
  swift: {
    annotation: /^@\w+(?:\([^)]*\))?\s+/, skip: /^@/, doc: (lines, i) => eitherDocAbove(lines, i, /^@/), extent: bodyExtent,
    decl(code) {
      const split = splitModifiers(code, SWIFT_MODIFIERS);
      const mods = split.mods;
      let rest = split.rest;
      // `class func` and `class var` use class as a modifier.
      if (/^class\s+(?:func|var)\b/.test(rest)) rest = rest.slice(5).trimStart();
      if (!mods.has('public') && !mods.has('open')) return null;
      if (/^func\b/.test(rest)) return { kind: 'function', name: nameBeforeParen(rest.slice(4).replace(/<[^<>]*>(?=\s*\()/, '')) };
      if (/^init[?!]?\s*[(<]/.test(rest)) return { kind: 'function', name: 'init' };
      const type = rest.match(/^(class|struct|actor)\s+([A-Za-z_]\w*)/);
      return type ? { kind: 'class', name: type[2] } : null;
    },
  },
  rust: {
    annotation: /^#\[[^\]]*\]\s*/, skip: /^#!?\[/, doc: (lines, i) => eitherDocAbove(lines, i, /^#!?\[/), extent: (lines, i) => { const end = definitionEnd(lines, i); return end === -1 ? i : end; },
    decl(code) {
      if (!/^pub\s/.test(code)) return null;
      const { rest } = splitModifiers(code.slice(3).trimStart().replace(/^""\s*/, ''), RUST_MODIFIERS);
      const after = rest.replace(/^""\s*/, '');
      const fn = after.match(/^fn\s+([A-Za-z_]\w*)/);
      if (fn) return { kind: 'function', name: fn[1] };
      const type = after.match(/^struct\s+([A-Za-z_]\w*)/);
      return type ? { kind: 'class', name: type[1] } : null;
    },
  },
  php: {
    annotation: /^#\[[^\]]*\]\s*/, skip: /^#\[/, doc: (lines, i) => eitherDocAbove(lines, i, /^#\[/), extent: (lines, i) => { const end = definitionEnd(lines, i); return end === -1 ? i : end; },
    decl(code) {
      const { mods, rest } = splitModifiers(code, PHP_MODIFIERS);
      if (mods.has('private')) return null;
      const fn = rest.match(/^function\s+&?([A-Za-z_]\w*)\s*\(/);
      if (fn) return { kind: 'function', name: fn[1] };
      const type = rest.match(/^class\s+([A-Za-z_]\w*)/);
      return type ? { kind: 'class', name: type[1] } : null;
    },
  },
  c: C_LANG,
  cpp: C_LANG,
};

/** Public declarations of Kotlin, Scala, Swift, Rust, PHP, C and C++, each with the doc comment above it. */
export function keywordDeclarations(lines: string[], lang: KeywordLangId): Declaration[] {
  const L = KEYWORD_LANGS[lang];
  const found: Declaration[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    if (L.columnZero && !atColumn0(line)) continue;
    let code = csCode(line).trim();
    for (let next = code.replace(L.annotation, ''); next !== code; next = code.replace(L.annotation, '')) code = next;
    const d = L.decl(code);
    if (!d || !d.name) continue;
    const last = L.extent(lines, i);
    // A one-line declaration (an expression body, a prototype, a unit struct) is a helper.
    if (last === i) continue;
    const at = line.indexOf(d.name) + d.name.length;
    // A Rust receiver (self, &self, &mut self) alone is not an input the caller passes.
    const receiver = line.slice(line.indexOf('(', at) + 1).trimStart().replace(/^&\s*/, '').replace(/^'\w+\s+/, '').replace(/^mut\s+/, '');
    const receiverOnly = lang === 'rust' && /^self\s*\)/.test(receiver);
    found.push({ kind: d.kind, name: d.name, first: i, last, doc: L.doc(lines, i), params: d.kind === 'function' && !receiverOnly && listHasItems(lines, i, at), ownLineOnly: d.kind === 'class' });
  }
  return found;
}
