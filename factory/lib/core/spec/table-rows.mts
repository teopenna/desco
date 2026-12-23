// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
import { NEW_PROBE, probeKey } from '../tables.mts';
import type { TableState } from '../tables.mts';
import { spanBodies } from './code-spans.mts';

/** Why sectionTable could not read a section's table, for each state but 'ok' and 'no-section'. */
export const TABLE_REASONS: Record<Exclude<TableState, 'ok' | 'no-section'>, (line: string | null) => string> = {
  'no-table': () => 'it has no table outside a code block or HTML comment',
  header: (line) => `its first table line is ${line}`,
  separator: () => 'the line under its header is not a three-cell separator',
};
// A cell passes when, as compared (probeKey), it holds a letter or digit and is not a bare <placeholder> or TBD.
export const namesSomething = (cell: string): boolean => NEW_PROBE.test(probeKey(cell));

/** A row's cells when it has exactly three. */
export function threeCells(cells: readonly string[]): [string, string, string] | null {
  const [a, b, c] = cells;
  return cells.length === 3 && a !== undefined && b !== undefined && c !== undefined ? [a, b, c] : null;
}

// A Where cell that reads as the word none once compared (probeKey): **None.**, `none`, n_o_n_e.
export const NONE_WHERE = new Set(['none', 'none.']);
export const spanNamesSomething = (cell: string): boolean => spanBodies(cell).some(namesSomething);
