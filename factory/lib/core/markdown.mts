// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
// Reading markdown the factory's agents and people write: specs, build notes, reviews. Lines, fences, sections, list
// items and the names in them. Pure text in, plain values out.
import { LINE_BREAKERS } from './base.mts';

/** One line of a text, and whether it is inside a fenced code block; `opens` marks the line that opens a fence. */
export interface FencedLine {
  line: string;
  inFence: boolean;
  opens: boolean;
}

/** A text's lines as `fenced` gives them: `unclosed` says a fence is still open after the last line. */
export type FencedLines = FencedLine[] & { unclosed: boolean };

/** An inline code span in a line: where its opening run starts, where its closing run ends, and the text between. */
export interface SpanRange {
  at: number;
  end: number;
  body: string;
}

/** One `##` or `###` section of a spec: its key, its heading line as read (null for the preamble), and its other lines. */
export interface SpecSection {
  key: string;
  heading: string | null;
  body: string[];
}

/** A spec read as specSections reads it. */
export interface SpecSections {
  sections: SpecSection[];
  lines: string[];
  problems: string[];
}

/** One criterion item of a build note: its id, upper case, and its text after the id. */
export interface NoteItem {
  id: string;
  text: string;
}

/** What one criterion's items prove, as itemEvidence reads them. */
export interface ItemEvidence {
  cites: string[];
  how: string | null;
  shortHow: boolean;
  notMet: boolean;
}

/** Text as the factory reads it: any value as a string, without a byte order mark, with Windows line ends made `\n`. */
export const normalise = (text: unknown): string => String(text ?? '').replace(/^﻿/, '').replace(/\r\n/g, '\n');

/**
 * Each line, with whether it is inside a fenced code block (opening and closing lines included).
 * A fence closes by CommonMark's rule: the same character, at least as long as the opener, nothing after it.
 * `anyIndent` lets a fence open at any indentation, as it may inside a build-note item.
 * The array's `unclosed` property says whether a fence is still open after the last line.
 */
