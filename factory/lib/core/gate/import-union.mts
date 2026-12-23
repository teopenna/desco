// Part of factory/lib/core.mts, split by area: the gate area, whose index.mts lists its public names. Callers import from core.mts, not from here.
import { diff3Blocks } from './conflict-blocks.mts';
import type { Diff3Block } from './conflict-blocks.mts';

/** The line patterns of one plain named import (importGrammar). */
interface ImportGrammar {
  open: RegExp;
  entry: RegExp;
  close: RegExp;
  oneLine: RegExp;
}

/** One side's import statement: on one line or one entry per line, its entries, their indents, and what follows the list. */
interface ParsedImport {
  layout: 'one' | 'multi';
  entries: string[];
  indents: string[];
  tail: string;
}

/** A diff3 block of an import list, read: the names each side added, and their sorted union. */
interface UnionBlock extends Diff3Block {
  added: { ours: string[]; theirs: string[] };
  union: string[];
}

const SIDES = ['ours', 'base', 'theirs'] as const;

/** The line grammar of a plain named import from `module` (spec of job 191): every regex is anchored and linear. */
function importGrammar(module: string): ImportGrammar {
  const ident = '[A-Za-z_$][A-Za-z0-9_$]*';
  const entry = `${ident}(?: as ${ident})?`;
  const spec = `\\.{1,2}/(?:[^'"\\s/]+/)*${module.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`;
  return {
    open: /^import \{$/,
    entry: new RegExp(`^([ \\t]+)(${entry}),$`),
    close: new RegExp(`^\\} from (['"])(${spec})\\1;?$`),
    oneLine: new RegExp(`^import \\{ (${entry}(?:, ${entry})*) \\} from (['"])(${spec})\\2;?$`),
  };
}

/** One side's statement as { layout, entries, indents, tail }, or null when it is not a plain named import. */
function parseImport(lines: readonly string[], g: ImportGrammar): ParsedImport | null {
  const [first = '', last = ''] = [lines[0], lines.at(-1)];
  if (lines.length === 1) {
    const m = g.oneLine.exec(first);
    if (!m) return null;
    const [, list = ''] = m;
    return { layout: 'one', entries: list.split(', '), indents: [], tail: first.slice(`import { ${list} }`.length) };
  }
  if (lines.length < 2 || !g.open.test(first) || !g.close.test(last)) return null;
  const rows = lines.slice(1, -1).map((l) => g.entry.exec(l));
  const matched = rows.filter((m): m is RegExpExecArray => m !== null);
  if (matched.length !== rows.length) return null;
  return { layout: 'multi', entries: matched.map((m) => m[2] ?? ''), indents: matched.map((m) => m[1] ?? ''), tail: last };
}

/** The entries a block's section lists: its entry lines, or the names of its one-line import. */
const sectionEntries = (lines: readonly string[], g: ImportGrammar): string[] => lines.flatMap((l) => g.entry.exec(l)?.[2] ?? g.oneLine.exec(l)?.[1]?.split(', ') ?? []);

/** Does a list of entries bind an imported name or a local name twice? */
function bindsTwice(entries: readonly string[]): boolean {
  const pairs = entries.map((e) => e.split(' as '));
  const twice = (names: (string | undefined)[]): boolean => new Set(names).size !== names.length;
  return twice(pairs.map((p) => p[0])) || twice(pairs.map((p) => p.at(-1)));
}

/** Parses the three side statements of a span: null when they differ in layout, indent or tail. */
function parseSides(sides: readonly string[][], g: ImportGrammar): ParsedImport[] | null {
  const read = sides.map((lines) => parseImport(lines, g));
  const parsed = read.filter((p): p is ParsedImport => p !== null);
  if (parsed.length !== read.length) return null;
  const same = <T,>(xs: readonly T[]): boolean => xs.every((x) => x === xs[0]);
  if (!same(parsed.map((p) => p.layout)) || !same(parsed.map((p) => p.tail)) || !same(parsed.flatMap((p) => p.indents))) return null;
  return parsed;
}

/** One import block resolveImportList resolved: its lines, the import's first line, the names each side added, and the result. */
export interface ResolvedImportBlock {
  start: number;
  end: number;
  statement: number;
  ours: string[];
  theirs: string[];
  resolved: string[];
}

/** What resolveImportList gives: the resolved text and its blocks, or why the file is not a plain import-list conflict. */
export type ImportResolution = { ok: true; text: string; blocks: ResolvedImportBlock[] } | { ok: false; reason: string };

/**
 * Resolves a file whose diff3 conflict blocks all lie in one plain named import from `kind.module`, where each side
 * only added names: each block becomes the sorted union of its two sides. The reasons are checked in the spec's order
 * (I1 to I8) over the whole file. Lines outside the blocks are kept byte for byte; uniform CR LF is kept.
 */
export function resolveImportList(text: string, kind: { readonly module: string }): ImportResolution {
  const no = (reason: string): ImportResolution => ({ ok: false, reason });
  const parsed = diff3Blocks(text);
  if ('reason' in parsed) return no(parsed.reason);
  const { crlf, lines, blocks } = parsed;
  const [first] = blocks;
  const final = blocks.at(-1);
  if (!first || !final) return no('the file has no conflict markers');
  const line = (k: number): string => lines[k] ?? '';

  const g = importGrammar(kind.module);
  for (const [b, block] of blocks.entries()) {
    const before = blocks[b - 1];
    if (before && !lines.slice(before.end, block.start - 1).every((l) => g.entry.test(l))) return no('the conflict blocks do not lie in one import statement');
  }
  // The span: up from the first block over entry lines to an open line, down from the last to a close line.
  let top = first.start - 1;
  while (top > 0 && g.entry.test(line(top - 1))) top--;
  if (top > 0 && g.open.test(line(top - 1))) top--;
  let bottom = final.end;
  while (bottom < lines.length && g.entry.test(line(bottom))) bottom++;
  if (bottom < lines.length && g.close.test(line(bottom))) bottom++;
  // Lines [from, to) (0-based) with each block replaced by `pick(block)`; the span by default.
  const replaced = <B extends Diff3Block>(list: readonly B[], pick: (b: B) => string[], from = top, to = bottom): string[] => {
    const out: string[] = [];
    let i = from;
    for (const b of list) { out.push(...lines.slice(i, b.start - 1), ...pick(b)); i = b.end; }
    return [...out, ...lines.slice(i, to)];
  };
  const sides = parseSides(SIDES.map((side) => replaced(blocks, (b) => b[side])), g);
  if (!sides) return no(`a conflict block is not inside a plain named import from ${kind.module} on every side`);

  const unions: UnionBlock[] = [];
  for (const b of blocks) {
    const e = { ours: sectionEntries(b.ours, g), base: sectionEntries(b.base, g), theirs: sectionEntries(b.theirs, g) };
    if (e.base.some((x) => !e.ours.includes(x) || !e.theirs.includes(x))) return no('a side removed or changed an imported name');
    unions.push({ ...b, added: { ours: e.ours.filter((x) => !e.base.includes(x)), theirs: e.theirs.filter((x) => !e.base.includes(x)) }, union: [...new Set([...e.ours, ...e.theirs])].sort() });
  }
  const indent = sides.flatMap((s) => s.indents)[0] ?? '  ';
  const [lead] = sides;
  const resolve = (b: UnionBlock): string[] => {
    if (lead?.layout === 'one') return [`import { ${b.union.join(', ')} }${lead.tail}`];
    const [openLine] = b.ours;
    const closeLine = b.ours.at(-1);
    const open = openLine !== undefined && g.open.test(openLine) ? [openLine] : [];
    const close = closeLine !== undefined && g.close.test(closeLine) ? [closeLine] : [];
    return [...open, ...b.union.map((n) => `${indent}${n},`), ...close];
  };
  const merged = parseSides([replaced(unions, resolve)], g);
  if ([...sides, ...(merged ?? [])].some((s) => bindsTwice(s.entries))) return no('the import would bind a name twice');
  if (!merged) return no('the resolved import does not re-parse');

  const joined = replaced(unions, resolve, 0, lines.length).join('\n');
  return {
    ok: true,
    text: crlf ? joined.replace(/\n/g, '\r\n') : joined,
    blocks: unions.map((b) => ({ start: b.start, end: b.end, statement: top + 1, ours: b.added.ours, theirs: b.added.theirs, resolved: b.union })),
  };
}
