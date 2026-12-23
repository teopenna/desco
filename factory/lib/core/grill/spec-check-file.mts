// Part of factory/lib/core.mts: the grill area (#578), whose public names grill/index.mts lists.
// What job.mjs grill reads in a spec check file: its lessons, its sections checked and its earlier gaps.
// Callers import from core.mts, not from here.
import { listedEarlierItems } from '../memory/index.mts';
import { TABLE_REASONS, namesSomething, probe } from '../spec/index.mts';
import { LESSON_RESULTS } from '../context/index.mts';
import { isOneOf, isPlain } from '../values.mts';
import { letters } from '../markdown.mts';
import { NEW_PROBE, probeKey, sectionTable, sectionTableRows } from '../tables.mts';
import type { Probe } from '../spec/index.mts';
import type { TableRow } from '../tables.mts';

// ---------------------------------------------------------------- spec check files: lessons and sections

/** A lesson the brief lists as waiting for a check: its id, and its text when it has one. */
interface WaitingLesson {
  id: string;
  text?: unknown;
}

/**
 * What stops grill-<n>.md for the lessons waiting for a check that the job's brief carries: one problem `{ rule, message }`
 * at most per waiting id, in `waiting` order. [] when none is waiting. Never throws; takes its argument whole.
 * arg: { text, file, result: 'clear' | 'revise' | 'ask', waiting: [{ id, text }] }
 */
export function missingLessonRows(arg: unknown): Probe[] {
  if (!isPlain(arg) || !Array.isArray(arg.waiting)) return [];
  const given: readonly unknown[] = arg.waiting;
  const waiting = given.filter((w): w is WaitingLesson => isPlain(w) && typeof w.id === 'string');
  if (!waiting.length) return [];
  const file = typeof arg.file === 'string' ? arg.file : 'the spec check file';
  const rows = sectionTableRows(typeof arg.text === 'string' ? arg.text : '', 'Lessons waiting for a check', 'lesson|result|reason');
  return waiting.flatMap(({ id, text }) => {
    const mine = rows.get(probeKey(id)) || [];
    const [first] = mine;
    if (!first) {
      return [probe('lesson-row-missing', `${file} has no row for lesson ${id} in its "## Lessons waiting for a check" table (header | Lesson | Result | Reason |, then |---|---|---|). Add "| ${id} | met, gap or not applicable | why, in at least 20 letters |". The lesson says: ${typeof text === 'string' ? text : ''}`)];
    }
    if (mine.length > 1) return [probe('lesson-row-repeated', `${file} has ${mine.length} rows for lesson ${id}; give it exactly one.`)];
    const { cells, line } = first;
    const result = probeKey(cells[1] ?? '');
    if (cells.length !== 3 || !isOneOf(LESSON_RESULTS, result) || letters(cells[2] ?? '') < 20) {
      return [probe('lesson-row-unreadable', `The row for lesson ${id} in ${file} cannot be read: Result must be met, gap or not applicable, and Reason needs at least 20 letters. The row is: ${line}`)];
    }
    if (result === 'gap' && arg.result === 'clear') {
      return [probe('lesson-gap-cleared', `${file} says lesson ${id} is a gap, but the result is clear. Record the gap under "## Gaps the spec writer should close" with --result revise, or answer met or not applicable.`)];
    }
    return [];
  });
}

const SPEC_CHECK_FILE = 'the spec check file';
const SECTIONS_HOW = 'Write it as | Section | Checked | Raised |, then |---|---|---|, then one row per spec section this round read (step 11 of .claude/agents/factory-grill.md).';

/**
 * What keeps job.mjs grill from accepting grill-<n>.md for want of a readable "## Sections checked" table, for every
 * result: a list of `{ rule, message }` problems, [] when the table has rows and each has three cells that name
 * something (namesSomething). Messages name the file by `file` only. Pure; never throws, and a throw while reading
 * refuses the file as missing; takes its argument whole.
 * arg: { text, file }
 */
export function missingSectionsChecked(arg: unknown): Probe[] {
  const missing = (file: string): Probe[] => [probe('sections-checked-missing', `${file} has no "## Sections checked" table outside a code block or HTML comment. ${SECTIONS_HOW}`)];
  try {
    const plain = isPlain(arg);
    const text = plain ? arg.text : undefined;
    const name = plain ? arg.file : undefined;
    const file = typeof name === 'string' ? name : SPEC_CHECK_FILE;
    const { state, line, rows } = sectionTable(typeof text === 'string' ? text : '', 'Sections checked', 'section|checked|raised');
    if (state === 'no-section' || state === 'no-table') return missing(file);
    if (state !== 'ok') {
      return [probe('sections-checked-unreadable', `The "## Sections checked" table in ${file} cannot be read: ${TABLE_REASONS[state](line)}. ${SECTIONS_HOW}`)];
    }
    // sectionTable groups rows by their first cell; every row counts here, in table order.
    const all = [...rows.values()].flat().sort((a, b) => a.at - b.at);
    if (!all.length) return [probe('sections-checked-empty', `The "## Sections checked" table in ${file} has no rows. ${SECTIONS_HOW}`)];
    return all.filter(({ cells }) => cells.length !== 3 || !cells.every(namesSomething)).map(({ line: row }) => probe('sections-checked-row-unreadable',
      `A row of the "## Sections checked" table in ${file} cannot be read: it needs exactly three cells, and Section, Checked and Raised each need a letter or digit and must not be only TBD or a bare <placeholder> (write none in Raised when the section raised nothing). The row is: ${row}`));
  } catch {
    return missing(SPEC_CHECK_FILE);
  }
}

