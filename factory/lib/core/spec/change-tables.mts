// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
import { DEFAULT_CONFIG } from '../config/index.mts';
import { INVISIBLE, fenced, sectionLines } from '../markdown.mts';
import { probeKey, sectionTable } from '../tables.mts';
import { anchorHits, docAnchorList, testAnchorList } from './anchors.mts';
import { spanBodies } from './code-spans.mts';
import { leadWith, probe } from './probe.mts';
import type { AnchorCheck, Probe } from './probe.mts';
import { NONE_WHERE, TABLE_REASONS, namesSomething, spanNamesSomething, threeCells } from './table-rows.mts';

// ---------------------------------------------------------------- Tests that change (lesson L91)

const TESTS_FORMAT = 'See "Tests that change" in .claude/agents/factory-spec.md.';
const TESTS_HEADER = '| Name | Where | Change |';

/** The names of `list` the lines of the first `## Plan` section name, in list order; a lower-case-only name counts outside a fence only in a code span. */
function planTestAnchors(text: string, list: readonly string[]): string[] {
  const found = new Set<string>();
  const lower = list.filter((a) => /^[a-z]+$/.test(a));
  const other = list.filter((a) => !/^[a-z]+$/.test(a));
  for (const l of sectionLines(fenced(text), 'Plan') || []) {
    const hits = anchorHits(l.line, l.inFence ? list : other);
    if (!l.inFence) for (const body of spanBodies(l.line)) hits.push(...anchorHits(body, lower));
    for (const [, a] of hits) found.add(a);
  }
  return [...new Set(list)].filter((a) => found.has(a));
}

/** The qualifying Name span bodies of a Tests that change row, or null when the row cannot be read. */
function testsChangeRowNames(cells: readonly string[]): string[] | null {
  const three = threeCells(cells);
  if (!three) return null;
  const [name, where, change] = three;
  const names = spanBodies(name).filter(namesSomething);
  const readable = NONE_WHERE.has(probeKey(where)) ? spanNamesSomething(change) : spanNamesSomething(where) && namesSomething(change);
  return names.length && readable ? names : null;
}

/** What stops this spec at spec-done for lesson L91: nothing when the first ## Plan section names no test anchor (cfg.probes.testAnchors). Pure; never throws; takes its arguments whole. */
export function missingTestImpact(spec: unknown, cfg: unknown = DEFAULT_CONFIG): AnchorCheck {
  const text = typeof spec === 'string' ? spec.replace(INVISIBLE, '') : '';
  const anchors = planTestAnchors(text, testAnchorList(cfg));
  if (!anchors.length) return { anchors, problems: [] };
  const problems: Probe[] = [];
  const covered = new Set<string>();
  const { state, line, rows } = sectionTable(text, 'Tests that change', 'name|where|change');
  if (state === 'no-section') {
    problems.push(probe('tests-change-missing', `Add a "## Tests that change" section: a table with the header ${TESTS_HEADER}, then |---|---|---|, and for each name the Plan changes, one row per test or bench line that asserts on it (a file in a code span, then its new expected value), or one row with Where none and the search you ran in a code span. ${TESTS_FORMAT}`));
  } else if (state !== 'ok') {
    problems.push(probe('tests-change-table-unreadable', `The "## Tests that change" section needs a table with the header ${TESTS_HEADER}, then a three-cell separator such as |---|---|---|, but ${TABLE_REASONS[state](line)}. ${TESTS_FORMAT}`));
  }
  for (const row of [...rows.values()].flat().sort((a, b) => a.at - b.at)) {
    const names = testsChangeRowNames(row.cells);
    if (names) for (const body of names) for (const [, a] of anchorHits(body, anchors)) covered.add(a);
    else problems.push(probe('tests-change-row-unreadable', `The Tests that change row ${row.line} cannot be read: it needs exactly three cells, a Name cell with a code span naming what changes, a Where cell holding a file in a code span or the word none, and a Change cell holding the new expected value, or on a none row the search you ran in a code span. Escape a pipe inside a cell as \\|. ${TESTS_FORMAT}`));
  }
  for (const a of anchors) {
    if (!covered.has(a)) problems.push(probe('tests-change-row-missing', `Plan changes ${a} but ## Tests that change lists no assertion on it; grep test/ and bench/cases/ for deepEqual and fixtures on ${a} and give each line its new value. ${TESTS_FORMAT}`));
  }
  leadWith(problems, `Lesson L91: the Plan changes ${anchors.join(', ')}, whose whole value or order tests pin.`);
  return { anchors, problems };
}

