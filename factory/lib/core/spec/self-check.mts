// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
import { specCriteria } from '../markdown.mts';
import { probeKey, sectionTable } from '../tables.mts';
import type { TableRow } from '../tables.mts';
import { spanBodies } from './code-spans.mts';
import { probe } from './probe.mts';
import type { CriteriaCheck, Probe } from './probe.mts';
import { TABLE_REASONS, namesSomething, threeCells } from './table-rows.mts';

// ---------------------------------------------------------------- Self-check (lesson L39)

const SELF_CHECK_FORMAT = 'See "Self-check" in .claude/agents/factory-spec.md.';
const SELF_CHECK_HEADER = '| Criterion | Traced through | Excludes |';

/** Why one criterion's rows in the Self-check table cannot stand, or null when its single row is readable. */
function selfCheckRowProblem(id: string, mine: readonly TableRow[]): Probe | null {
  const row = mine[0];
  if (!row) return probe('self-check-row-missing', `${id} has no Self-check row; trace its fixture and expected values through the rules it cites before handing off (lesson L39).`);
  if (mine.length > 1) return probe('self-check-row-repeated', `${id} has ${mine.length} rows in the "## Self-check" table; give it exactly one.`);
  const { cells, line } = row;
  const three = threeCells(cells);
  if (three && spanBodies(three[1]).some(namesSomething) && namesSomething(three[2])) return null;
  return probe('self-check-row-unreadable', `The Self-check row for ${id} cannot be read: it needs exactly three cells, a Traced through cell with a code span naming the function, file, command, config key or spec rule its fixture and expected values were traced through, and an Excludes cell saying what a loop, filter or guard on that path skips, or none. Escape a pipe inside a cell as \\|. The row is: ${line}`);
}

/** What stops this spec at spec-done for lesson L39: one readable "## Self-check" row per acceptance criterion. Pure; never throws; takes its argument whole. */
export function missingSelfCheck(spec: unknown): CriteriaCheck {
  if (typeof spec !== 'string') return { criteria: [], problems: [] };
  const criteria = [...specCriteria(spec).keys()];
  if (!criteria.length) return { criteria, problems: [] };
  const { state, line, rows } = sectionTable(spec, 'Self-check', 'criterion|traced through|excludes');
  if (state === 'no-section') {
    return { criteria, problems: [probe('self-check-missing', `Add a "## Self-check" section: a table with the header ${SELF_CHECK_HEADER}, then |---|---|---|, and one row for each acceptance criterion (${criteria.join(', ')}) that names, in a code span, what its fixture and expected values were traced through (lesson L39). ${SELF_CHECK_FORMAT}`)] };
  }
  if (state !== 'ok') {
    return { criteria, problems: [probe('self-check-table-unreadable', `The "## Self-check" section needs a table with the header ${SELF_CHECK_HEADER}, then a three-cell separator such as |---|---|---|, but ${TABLE_REASONS[state](line)}. ${SELF_CHECK_FORMAT}`)] };
  }
  const owed = new Set(criteria.map(probeKey));
  const problems = criteria.map((id) => selfCheckRowProblem(id, rows.get(probeKey(id)) || [])).filter((p): p is Probe => p !== null);
  const unknown = [...rows].filter(([key]) => !owed.has(key)).flatMap(([, list]) => list).sort((a, b) => a.at - b.at);
  for (const row of unknown) {
    problems.push(probe('self-check-row-unknown', `The Self-check row ${row.line} names no acceptance criterion of this spec. Give each criterion its own row, with its id alone in the Criterion cell.`));
  }
  return { criteria, problems };
}