export function fenced(text: unknown, anyIndent = false): FencedLines {
  const opener = anyIndent ? /^[ \t]*(`{3,}|~{3,})/ : /^ {0,3}(`{3,}|~{3,})/;
  let open: string | null = null;
  const lines = normalise(text).split('\n').map((line): FencedLine => {
    if (open) {
      const mark = line.match(/^[ \t]*(`{3,}|~{3,}) *$/)?.[1];
      if (mark !== undefined && mark[0] === open[0] && mark.length >= open.length) open = null;
      return { line, inFence: true, opens: false };
    }
    const m = line.match(opener);
    if (m?.[1] !== undefined) open = m[1];
    return { line, inFence: Boolean(m), opens: Boolean(m) };
  });
  return Object.assign(lines, { unclosed: Boolean(open) });
}

/** Is this line the `## <name>` heading, outside a fence? `name` is read as a pattern, in any letter case. */
export const isHeading = (l: FencedLine, name: string): boolean => !l.inFence && new RegExp(`^## ${name}\\s*$`, 'i').test(l.line);

/** The lines of the first `## <name>` heading outside a fence, up to the next `#` or `##` heading outside one. Null when absent. */
export function sectionLines<L extends FencedLine>(lines: readonly L[], name: string): L[] | null {
  const start = lines.findIndex((l) => isHeading(l, name));
  if (start < 0) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => !l.inFence && /^#{1,2} /.test(l.line));
  return end < 0 ? rest : rest.slice(0, end);
}

// A column-0 list item that starts with a criterion id, after an optional checkbox and bold marker.
export const CRITERION_ITEM = /^(?:[-*]|\d+\.) +(?:\[[ xX]\] *)?(?:\*\*)?(AC\d+[a-z]?)(?![A-Za-z0-9])/i;

/** A column-0 list item: a bullet or a number. */
export const LIST_ITEM = /^(?:[-*]|\d+\.) /;

/** A line indented as a list item's continuation is: two spaces or more, or a tab. */
export const INDENTED = /^(?: {2,}|\t)/;

/** How many letters A to Z a text holds, in either case. */
export const letters = (text: string): number => (text.match(/[A-Za-z]/g) || []).length;

/** Text as inline code: line breakers made spaces, inside a backtick run longer than any in it, padded when it starts or ends with one. */
export function inlineCode(text: string): string {
  const s = text.replace(LINE_BREAKERS, ' ');
  const fence = '`'.repeat((s.match(/`+/g) || []).reduce((n, run) => Math.max(n, run.length), 0) + 1);
  const pad = s.startsWith('`') || s.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${s}${pad}${fence}`;
}

/** Characters a reader cannot see: format characters and the ones Unicode says to ignore. */
export const INVISIBLE = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;

/** A run of identifier characters. */
export const TOKEN_RUN = /[A-Za-z0-9_$]+/g;

/** `[position, token]` for each identifier token of `text`. */
export const tokens = (text: string): [number, string][] => [...text.matchAll(TOKEN_RUN)].filter((m) => !/^\d/.test(m[0])).map((m): [number, string] => [m.index, m[0]]);

/** `s` with every line breaker made a space, so it prints on one line. */
export const oneLine = (s: string): string => s.replace(LINE_BREAKERS, ' ');

/** Text as one line: line breakers made spaces; `?` when it is not a string. */
export const cleanText = (v: unknown): string => (typeof v === 'string' ? v.replace(LINE_BREAKERS, ' ') : '?');

/** `s` without spaces and tabs at either end (only those), by index so a long run costs one pass. */
export function trimSpaceTab(s: string): string {
  let from = 0;
  let to = s.length;
  while (from < to && (s[from] === ' ' || s[from] === '\t')) from++;
  while (to > from && (s[to - 1] === ' ' || s[to - 1] === '\t')) to--;
  return s.slice(from, to);
}

/** An ATX heading line of any level, as CommonMark reads one. */
export const RUN_HEADING = /^ {0,3}#{1,6}(?:[ \t]|$)/;

/** spanBodies' pairing, with where each span starts (`at`, its opening run) and ends (`end`, after its closing run). */
export function spanRanges(line: string): SpanRange[] {
  const runs = [...line.matchAll(/`+/g)].map((m) => ({ at: m.index, end: m.index + m[0].length }));
  const byLength = new Map<number, { list: number[]; next: number }>();
  runs.forEach((r, i) => {
    const length = r.end - r.at;
    const same = byLength.get(length) ?? { list: [], next: 0 };
    if (!byLength.has(length)) byLength.set(length, same);
    same.list.push(i);
  });
  const spans: SpanRange[] = [];
  for (let i = 0; i < runs.length;) {
    const run = runs[i];
    const same = run && byLength.get(run.end - run.at);
    if (!run || !same) break;
    while (same.next < same.list.length && (same.list[same.next] ?? i) <= i) same.next++;
    const closer = same.list[same.next];
    const close = closer === undefined ? undefined : runs[closer];
    if (closer === undefined || !close) { i++; continue; }
    spans.push({ at: run.at, end: close.end, body: line.slice(run.end, close.at) });
    i = closer + 1;
  }
  return spans;
}

/** The key of a spec's lines before its first heading. */
const PREAMBLE = '(before the first heading)';

/** A `##` or `###` heading line: the marks, then the text. */
export const SPEC_HEADING = /^ {0,3}(#{2,3})(?:[ \t]+([\s\S]*))?$/;

/** A heading's text: a closing `#` run dropped by CommonMark's rule (found by a loop, not a regex), whitespace collapsed. */
export function headingText(raw: string): string {
  let end = raw.length;
  while (end > 0 && raw[end - 1] === '#') end--;
  const text = end === 0 || raw[end - 1] === ' ' || raw[end - 1] === '\t' ? raw.slice(0, end) : raw;
  return text.split(/\s+/).filter(Boolean).join(' ');
}

/**
 * A spec's `##` and `###` sections in order, `{ key, heading, body }`: heading is the line as read (null for the
 * preamble), body the section's other lines. `lines` is every line, and `problems` the rule names specSectionDiff
 * gives. Lines lose trailing whitespace, and blank ones are dropped.
 */
export function specSections(text: unknown): SpecSections {
  const parsed = fenced(text);
  const sections: SpecSection[] = [];
  const lines: string[] = [];
  let parent = PREAMBLE;
  let section: SpecSection | null = null;
  for (const { line: raw, inFence } of parsed) {
    const line = raw.trimEnd();
    if (!line.trim()) continue;
    lines.push(line);
    const m = inFence ? null : SPEC_HEADING.exec(line);
    if (m) {
      const name = headingText(m[2] ?? '');
      if (m[1] === '##') parent = name;
      sections.push(section = { key: m[1] === '##' ? `## ${name}` : `## ${parent} > ### ${name}`, heading: line, body: [] });
      continue;
    }
    if (!section) sections.push(section = { key: PREAMBLE, heading: null, body: [] });
    section.body.push(line);
  }
  const keys = new Set(sections.map((s) => s.key));
  const problems = [
    ...(parsed.unclosed ? ['unclosed-fence'] : []),
    ...(keys.size < sections.length ? ['duplicate-heading'] : []),
    ...(lines.length ? [] : ['empty-spec']),
  ];
  return { sections, lines, problems };
}

/** An item's text after its criterion id: leading spaces, colons, full stops, asterisks and dashes dropped. */
const afterId = (text: string): string => text.replace(/^[\s:.*-]+/, '');

/** The spec's criteria, in order: id to the first line of its text. */
export function specCriteria(spec: unknown): Map<string, string> {
  const criteria = new Map<string, string>();
  for (const { line, inFence } of sectionLines(fenced(spec), 'Acceptance criteria') || []) {
    const m = !inFence && line.match(CRITERION_ITEM);
    const id = m ? m[1]?.toUpperCase() : undefined;
    if (m && id !== undefined && !criteria.has(id)) criteria.set(id, afterId(line.slice(m[0].length)));
  }
  return criteria;
}

/** The note's criterion items: `{ id, text }`, text after the id. Code inside an item's fence keeps its words but loses its backticks. */
export function noteItems(lines: readonly FencedLine[]): NoteItem[] {
  const items: NoteItem[] = [];
  let item: NoteItem | null = null;
  let inItemFence = false;
  for (const { line, inFence, opens } of lines) {
    if (item && inItemFence && inFence && !opens) { item.text += `\n${line.replace(/`/g, ' ')}`; continue; }
    inItemFence = false;
    if (item && opens && INDENTED.test(line)) { inItemFence = true; item.text += `\n${line.replace(/`/g, ' ')}`; continue; }
    const m = !inFence && line.match(CRITERION_ITEM);
    const id = m ? m[1]?.toUpperCase() : undefined;
    if (m && id !== undefined) items.push(item = { id, text: line.slice(m[0].length) });
    else if (item && !inFence && !LIST_ITEM.test(line) && INDENTED.test(line) && line.trim()) item.text += `\n${line}`;
    else item = null;
  }
  return items;
}

/**
 * A backticked span read as a committed file's path, or null when it is not a citation.
 * A span that names no file (empty, or only `/`, once normalized, such as `./` or `/:12`) is not a citation.
 */
export function citedPath(span: string): string | null {
  if (/\s/.test(span) || !span.includes('/') || /^[a-z][a-z0-9+.-]*:\/\//.test(span) || /[*?{[]/.test(span)) return null;
  const path = span.replace(/^\.\//, '').replace(/\\/g, '/').replace(/(?::\d+(?::\d+)?|#L\d+(?:-L\d+)?)$/, '');
  return path === '' || path === '/' ? null : path;
}

/** What one criterion's items prove: cited paths, the by-hand how, and whether it is marked not met. */
export function itemEvidence(items: readonly { text: string }[]): ItemEvidence {
  const cites: string[] = [];
  let how: string | null = null;
  let shortHow = false;
  for (const { text } of items) {
    const spans = [...text.matchAll(/`([^`]+)`/g)].map((m) => ({ at: m.index, path: citedPath(m[1] ?? '') })).filter((s): s is { at: number; path: string } => s.path !== null);
    for (const s of spans) if (!cites.includes(s.path)) cites.push(s.path);
    const phrase = /verified by hand:?/i.exec(text);
    if (!phrase) continue;
    const from = phrase.index + phrase[0].length;
    const next = spans.find((s) => s.at >= from);
    const candidate = text.slice(from, next ? next.at : undefined).replace(/\s+/g, ' ').trim();
    if (letters(candidate) >= 20) how = how ?? candidate;
    else shortHow = true;
  }
  return { cites, how, shortHow, notMet: items.some((i) => /^not met/i.test(afterId(i.text))) };
}

// Line terminators, as blankCode looks for one inside a code span.
const LINE_TERMINATOR = /[\n\r\u2028\u2029]/g;
/**
 * Inline code spans become spaces of the same length, so a quoted label or marker is none and positions stay put.
 * A span pairs a backtick run with the next run of its length, unless a line terminator comes before the body's last
 * character; a run that opens no span is kept and the next run is tried. Linear in the line's length: each run's
 * partner comes from one backward pass, and the line is searched for terminators at most once.
 */
export function blankCode(line: string): string {
  const runs = [...line.matchAll(/`+/g)].map((m) => ({ at: m.index, end: m.index + m[0].length }));
  const partner: (number | undefined)[] = [];
  const latest = new Map<number, number>();
  for (let i = runs.length - 1; i >= 0; i--) {
    const run = runs[i];
    if (!run) continue;
    const length = run.end - run.at;
    partner[i] = latest.get(length);
    latest.set(length, i);
  }
  let out = '';
  let kept = 0;
  let terminator = -1;
  for (let i = 0; i < runs.length;) {
    const [open, c] = [runs[i], partner[i]];
    if (!open) break;
    if (c !== undefined && terminator < open.end) {
      LINE_TERMINATOR.lastIndex = open.end;
      terminator = LINE_TERMINATOR.test(line) ? LINE_TERMINATOR.lastIndex - 1 : Infinity;
    }
    const close = c === undefined ? undefined : runs[c];
    if (c === undefined || !close || close.at > terminator + 1) { i++; continue; }
    out += line.slice(kept, open.at) + ' '.repeat(close.end - open.at);
    kept = close.end;
    i = c + 1;
  }
  return out + line.slice(kept);
}

/** A setext heading's underline: a run of `=` or of `-`, indented at most three spaces. */
export const SETEXT = /^ {0,3}(?:=+|-+)[ \t]*$/;