// An earlier item's id as compared (probeKey): `q<round>.<n>` or `g<round>.<n>`, no leading zeros.
const EARLIER_ID = /^([qg])([1-9]\d*)\.([1-9]\d*)$/;

/** How grill-<n>.md answers the earlier items: its problems, and the ids it leaves open and closes, in row order. */
export interface EarlierGapAnswers {
  problems: Probe[];
  open: string[];
  closed: string[];
}

/**
 * How grill-<n>.md answers the earlier spec check items its brief lists, in its "## Earlier gaps" table:
 * `{ problems, open, closed }`. Every listed id (listedEarlierItems) needs exactly one readable row; an id of a round
 * the brief says could not be read is read but not required; any other row is unknown. A `no` row is `open`, and is a
 * problem with `result` exactly 'clear'. `open` and `closed` hold canonical ids in row order, filled even when there
 * are problems. Pure; never throws; takes its argument whole.
 * arg: { text, file, result: 'clear' | 'revise' | 'ask', earlier: earlierGrillItems' result }
 */
export function earlierGapAnswers(arg: unknown): EarlierGapAnswers {
  const empty: EarlierGapAnswers = { problems: [], open: [], closed: [] };
  try {
    if (!isPlain(arg)) return empty;
    const { items, unreadable } = listedEarlierItems(arg.earlier);
    if (!items.length && !unreadable.length) return empty;
    const file = typeof arg.file === 'string' ? arg.file : 'the spec check file';
    const required = items.map((i) => i.id);
    const rows = sectionTableRows(typeof arg.text === 'string' ? arg.text : '', 'Earlier gaps', 'gap|closed|where');
    // Required ids first, in listed order; then each other key in the order of its first row. `id` null is unknown.
    const groups = new Map<string, { id: string | null; rows: TableRow[] }>(required.map((id) => [probeKey(id), { id, rows: [] }]));
    for (const [key, list] of rows) {
      const group = groups.get(key);
      if (group) {
        group.rows = list;
        continue;
      }
      const m = EARLIER_ID.exec(key);
      const round = Number(m?.[2]);
      const n = Number(m?.[3]);
      const accepted = Number.isSafeInteger(round) && Number.isSafeInteger(n) && unreadable.includes(round);
      groups.set(key, { id: m && accepted ? `${(m[1] ?? '').toUpperCase()}${round}.${n}` : null, rows: list });
    }
    const problems: Probe[] = [];
    const answered: Record<'yes' | 'no', { id: string; at: number }[]> = { yes: [], no: [] };
    for (const { id, rows: mine } of groups.values()) {
      if (id === null) {
        problems.push(probe('earlier-gap-row-unknown', `${file} has a row in its "## Earlier gaps" table for an id brief-grill.md does not list: ${mine[0]?.line}. The ids it lists are ${required.join(', ') || 'none'}.`));
        continue;
      }
      // Only a required id can have no rows: an accepted one exists because of its row.
      const [first] = mine;
      if (!first) {
        problems.push(probe('earlier-gap-row-missing', `${file} has no row for ${id} in its "## Earlier gaps" table (header | Gap | Closed | Where |, then |---|---|---|). Add "| ${id} | yes or no | the spec line or section that closes it |": brief-grill.md lists ${id} under "## Earlier spec check items".`));
        continue;
      }
      if (mine.length > 1) {
        problems.push(probe('earlier-gap-row-repeated', `${file} has ${mine.length} rows for ${id} in its "## Earlier gaps" table; give it exactly one.`));
        continue;
      }
      const { cells, line, at } = first;
      const closed = probeKey(cells[1] ?? '');
      if (cells.length !== 3 || (closed !== 'yes' && closed !== 'no') || (closed === 'yes' && !NEW_PROBE.test(probeKey(cells[2] ?? '')))) {
        problems.push(probe('earlier-gap-row-unreadable', `The row for ${id} in ${file} cannot be read: Closed must be yes or no, and a yes needs a Where that names the spec line or section that closes it. The row is: ${line}`));
        continue;
      }
      // A no row stays open with clear too (the spec's Boundary probes row); the problem keeps job.mjs from using it.
      if (closed === 'no' && arg.result === 'clear') {
        problems.push(probe('earlier-gap-open-cleared', `${file} says ${id} is not closed, but the result is clear. Use --result revise (or ask, when it needs a human), or answer yes with the spec line or section that closes it.`));
      }
      answered[closed].push({ id, at });
    }
    const inRowOrder = (list: { id: string; at: number }[]): string[] => list.sort((a, b) => a.at - b.at).map((a) => a.id);
    return { problems, open: inRowOrder(answered.no), closed: inRowOrder(answered.yes) };
  } catch {
    return empty;
  }
}
