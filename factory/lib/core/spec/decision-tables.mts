// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
import { specCriteria } from '../markdown.mts';
import { probeKey, sectionTable } from '../tables.mts';
import type { TableRow } from '../tables.mts';
import { leadWith, probe } from './probe.mts';
import type { CriteriaCheck, Probe } from './probe.mts';
import { NONE_WHERE, TABLE_REASONS, namesSomething, threeCells } from './table-rows.mts';

// ---------------------------------------------------------------- Decision tables (lesson L41)

const DECISION_FORMAT = 'See "Decision tables" in .claude/agents/factory-spec.md.';
const DECISION_HEADER = '| Table | Throws | Overlap |';
const DECISION_LESSON = 'Lesson L41: a spec that classifies inputs says what happens when the classifying call throws and which row wins when two apply.';
// A cell, as compared (probeKey), that opts out: the three words, then a reason holding a letter or digit.
const DOES_NOT_APPLY = /^does not apply(?![\p{L}\p{N}]).*[\p{L}\p{N}]/u;
const DECISION_WORDS = /[\p{L}\p{N}]+/gu;

/** Does a Throws or Overlap cell cite one of `owed` (criterion ids as compared) as a whole word, or opt out with a reason? */
function decisionAnswered(cell: string, owed: Set<string>): boolean {
  const key = probeKey(cell);
  return DOES_NOT_APPLY.test(key) || [...key.matchAll(DECISION_WORDS)].some((m) => owed.has(m[0]));
}

/** The problems of one Decision tables row: one unreadable problem, or one per unanswered cell. */
function decisionRowProblems({ cells, line }: TableRow, owed: Set<string>, rowCount: number): Probe[] {
  const three = threeCells(cells);
  const none = three !== null && NONE_WHERE.has(probeKey(three[0]));
  if (!three || !namesSomething(three[0]) || (none && rowCount > 1)) {
    return [probe('decision-tables-row-unreadable', `The Decision tables row ${line} cannot be read: it needs exactly three cells and a Table cell naming the decision table or classifier, and a none row must be the table's only row. Escape a pipe inside a cell as \\|. ${DECISION_FORMAT}`)];
  }
  const answers = (cell: string): boolean => (none ? namesSomething(cell) : decisionAnswered(cell, owed));
  const problems: Probe[] = [];
  if (!answers(three[1])) problems.push(probe('decision-tables-throws-unanswered', `The Decision tables row ${line} does not answer Throws: cite the acceptance criterion of this spec that pins what happens when the classifying call throws, or write does not apply and the reason; on a none row, give the reason nothing is classified. ${DECISION_FORMAT}`));
  if (!answers(three[2])) problems.push(probe('decision-tables-overlap-unanswered', `The Decision tables row ${line} does not answer Overlap: cite the acceptance criterion of this spec that pins which row or message wins when two apply to one input, or write does not apply and the reason. ${DECISION_FORMAT}`));
  return problems;
}

/** What stops this spec at spec-done for lesson L41: one readable "## Decision tables" section in every spec with acceptance criteria. Pure; never throws; takes its argument whole. */
export function missingDecisionTables(spec: unknown): CriteriaCheck {
  if (typeof spec !== 'string') return { criteria: [], problems: [] };
  const criteria = [...specCriteria(spec).keys()];
  if (!criteria.length) return { criteria, problems: [] };
  const { state, line, rows } = sectionTable(spec, 'Decision tables', 'table|throws|overlap');
  const table = [...rows.values()].flat().sort((a, b) => a.at - b.at);
  const owed = new Set(criteria.map(probeKey));
  let problems: Probe[];
  if (state === 'no-section') {
    problems = [probe('decision-tables-missing', `Add a "## Decision tables" section: a table with the header ${DECISION_HEADER}, then |---|---|---|, and one row per decision table or classifier in the spec, citing in Throws the acceptance criterion that pins what happens when the classifying call throws and in Overlap the one that pins which row wins when two apply, or writing does not apply and the reason. A spec that classifies nothing has the one row | none | <why nothing is classified> | does not apply |. ${DECISION_FORMAT}`)];
  } else if (state !== 'ok') {
    problems = [probe('decision-tables-table-unreadable', `The "## Decision tables" section needs a table with the header ${DECISION_HEADER}, then a three-cell separator such as |---|---|---|, but ${TABLE_REASONS[state](line)}. ${DECISION_FORMAT}`)];
  } else if (!table.length) {
    problems = [probe('decision-tables-empty', `The "## Decision tables" table has no rows. Add one row per decision table or classifier, or the one row | none | <why nothing is classified> | does not apply |. ${DECISION_FORMAT}`)];
  } else {
    problems = table.flatMap((row) => decisionRowProblems(row, owed, table.length));
  }
  leadWith(problems, DECISION_LESSON);
  return { criteria, problems };
}
