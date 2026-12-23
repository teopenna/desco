// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
import { DEFAULT_CONFIG } from '../config/index.mts';
import { fenced, isHeading, sectionLines } from '../markdown.mts';
import { TABLE_SEPARATOR, commentedLines, tableCells } from '../tables.mts';
import type { CommentableLine } from '../tables.mts';
import { anchorList, ruleAnchors } from './anchors.mts';
import { codeSpans } from './code-spans.mts';
import type { CodeSpan } from './code-spans.mts';
import { planCallers } from './plan-callers.mts';
import type { PlanCaller } from './plan-callers.mts';
import { leadWith, probe } from './probe.mts';
import type { AnchorCheck, Probe } from './probe.mts';

// ---------------------------------------------------------------- boundary probes (lesson L10)

const DECLARATION = /^\s*(?:[-*]|\d+\.)\s+(?:\*\*)?([SR]\d+)(?::\*\*|\*\*:|:)\s*$/;
// Look-alikes, Decision 1 of job 48: (a) an id-like start, (b) a placeholder in a code span, (c) an id-like token and a colon.
const looksLike = (line: string, spans: readonly CodeSpan[]): boolean => /^[^A-Za-z0-9]*(?:\d+[.)][^A-Za-z0-9]*)?[SsRr][ -]?\d/.test(line)
  || spans.some((s) => /<[a-z][a-z0-9_]*(?::n)?>/.test(s.body)) || /(?<![A-Za-z0-9_])[SsRr] ?-?\d+[*_~`)\]]*\s*:/.test(line);
export const EXPECTED = /^(?:pass|hold)(?: \(.*\))?$/i;
// A text placeholder named as a count (n, n2, count, num, total, or ending in _n, _count, _num, _total) must be typed <name:n>.
const COUNT_NAME = /^(?:n\d*|count|num|total)$|_(?:n|count|num|total)$/;
const FORMAT = 'See "Boundary probes" in .claude/agents/factory-spec.md.';

/** One row of the Boundary probes table: its Probe tags, Input and Expected, and whether Input and Expected can be read. */
export interface ProbeRow {
  tags: string[];
  input: string;
  expected: string;
  ok: boolean;
}

/** The Boundary probes table as probeTable reads it. */
export interface ProbeTable {
  rows: ProbeRow[];
  problems: Probe[];
}

/** The `| Probe | Input | Expected |` table in a section's lines: its three-cell rows, and what could not be read. A commented line reads as fenced. */
export function probeTable(all: readonly CommentableLine[]): ProbeTable {
  const rows: ProbeRow[] = [];
  const problems: Probe[] = [];
  const lines = all.map((l) => (l.commented ? { ...l, inFence: true } : l));
  const start = lines.findIndex((l) => !l.inFence && l.line.startsWith('|'));
  const header = lines[start];
  if (start < 0 || !header) return { rows, problems };
  if (tableCells(header.line).join('|').toLowerCase() !== 'probe|input|expected') {
    return { rows, problems: [probe('probe-table-header', `The table's header must be | Probe | Input | Expected |, not ${header.line.trim()}. ${FORMAT}`)] };
  }
  const sep = lines[start + 1];
  if (!sep || sep.inFence || !TABLE_SEPARATOR.test(sep.line)) return { rows, problems };
  for (const l of lines.slice(start + 2)) {
    if (l.inFence || !l.line.startsWith('|')) break;
    const cells = tableCells(l.line);
    const [tags, input, expected] = cells;
    if (cells.length !== 3 || tags === undefined || input === undefined || expected === undefined) { problems.push(probe('probe-row-unreadable', `This row does not have three cells: ${l.line.trim()}. Escape a pipe inside a cell as \\|.`)); continue; }
    if (!input) problems.push(probe('probe-row-input', `This row has no Input: ${l.line.trim()}`));
    if (!EXPECTED.test(expected)) problems.push(probe('probe-row-expected', `This row's Expected must be pass or hold, with an optional note in parentheses: ${l.line.trim()}`));
    rows.push({ tags: tags.replace(/`/g, '').split(',').map((t) => t.trim()), input, expected, ok: Boolean(input) && EXPECTED.test(expected) });
  }
  return { rows, problems };
}

/** A placeholder a shape declares: its name, whether it is a number (<name:n>), and the shape's id. */
export interface Placeholder {
  name: string;
  numeric: boolean;
  shape: string;
}

/** A declared shape (S<n>) or relation (R<n>): its id, its text, its placeholders (a shape's) and the names it uses (a relation's). */
export interface ProbeDeclaration {
  id: string;
  text: string;
  placeholders: Placeholder[];
  names: string[];
}

/** The first "## Boundary probes" section read as data. */
export interface BoundaryProbes {
  sections: number;
  shapes: ProbeDeclaration[];
  relations: ProbeDeclaration[];
  rows: ProbeRow[];
  problems: Probe[];
}

/** The first "## Boundary probes" section read as data, or null when there is none. Never throws. */
export function parseBoundaryProbes(text: unknown): BoundaryProbes | null {
  const all: CommentableLine[] = commentedLines(fenced(text));
  const lines = sectionLines(all, 'Boundary probes');
  if (!lines) return null;
  const sections = all.filter((l) => isHeading(l, 'Boundary probes')).length;
  const problems = sections > 1 ? [probe('probes-twice', `The spec has ${sections} "## Boundary probes" sections; only the first is read. Merge them.`)] : [];
  const ids = new Map<string, ProbeDeclaration>();
  const names = new Map<string, Placeholder>();
  const declare = (id: string, body: string): void => {
    if (ids.has(id)) { problems.push(probe('probe-duplicate-id', `${id} is declared twice. Give each shape and relation its own id.`)); return; }
    const placeholders: Placeholder[] = [];
    for (const [whole, inner = ''] of id[0] === 'S' ? body.matchAll(/<([^<>]*)>/g) : []) {
      const m = inner.match(/^([a-z][a-z0-9_]*)(:n)?$/);
      if (!m) { problems.push(probe('placeholder-unreadable', `${id} has ${whole}; a placeholder is <name> (text) or <name:n> (a number), name in lower case.`)); continue; }
      // Group 1 always takes part in a match.
      const name = m[1] ?? '';
      // Still declared below, so the problem is this one alone.
      if (!m[2] && COUNT_NAME.test(name)) problems.push(probe('placeholder-count-as-text', `${id} has ${whole}, a count typed as text; declare it as <${name}:n>.`));
      if (names.has(name)) problems.push(probe('placeholder-repeated', `The placeholder name "${name}" is used twice. Give each value its own name.`));
      else {
        const p = { name, numeric: Boolean(m[2]), shape: id };
        names.set(p.name, p);
        placeholders.push(p);
      }
    }
    ids.set(id, { id, text: body, placeholders, names: [] });
  };
  for (const l of lines) {
    if (l.line.startsWith('|')) continue;
    const spans = codeSpans(l.line);
    const only = spans.length === 1 ? spans[0] : undefined;
    const m = !l.inFence && only && l.line.slice(0, only.start).match(DECLARATION);
    // DECLARATION always captures the id.
    if (m && only && !l.line.slice(only.end).trim()) declare(m[1] ?? '', only.body.replace(/^ /, '').replace(/ $/, ''));
    else if (looksLike(l.line, spans)) {
      problems.push(probe('probe-declaration-unreadable', `This line looks like a shape or relation but is not one, so it declares nothing: "${l.line.trim()}". Write "- S1: \`<shape>\`" (the id, a colon, one code span, nothing else) outside any fence.`));
    }
  }
  const decls = [...ids.values()];
  const relations = decls.filter((d) => d.id[0] === 'R');
  for (const r of relations) {
    r.names = [...new Set(r.text.match(/[A-Za-z_]\w*/g) || [])];
    if (!/^[\w\s+\-*/=<>!()]*$/.test(r.text) || !r.names.length || r.names.some((n) => !names.has(n))) {
      problems.push(probe('relation-unreadable', `${r.id} \`${r.text}\` must use only declared placeholders, integers and + - * / = < > ! ( ).`));
    } else if (r.names.some((n) => !names.get(n)?.numeric)) problems.push(probe('relation-not-numeric', `${r.id} uses a text placeholder; declare its values as <name:n>.`));
  }
  const table = probeTable(lines);
  return { sections, shapes: decls.filter((d) => d.id[0] === 'S'), relations, rows: table.rows, problems: [...problems, ...table.problems] };
}

