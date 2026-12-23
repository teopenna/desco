// Part of factory/lib/core.mts, split by area: the contracts area, whose index.mts lists its public names. Callers import from core.mts, not from here.
import type { Declaration, DeclKind, Span } from './declarations.mts';
import { atColumn0, isBlank, skipBlanks } from './scan.mts';

const IDENT = '[A-Za-z_$][\\w$]*';
const EXPORTED_FUNCTION = new RegExp(`^export (default )?(?:async )?function\\b\\*? ?(${IDENT})?`);
const EXPORTED_CLASS = new RegExp(`^export (default )?(?:abstract )?class\\b ?(${IDENT})?`);
const EXPORTED_BINDING = new RegExp(`^export (?:const|let) (${IDENT})`);
const LOCAL_FUNCTION = new RegExp(`^(?:async )?function\\b\\*? ?(${IDENT})`);
const LOCAL_CLASS = new RegExp(`^class (${IDENT})`);
const LOCAL_BINDING = new RegExp(`^(?:const|let) (${IDENT})`);
const DEFAULT_NAME = new RegExp(`^export default (${IDENT});[ \\t]*$`);
const ARROW_AFTER_NAME = new RegExp(`^${IDENT} *=>`);
const ARROW_AFTER_PARAMS = /^\([^()]*\) *(?::[^=;]*)?=>/;
const ARROW_AFTER_CLOSE = /^\) *(?::[^=;]*)?=>/;

/**
 * True when a function's declaration line takes at least one parameter: the first `(` after its name opens a list that
 * is not empty, or the arrow's single parameter has no parentheses. A list that runs onto the next line counts as one.
 */
function takesParameters(line: string, name: string | null): boolean {
  const from = name && line.indexOf(name) !== -1 ? line.indexOf(name) + name.length : 0;
  const rhs = line.startsWith('export const') || line.startsWith('export let') || line.startsWith('const') || line.startsWith('let') ? rightHandSide(line) : null;
  if (rhs !== null && ARROW_AFTER_NAME.test(rhs.replace(/^async /, ''))) return true;
  const open = line.indexOf('(', from);
  if (open === -1) return false;
  const next = skipBlanks(line, open + 1);
  return next >= line.length || line[next] !== ')';
}

/** The right-hand side of an `export const|let` line: the text after its first `=` that is not part of `=>`, `==` or a type arrow. */
function rightHandSide(line: string): string | null {
  for (let k = 0; k < line.length; k += 1) {
    if (line[k] === '=' && line[k + 1] !== '>' && line[k + 1] !== '=' && line[k - 1] !== '=') return line.slice(k + 1).trim();
  }
  return null;
}

/** 'function', 'maybe' (a lone `(` whose arrow comes on a later column-0 line) or null, for a binding's right-hand side. */
function functionValue(rhs: string | null): 'function' | 'maybe' | null {
  if (rhs === null) return null;
  if (rhs.startsWith('function') && rhs.length > 8 && !/[\w$]/.test(rhs.charAt(8))) return 'function';
  if (rhs.startsWith('async ') || rhs.startsWith('async(')) return 'function';
  if (ARROW_AFTER_NAME.test(rhs) || ARROW_AFTER_PARAMS.test(rhs)) return 'function';
  return rhs === '(' ? 'maybe' : null;
}

/** A column-0 line's declaration, as declarationAt reads it. */
interface LineDeclaration {
  kind: DeclKind;
  name: string;
  exported: boolean;
  value?: 'function' | 'maybe';
}

/** A column-0 line's declaration: `{ kind, name, exported, value }` (value 'maybe' for a lone `(`), or null. */
function declarationAt(line: string): LineDeclaration | null {
  const fn = line.match(EXPORTED_FUNCTION);
  if (fn && (fn[2] || fn[1])) return { kind: 'function', name: fn[2] || 'default', exported: true };
  const cls = line.match(EXPORTED_CLASS);
  if (cls && (cls[2] || cls[1])) {
    const name = cls[2];
    return { kind: 'class', name: name && name !== 'extends' ? name : 'default', exported: true };
  }
  const binding = line.match(EXPORTED_BINDING)?.[1];
  if (binding !== undefined) {
    const value = functionValue(rightHandSide(line));
    return value ? { kind: 'function', name: binding, exported: true, value } : null;
  }
  const localFn = line.match(LOCAL_FUNCTION)?.[1];
  if (localFn !== undefined) return { kind: 'function', name: localFn, exported: false };
  const localCls = line.match(LOCAL_CLASS)?.[1];
  if (localCls !== undefined) return { kind: 'class', name: localCls, exported: false };
  const localBinding = line.match(LOCAL_BINDING)?.[1];
  if (localBinding !== undefined) {
    const value = functionValue(rightHandSide(line));
    return value ? { kind: 'function', name: localBinding, exported: false, value } : null;
  }
  return null;
}

