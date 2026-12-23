// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
// grill-<n>.md, the spec check's file, as the factory reads it: its items and their ids, its outline, and its format problems.
import { countable, isPlain } from './values.mts';
import { INDENTED, INVISIBLE, LIST_ITEM, SETEXT, blankCode, fenced, sectionLines } from './markdown.mts';
import type { FencedLine, FencedLines } from './markdown.mts';

/** The two sections of a grill file that hold items. */
export type GrillSection = 'question' | 'gap';

/** One item of a grill file, as parseGrill reads it. */
export interface GrillItem {
  section: GrillSection;
  n: number;
  recommendation: string | null;
  needsHuman: boolean | null;
  reason: string;
  repeats: boolean | null;
  builderCanClose: boolean | null;
  paths: string[];
  text: string;
  absolute: boolean;
  quote: string;
  subject: string;
}

/** A grill file as parseGrill reads it. */
export interface ParsedGrill {
  items: GrillItem[];
  stray: number;
  unclaimed: number;
  sections: Record<GrillSection, number>;
  unread: string[];
  unclosedFence: boolean;
}

/** A field label on a line: where it starts, where its value starts, and its name in lower case. */
interface GrillLabel {
  at: number;
  from: number;
  name: string;
}

/** The section grillOutline is in, and how its table run stands. */
interface OutlineSection {
  label: string;
  known: boolean;
  table?: string | null;
  run?: 'before' | 'open' | 'ended';
  claims?: boolean;
}

const GRILL_SECTIONS: readonly (readonly [GrillSection, string])[] = [['question', 'Questions for a human'], ['gap', 'Gaps the spec writer should close']];
const GRILL_LABEL = '(Gap|Answer|Recommended|Evidence|Needs a human|Builder can close|Repeats|Why it matters|Options)';
const PAREN = '(?: \\([^)]*\\))?';
// `**Label:**`, `**Label (x):**`, `**Label**:` or `**Label** (x):` anywhere; `Label:` only at the start of a line or list item.
const BOLD_LABEL = new RegExp(`\\*\\*${GRILL_LABEL}(?:${PAREN}:\\*\\*|\\*\\*${PAREN}:)`, 'gi');
const PLAIN_LABEL = new RegExp(`^[ \\t]*(?:(?:[-*]|\\d+\\.) )?${GRILL_LABEL}${PAREN}:`, 'i');

/** The field labels on one line: where each starts (`at`), where its value starts (`from`), and its name in lower case. */
function grillLabels(line: string): GrillLabel[] {
  const blank = blankCode(line);
  const plain = blank.match(PLAIN_LABEL);
  const found: GrillLabel[] = plain ? [{ at: 0, from: plain[0].length, name: plain[1] ?? '' }] : [];
  for (const m of blank.matchAll(BOLD_LABEL)) found.push({ at: m.index, from: m.index + m[0].length, name: m[1] ?? '' });
  return found.map((f) => ({ ...f, name: f.name.toLowerCase() }));
}

/** A section's items, each its lines: a column-0 list item, then blank or indented lines, and any fence it opens. */
function grillItems(section: readonly FencedLine[]): FencedLine[][] {
  const items: FencedLine[][] = [];
  let item: FencedLine[] | null = null;
  for (const l of section) {
    if (!l.inFence && LIST_ITEM.test(l.line)) items.push(item = [l]);
    else if (item && (l.inFence ? !l.opens || INDENTED.test(l.line) : !l.line.trim() || INDENTED.test(l.line))) item.push(l);
    else item = null;
  }
  return items;
}

/**
 * Path-like tokens (they contain a slash, and are not part of a URL; globs are kept), the text normalised
 * for the containment rule, and whether it names an absolute path.
 */