/** A Probe tag read against the declarations: an id and a word (`S1 missing`), or a placeholder and a value (`n=0`). */
interface ProbeTag {
  key: string;
  id?: string;
  word?: string;
  name?: string;
  numeric?: boolean;
  group: string | null;
}

/** One Probe tag read against the declarations, or null when it is unknown. `group` marks tags one row cannot hold together. */
function readTag(tag: string, holders: Map<string, Placeholder>, kinds: Map<string, readonly string[]>): ProbeTag | null {
  const id = tag.match(/^([SR]\d+) (\w+)$/);
  // Both groups always take part in a match.
  if (id) {
    const [, which = '', word = ''] = id;
    return kinds.get(which)?.includes(word) ? { key: tag, id: which, word, group: which } : null;
  }
  const m = tag.match(/^([a-z][a-z0-9_]*)(?:=(.*\S.*)| (.+))$/);
  const name = m?.[1];
  if (!m || name === undefined || !holders.has(name)) return null;
  // One of the two value groups always takes part in a match.
  const value = (m[2] ?? m[3] ?? '').trim();
  // A text placeholder given a number-like value counts as numeric for coverage (a digit anywhere, or a first word starting with max).
  const numeric = /[0-9]/.test(value) || /^max/i.test(value);
  return { key: m[2] === undefined ? name : tag, name, numeric, group: m[2] === '0' || m[2] === 'max' ? `${name}=` : null };
}