/** The local names a file exports through column-0 `export { ... }` lists (not re-exports) and `export default name;`. */
function exportedLocalNames(lines: string[]): Set<string> {
  const names = new Set<string>();
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    const m = line.match(DEFAULT_NAME)?.[1];
    if (m !== undefined) names.add(m);
    if (!line.startsWith('export {')) continue;
    let end = i;
    while (end < lines.length && !(lines[end] ?? '').includes('}')) end += 1;
    if (end === lines.length) break;
    const closing = lines[end] ?? '';
    if (/\bfrom\b/.test(closing.slice(closing.indexOf('}')))) continue;
    const body = [...lines.slice(i, end), closing.slice(0, closing.indexOf('}'))].join('\n').slice('export {'.length);
    for (const piece of body.split(',')) {
      const local = (piece.split(' as ')[0] ?? '').trim();
      if (local) names.add(local);
    }
    i = end;
  }
  return names;
}

/** The last line index of the declaration starting at `i`: the last non-blank line before the next column-0 line not opening with } ) ]. */
function extentEnd(lines: string[], i: number): number {
  let last = i;
  for (let j = i + 1; j < lines.length; j += 1) {
    const line = lines[j] ?? '';
    if (atColumn0(line) && !'})]'.includes(line.charAt(0))) break;
    if (!isBlank(line)) last = j;
  }
  return last;
}

/** The doc block above line `i`: `{ start, end }` (indexes) of a /** comment, or null when there is none. */
function docBlockAbove(lines: string[], i: number): Span | null {
  let k = i - 1;
  const lineAt = (n: number): string => lines[n] ?? '';
  while (k >= 0 && (isBlank(lineAt(k)) || lineAt(k).startsWith('@') || lineAt(k).startsWith('//'))) k -= 1;
  if (k < 0 || !lineAt(k).replace(/[ \t]+$/, '').endsWith('*/')) return null;
  for (let open = k; open >= 0; open -= 1) {
    const text = lineAt(open).slice(skipBlanks(lineAt(open), 0));
    if (text.startsWith('/*')) return text.startsWith('/**') ? { start: open, end: k } : null;
  }
  return null;
}

/** An exported declaration of a JavaScript or TypeScript file, overloads grouped, with 0-based line indexes. */
interface JsExport {
  kind: DeclKind;
  name: string;
  first: number;
  last: number;
}

/** The exported declarations of a file's lines, overloads grouped: `{ kind, name, first, last }` with 0-based line indexes. */
function exportedDeclarations(lines: string[]): JsExport[] {
  const local = exportedLocalNames(lines);
  const found: JsExport[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    if (!atColumn0(line)) continue;
    const d = declarationAt(line);
    if (!d || !(d.exported || local.has(d.name))) continue;
    const last = extentEnd(lines, i);
    // A lone `(` is a function only when a later column-0 line of its extent closes it with an arrow.
    if (d.value === 'maybe' && !lines.slice(i + 1, last + 1).some((l) => ARROW_AFTER_CLOSE.test(l))) continue;
    const prev = found.at(-1);
    const onlyBlanksBetween = prev && lines.slice(prev.last + 1, i).every(isBlank);
    if (prev && prev.name === d.name && prev.kind === d.kind && onlyBlanksBetween) prev.last = last;
    else found.push({ kind: d.kind, name: d.name, first: i, last });
  }
  return found;
}

/**
 * The declarations a contract is required on, for each reader: `{ kind, name, first, last, doc, params, ownLineOnly }`,
 * 0-based lines. `doc` is the doc text's `{ start, end }` or null, `params` whether a function takes parameters, and
 * `ownLineOnly` that only an added declaration or doc line makes it checked (not a change inside its body).
 */
export function jsDeclarations(lines: string[]): Declaration[] {
  // A one-line function is a helper; a class always needs its block.
  return exportedDeclarations(lines).filter((d) => !(d.kind === 'function' && d.first === d.last)).map((d) => ({
    ...d,
    doc: docBlockAbove(lines, d.first),
    params: d.kind === 'function' && takesParameters(lines[d.first] ?? '', d.name === 'default' ? null : d.name),
    ownLineOnly: false,
  }));
}