function grillPaths(text: string): { paths: string[]; text: string; absolute: boolean } {
  const paths: string[] = [];
  for (const m of text.matchAll(/[A-Za-z0-9_.\-*?\/\\~@+]+/g)) {
    if (!/[/\\]/.test(m[0]) || (m[0].startsWith('//') && text[m.index - 1] === ':')) continue;
    const p = m[0].replace(/\\/g, '/').replace(/\.+$/, '').replace(/^(?:\.?\/)+/, '');
    if (p && !paths.includes(p)) paths.push(p);
  }
  // The text as autoAnswerHeld searches it, case kept (it lower-cases a copy for protected directories). With HTML tags in it, both readings, so removing a tag never hides a path.
  const plain = text.normalize('NFKC').replace(INVISIBLE, '').replace(/\\/g, '/');
  const untagged = plain.replace(/<[^<>]*>/g, '');
  return { paths, text: (untagged === plain ? plain : `${plain}\n${untagged}`).replace(MARKS, ''), absolute: ABSOLUTE_PATH.test(text) };
}
// Markdown code and emphasis marks, removed from the text and from each protected name and directory.
export const MARKS = /[`*_~]/g;
// A drive letter (`C:\`, `C:/`) or a UNC start (`\\server`).
const ABSOLUTE_PATH = /(?<![A-Za-z0-9])[A-Za-z]:[\\/]|(?<!\\)\\\\[A-Za-z0-9]/;

/**
 * What an item's or a finding's `Repeats:` marker says, from all its values (each with its leading `*` run removed
 * and trimmed): true when any says yes, false when there is one and every one says no, otherwise null (unreadable).
 */
export function repeatsValue(values: readonly string[]): boolean | null {
  if (values.some((v) => /^yes\b/i.test(v))) return true;
  return values.length && values.every((v) => /^no\.?$/i.test(v)) ? false : null;
}
export const markerValue = (v: string): string => v.replace(/^\*+/, '').trim();

function grillItem(section: GrillSection, n: number, lines: readonly FencedLine[]): GrillItem {
  const text = lines.map((l) => l.line).join('\n');
  const marks: (GrillLabel & { eol: number })[] = [];
  let offset = 0;
  for (const l of lines) {
    const eol = offset + l.line.length;
    if (!l.inFence) for (const f of grillLabels(l.line)) marks.push({ ...f, at: offset + f.at, from: offset + f.from, eol });
    offset += l.line.length + 1;
  }
  // A value runs to the next label; a Repeats value also stops at the end of its own line, so it never spans lines.
  const end = (m: GrillLabel & { eol: number }, next: GrillLabel | undefined): number => Math.min(next?.at ?? text.length, m.name === 'repeats' ? m.eol : text.length);
  const fields = marks.map((m, i) => ({ name: m.name, value: text.slice(m.from, end(m, marks[i + 1])).trim() }));
  const values = (...names: string[]): string[] => fields.filter((f) => names.includes(f.name)).map((f) => f.value);
  const recommendation = values('answer', 'recommended').filter(Boolean).join('\n') || null;
  const markers = values('needs a human').map((v) => v.replace(/^\*+/, ''));
  const yes = markers.find((v) => /^yes\b/i.test(v));
  const needsHuman = yes !== undefined ? true : markers.length && markers.every((v) => /^no\.?$/i.test(v)) ? false : null;
  const reason = yes === undefined ? '' : yes.slice(3).replace(/^[\s,:;.\-–—]+/, '');
  const repeats = repeatsValue(values('repeats').map(markerValue));
  // A gap's "Builder can close:" marker (#399): yes when closing it changes no interface, data shape or decision, so the
  // builder can close it while building instead of the job taking another spec round. Read like Repeats: true, false or null.
  const builderCanClose = repeatsValue(values('builder can close').map(markerValue));
  const { paths, text: named, absolute } = grillPaths([recommendation || '', ...values('options')].join('\n'));
  // What the item raises, as restatedSettledItems compares it: a question's first line up to its first label, a gap's
  // first Gap value. Code spans keep their words; marks' offsets are valid on the unblanked line, as blankCode keeps positions.
  // grillItems never gives an item without lines.
  const first = lines[0]?.line ?? '';
  const asked = section === 'question' ? first.slice(0, marks.find((m) => m.at < first.length)?.at ?? first.length).replace(LIST_ITEM, '') : values('gap')[0] ?? '';
  const subject = asked.replace(/\*/g, '').replace(/\s+/g, ' ').trim();
  return { section, n, recommendation, needsHuman, reason, repeats, builderCanClose, paths, text: named, absolute, quote: text.trimEnd(), subject };
}

// The one thing a section may hold besides its items: a line saying it has none.
const NONE_LINE = /^\s*(?:\*\*)?none\.?(?:\*\*)?\s*$/i;
// The `##` headings of the spec check's output template (factory-grill.md), in lower case.
const GRILL_HEADINGS = ['verdict', ...GRILL_SECTIONS.map(([, name]) => name.toLowerCase()), 'claims checked'];
// The only heading lines a grill file may have: the title as its first line, and the template's `## ` headings exactly.
export const GRILL_TITLE = /^# Spec check, round [1-9]\d*: (?:CLEAR|REVISE|ASK)$/;
const GRILL_HEADING = /^## (?:Verdict|Questions for a human|Gaps the spec writer should close|Claims checked|Probes beyond the spec|Lessons waiting for a check|Earlier gaps|Sections checked)$/;
// The four sections read as a table only. Each keeps its own count: only its first occurrence is read.
const PROBES_TABLE = 'probes beyond the spec';
const LESSONS_TABLE = 'lessons waiting for a check';
const EARLIER_TABLE = 'earlier gaps';
const SECTIONS_TABLE = 'sections checked';
const HEADING_LIKE = /^[ \t>]*#/;
// Under Verdict and Claims checked (code spans blanked): a question mark, or a field label anywhere.
const CLAIM_HELD = new RegExp(`\\?|${GRILL_LABEL}${PAREN}(?:\\*\\*)?:`, 'i');
// The spec check's closing line (factory-grill.md), the only line grillOutline skips, and only as the file's last non-blank line.
const GRILL_RESULT = /^RESULT: result=(?:clear|revise|ask) summary=".*"$/;

/**
 * Is this line part of the table its section is read as? Under "## Probes beyond the spec" every pipe line outside a
 * fence is; under "## Lessons waiting for a check", "## Earlier gaps" and "## Sections checked" only the first run of
 * consecutive ones, as missingLessonRows, earlierGapAnswers and missingSectionsChecked read them.
 * Updates `current.run` ('before', 'open', 'ended'), so it is called for every line of the section, blank ones too.
 */
function readAsTable(current: OutlineSection, l: FencedLine): boolean {
  const pipe = !l.inFence && l.line.startsWith('|');
  if (current.table === PROBES_TABLE) return pipe;
  if (typeof current.table !== 'string' || ![LESSONS_TABLE, EARLIER_TABLE, SECTIONS_TABLE].includes(current.table)) return false;
  if (pipe && current.run !== 'ended') current.run = 'open';
  else if (current.run === 'open') current.run = 'ended';
  return pipe && current.run === 'open';
}

/**
 * How often each of the two sections appears, and every heading the factory does not read that has
 * content under it. A file may open with one `# ` title; text before any heading is reported too.
 * A heading line off the template is unread even with nothing under it, and so is a line under
 * Verdict or Claims checked that is fenced or holds a `?` or a field label outside inline code.
 * The file's last non-blank line is skipped when it is outside a fence, matches GRILL_RESULT exactly,
 * and does not name the Needs a human marker outside inline code.
 */
function grillOutline(lines: readonly FencedLine[]): { sections: Record<GrillSection, number>; unread: string[] } {
  const last = lines.findLast((l) => l.line.trim());
  const closing = last && !last.inFence && GRILL_RESULT.test(last.line) && !/needs a human/i.test(blankCode(last.line)) ? last : null;
  // One count per GRILL_SECTIONS entry, in its order.
  const sections: Record<GrillSection, number> = { question: 0, gap: 0 };
  const unread: string[] = [];
  let current: OutlineSection = { label: 'before its first heading', known: false };
  let seen = false;
  const tables: Record<string, number> = { [PROBES_TABLE]: 0, [LESSONS_TABLE]: 0, [EARLIER_TABLE]: 0, [SECTIONS_TABLE]: 0 };
  let prev: FencedLine | null = null;
  const once = new Set<string>();
  // Is this line (outside a fence) one the template does not have? `once` collects the Verdict and Claims checked headings seen.
  const offTemplate = (line: string, afterText: boolean): boolean => {
    if (!HEADING_LIKE.test(line)) return SETEXT.test(line) && afterText;
    if (!seen && GRILL_TITLE.test(line)) return false;
    const free = /^## (Verdict|Claims checked)$/.exec(line)?.[1];
    if (free && once.has(free)) return true;
    if (free) once.add(free);
    return !GRILL_HEADING.test(line);
  };
  for (const l of lines) {
    if (l === closing) continue;
    const afterText = Boolean(prev && !prev.inFence && prev.line.trim());
    prev = l;
    if (!l.inFence && offTemplate(l.line, afterText)) {
      current = { label: `under "${l.line.trim()}"`, known: false };
      if (!unread.includes(current.label)) unread.push(current.label);
      seen = true;
      continue;
    }
    const heading = !l.inFence && /^#{1,2} /.test(l.line);
    if (heading) {
      const name = l.line.match(/^## (.*?)\s*$/)?.[1]?.toLowerCase();
      const section = GRILL_SECTIONS.find(([, n]) => n.toLowerCase() === name)?.[0];
      if (section) sections[section]++;
      // The first "## Probes beyond the spec", "## Lessons waiting for a check", "## Earlier gaps" and "## Sections checked" are read as
      // a table only (lesson L10); anything else under them is unread.
      const count = name !== undefined && Object.hasOwn(tables, name) ? (tables[name] = (tables[name] ?? 0) + 1) : 0;
      const table = count === 1 && name !== undefined ? name : null;
      current = { label: `under "${l.line.trim()}"`, known: name !== undefined && GRILL_HEADINGS.includes(name), table, run: 'before', claims: name === 'verdict' || name === 'claims checked' };
    } else if (current.claims && (l.inFence || CLAIM_HELD.test(blankCode(l.line)))) unread.push(`${current.label}: "${l.line.trim()}"`);
    else if (!readAsTable(current, l) && l.line.trim() && !current.known && !unread.includes(current.label)) unread.push(current.label);
    seen ||= Boolean(l.line.trim());
  }
  return { sections, unread };
}

/**
 * grill-<n>.md read as the items the factory may answer. Never throws. Whatever it cannot read gives
 * fewer items, a `stray` marker, `unclaimed` lines (anything in the two sections that is not an item or a
 * bare "None."), a section count other than one, an `unread` heading with content under it, or
 * `unclosedFence`, and each of those is a format problem (grillFormatProblems).
 */
export function parseGrill(text: unknown): ParsedGrill {
  const lines: FencedLines = fenced(String(text ?? '').normalize('NFKC').replace(INVISIBLE, ''), true);
  const owned = new Set<FencedLine>();
  const items: GrillItem[] = [];
  let unclaimed = 0;
  for (const [section, name] of GRILL_SECTIONS) {
    const body = sectionLines(lines, name) || [];
    grillItems(body).forEach((item, i) => {
      for (const l of item) owned.add(l);
      items.push(grillItem(section, i + 1, item));
    });
    unclaimed += body.filter((l) => !owned.has(l) && l.line.trim() && !NONE_LINE.test(l.line)).length;
  }
  const stray = lines.filter((l) => !l.inFence && !owned.has(l) && grillLabels(l.line).some((f) => f.name === 'needs a human')).length;
  return { items, stray, unclaimed, ...grillOutline(lines), unclosedFence: lines.unclosed };
}

/**
 * The id the factory gives a grill item: `Q<round>.<n>` for question n under "Questions for a human",
 * `G<round>.<n>` for gap n under "Gaps the spec writer should close". Null when any part is unreadable. Pure; never throws.
 */
export function grillItemId(item: unknown): string | null {
  try {
    if (!isPlain(item)) return null;
    const { round, section, n } = item;
    const letter = section === 'question' ? 'Q' : section === 'gap' ? 'G' : null;
    return letter && countable(round) && countable(n) ? `${letter}${round}.${n}` : null;
  } catch {
    return null;
  }
}

/**
 * The format problems in a parsed grill file (parseGrill's result): what keeps the factory from reading it at
 * all, as opposed to what it read and must still put to a human. Empty means readable. Pure; never throws.
 * autoAnswerHeld holds on every one of these, so refusing them at write time is never stricter than the hold.
 */
export function grillFormatProblems(grill: Partial<ParsedGrill> | null | undefined): string[] {
  const problems: string[] = [];
  for (const [section, name] of GRILL_SECTIONS) {
    const n = grill?.sections?.[section] ?? 0;
    if (n === 0) problems.push(`the spec check file has no "## ${name}" section`);
    else if (n > 1) problems.push(`the spec check file has ${n} "## ${name}" sections`);
  }
  for (const label of grill?.unread || []) problems.push(`the spec check file has content the factory does not read ${label}`);
  if ((grill?.unclaimed ?? 0) > 0) problems.push(`the spec check file has ${grill?.unclaimed} line(s) in its questions or gaps that are not part of an item or a bare "None."`);
  if ((grill?.stray ?? 0) > 0) problems.push(`the spec check file has ${grill?.stray} "Needs a human:" marker(s) outside the questions and gaps it can read`);
  if (grill?.unclosedFence === true) problems.push('the spec check file has a code fence that never closes');
  // Whether an earlier item is still open is said once, in the "## Earlier gaps" table; a Repeats: yes would say it twice.
  for (const it of Array.isArray(grill?.items) ? grill.items : []) {
    if (it?.repeats === true) problems.push(`${it.section} ${it.n} is marked "Repeats: yes", but an earlier item that is still open is marked "no" in the "## Earlier gaps" table instead; remove the Repeats: line`);
  }
  return problems;
}