function probeCoverage({ shapes, relations, rows }: BoundaryProbes): Probe[] {
  const problems: Probe[] = [];
  const holders = new Map(shapes.flatMap((s) => s.placeholders.map((p): [string, Placeholder] => [p.name, p])));
  const kinds = new Map<string, readonly string[]>([...shapes.map((s): [string, string[]] => [s.id, ['missing', 'twice', 'stray']]), ...relations.map((r): [string, string[]] => [r.id, ['edge', 'past']])]);
  const covered = new Set<string>();
  const numberLike = new Set<string>();
  for (const row of rows) {
    const tags = row.tags.map((t) => readTag(t, holders, kinds));
    tags.forEach((t, i) => t || problems.push(probe('probe-tag-unknown', `The tag "${row.tags[i]}" names no declared shape, relation or placeholder in a form the table allows. ${FORMAT}`)));
    if (!row.ok) continue;
    const known = tags.filter((t): t is ProbeTag => t !== null);
    const missing = new Set(known.filter((t) => t.word === 'missing').map((t) => t.id));
    for (const t of known) {
      // One input cannot be both ends, both sides of a relation, or two structural cases; a missing line has no values.
      if ((t.group && known.filter((o) => o.group === t.group).length > 1) || (t.name && missing.has(holders.get(t.name)?.shape))) continue;
      covered.add(t.key).add(t.name ?? t.key);
      // Only a placeholder tag is numeric.
      if (t.numeric && t.name !== undefined) numberLike.add(t.name);
    }
  }
  if (!shapes.length) problems.push(probe('probe-no-shape', `The section declares no shape. Declare each allowed input line as "- S1: \`<shape>\`". ${FORMAT}`));
  if (!rows.length) problems.push(probe('probe-table-empty', `The section has no | Probe | Input | Expected | table with rows. ${FORMAT}`));
  const need = [...kinds].flatMap(([id, words]) => words.map((w) => `${id} ${w}`));
  for (const p of holders.values()) need.push(p.name, ...(p.numeric || numberLike.has(p.name) ? [`${p.name}=0`, `${p.name}=max`] : []));
  for (const key of need) if (!covered.has(key)) problems.push(probe('probe-uncovered', `No row of the Boundary probes table covers \`${key}\`. Add a row tagged with it.`));
  return problems;
}

/** What missingBoundaryProbes gives: the anchors that fired, the problems, and the Plan callers among them. */
export interface BoundaryProbeCheck extends AnchorCheck {
  via: PlanCaller[];
}

/**
 * What stops this spec at spec-done: nothing when no anchor fires and it has no Boundary probes section.
 * An anchor fires when the spec names it outside Self-check, or when planCallers finds it using a function the Plan names in a file the Plan names; via lists those.
 */
export function missingBoundaryProbes(spec: unknown, cfg: unknown = DEFAULT_CONFIG, sources: unknown = []): BoundaryProbeCheck {
  const named = ruleAnchors({ spec }, cfg).spec;
  const already = new Set(named);
  const text = anchorList(cfg).filter((a) => !a.startsWith('path:'));
  const via = planCallers({ spec, sources }, text).filter((v) => !already.has(v.anchor));
  const anchors = [...named, ...via.map((v) => v.anchor)];
  const parsed = parseBoundaryProbes(spec);
  const problems: Probe[] = parsed ? [...parsed.problems, ...probeCoverage(parsed)]
    : anchors.length ? [probe('probes-missing', `Add a "## Boundary probes" section that declares the rule's allowed inputs and probes each of them. ${FORMAT}`)] : [];
  if (problems.length && anchors.length) {
    const reasons = via.map((v) => `${v.calls.join(', ')}, which ${v.anchor} uses in ${v.path}`).join('; ');
    const why = !via.length ? `the spec names ${named.join(', ')}, which decide`
      : named.length ? `the spec names ${named.join(', ')}, and its Plan names ${reasons}; these decide`
        : `the spec's Plan names ${reasons}; these decide`;
    leadWith(problems, `Lesson L10: ${why} whether a job skips a human, a review or a stage.`);
  }
  return { anchors, problems, via };
}
