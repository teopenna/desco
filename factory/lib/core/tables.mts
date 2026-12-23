// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
// The three-cell tables the spec, spec check and build files hold: their cells, HTML comments around them, and a probe Input as compared.
import { INVISIBLE, blankCode, fenced, sectionLines } from './markdown.mts';
import type { FencedLine } from './markdown.mts';

/** A line as commentedLines marks it: `commented` when an HTML comment covers it. */
export interface CommentableLine extends FencedLine {
  commented?: boolean;
}

/** One row of a section's table: its cells, its line trimmed, and its place in the table. */
export interface TableRow {
  cells: string[];
  line: string;
  at: number;
}

/** How far sectionTable got: 'ok', or where the table could not be read. */
export type TableState = 'ok' | 'no-section' | 'no-table' | 'header' | 'separator';

/** A section's table as sectionTable reads it. */
export interface SectionTable {
  state: TableState;
  line: string | null;
  rows: Map<string, TableRow[]>;
}

// A three-cell table's separator line, alignment colons allowed.
export const TABLE_SEPARATOR = /^(?:\|\s*:?-+:?\s*){3}\|?\s*$/;

export const tableCells = (line: string): string[] => {
  const cells = line.trim().split(/(?<!\\)\|/).slice(1);
  if (/(?<!\\)\|\s*$/.test(line) && cells.length) cells.pop();
  return cells.map((c) => c.trim().replace(/\\\|/g, '|'));
};

/**
 * Sets `commented` on each line outside a fence that an HTML comment covers: one is open at its start, or
 * `<!--` occurs on it. A comment runs from `<!--` to the next `-->`; markers inside inline code do nothing.
 */
export function commentedLines<T extends CommentableLine[]>(lines: T): T {
  let open = false;
  for (const l of lines) {
    l.commented = open && !l.inFence;
    if (!l.inFence) for (const m of blankCode(l.line).matchAll(/<!--|-->/g)) if (m[0] === '<!--') open = l.commented = true; else open = false;
  }
  return lines;
}

/** A probe Input as compared: NFKC, no invisible or control characters, backticks or emphasis marks, one space, lower case. */
export const probeKey = (s: string): string => s.normalize('NFKC').replace(INVISIBLE, '').replace(/[`*_~\p{Cc}]/gu, '').replace(/\s+/g, ' ').trim().toLowerCase();
// A key that holds a letter or digit and is not a bare <placeholder> or TBD.
export const NEW_PROBE = /^(?!(?:<[^<>]*>|tbd)\.?$).*[\p{L}\p{N}]/u;

/**
 * The first three-cell table under the first `## <section>` heading: `{ state, line, rows }`. `rows` groups the rows
 * by the first cell as compared (probeKey), keys in the order of their first row; each row is `{ cells, line, at }`,
 * `at` its place in the table. `header` is the header's cells, lower case, joined by `|`. Only the first run of pipe
 * lines outside a fence or an HTML comment is read, and no row at all unless `state` is 'ok':
 * 'no-section' (no heading outside a fence or comment), 'no-table' (no pipe line in the section), 'header' (the first
 * pipe line, which `line` holds trimmed, is not that header), 'separator' (the next line is not a three-cell separator).
 */
export function sectionTable(text: string, section: string, header: string): SectionTable {
  const marked: CommentableLine[] = commentedLines(fenced(text.normalize('NFKC').replace(INVISIBLE, ''), true));
  const lines = marked.map((l) => (l.commented ? { ...l, inFence: true } : l));
  const body = sectionLines(lines, section);
  const rows = new Map<string, TableRow[]>();
  const result = (state: TableState, line: string | null = null): SectionTable => ({ state, line, rows });
  if (!body) return result('no-section');
  const isRow = (l: CommentableLine | undefined): boolean => Boolean(l && !l.inFence && l.line.startsWith('|'));
  const start = body.findIndex(isRow);
  const first = body[start];
  if (start < 0 || !first) return result('no-table');
  if (tableCells(first.line).join('|').toLowerCase() !== header) return result('header', first.line.trim());
  const separator = body[start + 1];
  if (!isRow(separator) || !separator || !TABLE_SEPARATOR.test(separator.line)) return result('separator');
  let at = 0;
  for (const l of body.slice(start + 2)) {
    if (!isRow(l)) break;
    const cells = tableCells(l.line);
    const key = probeKey(cells[0] ?? '');
    const group = rows.get(key) ?? [];
    if (!rows.has(key)) rows.set(key, group);
    group.push({ cells, line: l.line.trim(), at: at++ });
  }
  return result('ok');
}

export const sectionTableRows = (text: string, section: string, header: string): Map<string, TableRow[]> => sectionTable(text, section, header).rows;