// ---------------------------------------------------------------- Docs that change (lesson L51)

const DOCS_FORMAT = 'See "Docs that change" in .claude/agents/factory-spec.md.';
const DOCS_HEADER = '| Name | Where | New text |';
// A Where cell that reads as the word search once compared (probeKey): **Search.**, `search`, s_e_a_r_c_h.
const SEARCH_WHERE = new Set(['search', 'search.']);

/** What a Docs that change row is: 'search', 'line', or null when it cannot be read. */
function docsChangeRow(cells: readonly string[]): 'search' | 'line' | null {
  const three = threeCells(cells);
  if (!three || !spanNamesSomething(three[0])) return null;
  const [, where, newText] = three;
  if (SEARCH_WHERE.has(probeKey(where))) return spanNamesSomething(newText) ? 'search' : null;
  return spanNamesSomething(where) && namesSomething(newText) ? 'line' : null;
}

/** What stops this spec at spec-done for lesson L51: nothing when the first ## Plan section names no doc anchor (cfg.probes.docAnchors, empty by default). Pure; takes its arguments whole; safe for any spec and any cfg that JSON.parse can give. */
export function missingDocImpact(spec: unknown, cfg: unknown = DEFAULT_CONFIG): AnchorCheck {
  const text = typeof spec === 'string' ? spec.replace(INVISIBLE, '') : '';
  const anchors = planTestAnchors(text, docAnchorList(cfg));
  if (!anchors.length) return { anchors, problems: [] };
  const problems: Probe[] = [];
  const { state, line, rows } = sectionTable(text, 'Docs that change', 'name|where|new text');
  if (state === 'no-section') {
    problems.push(probe('docs-change-missing', `Add a "## Docs that change" section: a table with the header ${DOCS_HEADER}, then |---|---|---|, one row with Where search and, in a code span in New text, the search you ran over the documentation for what the Plan changes, and one row per documentation line that changes (its file in a code span, then the line's new text). ${DOCS_FORMAT}`));
  } else if (state !== 'ok') {
    problems.push(probe('docs-change-table-unreadable', `The "## Docs that change" section needs a table with the header ${DOCS_HEADER}, then a three-cell separator such as |---|---|---|, but ${TABLE_REASONS[state](line)}. ${DOCS_FORMAT}`));
  } else {
    let searched = false;
    for (const row of [...rows.values()].flat().sort((a, b) => a.at - b.at)) {
      const kind = docsChangeRow(row.cells);
      if (kind === 'search') searched = true;
      else if (!kind) problems.push(probe('docs-change-row-unreadable', `The Docs that change row ${row.line} cannot be read: it needs exactly three cells, a Name cell with a code span naming the command, key or behaviour whose description changes, a Where cell holding the word search or a file in a code span, and a New text cell holding, on a search row, the search you ran in a code span, or else the line's new text or why it keeps its text. Escape a pipe inside a cell as \\|. ${DOCS_FORMAT}`));
    }
    if (!searched) problems.push(probe('docs-change-search-missing', `The "## Docs that change" table has no readable search row. Add one with Where search and, in a code span in New text, the search you ran over the documentation for what the Plan changes. ${DOCS_FORMAT}`));
  }
  leadWith(problems, `Lesson L51: the Plan names ${anchors.join(', ')}, whose behaviour the documentation describes line by line.`);
  return { anchors, problems };
}
